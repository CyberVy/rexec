import UIKit
import WebKit

/// Transparent overlay matching the WKWebView bounds.
/// Touches on empty background pass straight through to the underlying WKWebView.
private final class UIKitOverlayPassthroughView: UIView {
    var onLayoutChange: (() -> Void)?
    private var lastBounds: CGRect = .zero
    private var lastSafeAreaInsets: UIEdgeInsets = .zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        clipsToBounds = false
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        notifyLayoutChangeIfNeeded()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        notifyLayoutChangeIfNeeded()
    }

    private func notifyLayoutChangeIfNeeded() {
        guard bounds != lastBounds || safeAreaInsets != lastSafeAreaInsets else { return }
        lastBounds = bounds
        lastSafeAreaInsets = safeAreaInsets
        onLayoutChange?()
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }
}

private struct UIKitNodeAppearance: Equatable {
    let opacity: CGFloat
    let transform: UIKitTransformSpec
}

/// Hosting geometry is intentionally split by coordinate ownership:
/// - `.viewport` uses native `placement` against `overlayView.bounds` (immune to keyboard/overscroll DOM drift).
/// - `.document` uses document-space `rect` inside `webView.scrollView` (scrolling/keyboard pan handled natively).
private enum ManagedUIKitGeometry: Equatable {
    case viewport(UIKitViewportPlacementSpec)
    case document(rect: CGRect, anchor: UIKitAnchor)

    var space: UIKitSpace {
        switch self {
        case .viewport:
            return .viewport
        case .document:
            return .document
        }
    }
}

private final class ManagedUIKitNode {
    let id: String
    let kind: String
    let instance: any UIKitHostedWidgetInstance
    var geometry: ManagedUIKitGeometry
    var sizeMode: UIKitSizeMode = .exact
    var zIndex: CGFloat = 0
    var animator: UIViewPropertyAnimator?
    var startAlpha: CGFloat = 1
    var startTransform: CGAffineTransform = .identity
    var targetAppearance: UIKitNodeAppearance?
    var targetFrame: CGRect?
    var targetClipRect: CGRect?
    var removalToken: UInt64 = 0
    var isRemoving = false

    var space: UIKitSpace { geometry.space }

    init(id: String, kind: String, geometry: ManagedUIKitGeometry, instance: any UIKitHostedWidgetInstance) {
        self.id = id
        self.kind = kind
        self.geometry = geometry
        self.instance = instance
    }
}

/// Unified UIKit host for viewport-fixed overlays, document-scrolling widgets,
/// imperative presenters (Alert / ActionSheet / Menu), and triggers (Haptics).
final class UIKitHostModule: NSObject, IOSBridgeModule {
    static let defaultCapabilitiesPrefix = "uikit"

    private weak var webView: WKWebView?
    private weak var viewController: UIViewController?
    private weak var bridge: IOSBridge?

    private var overlayView: UIKitOverlayPassthroughView?
    private var installAttempts = 0

    private var widgetDescriptors: [String: any UIKitHostedWidgetDescriptor] = [:]
    private var presenters: [String: any UIKitPresenter] = [:]
    private var triggers: [String: any UIKitTrigger] = [:]
    private var nodes: [String: ManagedUIKitNode] = [:]

    var capabilities: [String] {
        var result: [String] = ["uikit"]
        if UIKitCodec.isIOS26LiquidGlassAvailable {
            result.append("uikit_liquid_glass")
        }
        for descriptor in widgetDescriptors.values where descriptor.isAvailable {
            result.append(descriptor.capabilityName)
        }
        for presenter in presenters.values where presenter.isAvailable {
            result.append(presenter.capabilityName)
        }
        for trigger in triggers.values where trigger.isAvailable {
            result.append(trigger.capabilityName)
        }
        return result
    }

    func register(widget descriptor: any UIKitHostedWidgetDescriptor) {
        widgetDescriptors[descriptor.kind] = descriptor
    }

    func register(presenter: any UIKitPresenter) {
        presenters[presenter.kind] = presenter
    }

    func register(trigger: any UIKitTrigger) {
        triggers[trigger.kind] = trigger
    }

    func canHandle(type: String) -> Bool {
        type == "uikit.sync"
            || type == "uikit.batch"
            || type == "uikit.remove"
            || type == "uikit.present"
            || type == "uikit.dismiss"
            || type == "uikit.trigger"
    }

    func didInstall(context: IOSBridgeHostContext) {
        webView = context.webView
        viewController = context.viewController
        bridge = context.bridge
        installAttempts = 0
        runOnMain { [weak self] in
            self?.ensureOverlayInstalled()
        }
    }

    func didUninstall() {
        runOnMain { [weak self] in
            guard let self else { return }
            for node in self.nodes.values {
                node.removalToken &+= 1
                node.isRemoving = false
                node.animator?.stopAnimation(true)
                node.animator = nil
                node.instance.invalidate()
                node.instance.view.removeFromSuperview()
            }
            self.nodes.removeAll()
            for presenter in self.presenters.values {
                presenter.invalidate()
            }
            self.overlayView?.onLayoutChange = nil
            self.overlayView?.removeFromSuperview()
            self.overlayView = nil
            self.webView = nil
            self.viewController = nil
            self.bridge = nil
        }
    }

    func handle(
        type: String,
        payload: [String: Any],
        context: IOSBridgeMessageContext,
        reply: IOSBridgeReply
    ) {
        runOnMain { [weak self] in
            guard let self else {
                reply.reject(code: "DISPOSED", message: "UIKitHostModule has been released")
                return
            }

            switch type {
            case "uikit.sync":
                self.handleSync(payload: payload, reply: reply)
            case "uikit.batch":
                self.handleBatch(payload: payload, reply: reply)
            case "uikit.remove":
                self.handleRemove(payload: payload, reply: reply)
            case "uikit.present":
                self.handlePresent(payload: payload, reply: reply)
            case "uikit.dismiss":
                self.handleDismiss(payload: payload, reply: reply)
            case "uikit.trigger":
                self.handleTrigger(payload: payload, reply: reply)
            default:
                reply.reject(code: "UNSUPPORTED_TYPE", message: "Unsupported UIKit IPC type: \(type)")
            }
        }
    }

    // MARK: - Hosted Node Operations

    private func handleSync(payload: [String: Any], reply: IOSBridgeReply) {
        if let error = applySync(payload: payload) {
            reply.reject(code: error.code, message: error.message)
            return
        }
        reply.resolve(nil)
    }

    private func handleBatch(payload: [String: Any], reply: IOSBridgeReply) {
        guard let ops = payload["ops"] as? [[String: Any]] else {
            reply.reject(code: "INVALID_PAYLOAD", message: "Missing ops array for uikit.batch")
            return
        }
        for op in ops {
            let opType = op["op"] as? String ?? "sync"
            if opType == "remove" {
                _ = applyRemove(payload: op)
            } else {
                _ = applySync(payload: op)
            }
        }
        reply.resolve(nil)
    }

    private func handleRemove(payload: [String: Any], reply: IOSBridgeReply) {
        if let error = applyRemove(payload: payload) {
            reply.reject(code: error.code, message: error.message)
            return
        }
        reply.resolve(nil)
    }

    private func applySync(payload: [String: Any]) -> (code: String, message: String)? {
        guard let id = payload["id"] as? String, !id.isEmpty else {
            return ("INVALID_PAYLOAD", "Missing node id for uikit.sync")
        }
        guard let kind = payload["kind"] as? String, !kind.isEmpty else {
            return ("INVALID_PAYLOAD", "Missing widget kind for uikit.sync")
        }

        let space = UIKitCodec.parseSpace(payload["space"])
        let geometry: ManagedUIKitGeometry
        switch space {
        case .viewport:
            guard let placement = UIKitCodec.parseViewportPlacement(payload["placement"]) else {
                return ("INVALID_PAYLOAD", "Missing viewport placement for uikit.sync")
            }
            geometry = .viewport(placement)
        case .document:
            guard let rect = UIKitCodec.parseRect(payload["rect"]) else {
                return ("INVALID_PAYLOAD", "Missing or invalid document rect for uikit.sync")
            }
            geometry = .document(rect: rect, anchor: UIKitCodec.parseAnchor(payload["anchor"]))
        }

        let sizeMode = UIKitCodec.parseSizeMode(payload["size_mode"])
        let style = UIKitCodec.parseNodeStyle(payload["style"])
        let transition = UIKitCodec.parseTransition(payload["transition"])
        let props = payload["props"] as? [String: Any] ?? [:]

        guard let container = targetContainer(for: space) else {
            return ("UNAVAILABLE", "Target native container is not ready for space: \(space.rawValue)")
        }

        let node: ManagedUIKitNode
        let isNewlyCreated: Bool
        let wasRemoving: Bool

        if let existing = nodes[id], existing.kind == kind {
            node = existing
            isNewlyCreated = false
            wasRemoving = existing.isRemoving
            if wasRemoving {
                existing.removalToken &+= 1
                existing.isRemoving = false
            }
            if existing.space != space {
                existing.targetFrame = nil
                existing.targetClipRect = nil
                existing.instance.view.removeFromSuperview()
                container.addSubview(existing.instance.view)
            } else if existing.instance.view.superview !== container {
                container.addSubview(existing.instance.view)
            }
        } else {
            if let replaced = nodes.removeValue(forKey: id) {
                replaced.removalToken &+= 1
                replaced.isRemoving = false
                replaced.animator?.stopAnimation(true)
                replaced.animator = nil
                replaced.instance.invalidate()
                replaced.instance.view.removeFromSuperview()
            }

            guard let descriptor = widgetDescriptors[kind], descriptor.isAvailable else {
                return ("UNSUPPORTED_TYPE", "UIKit widget kind is not available: \(kind)")
            }

            let instance = descriptor.makeInstance(id: id) { [weak self] event, eventPayload in
                self?.emitWidgetEvent(id: id, event: event, payload: eventPayload)
            }
            let view = instance.view
            view.translatesAutoresizingMaskIntoConstraints = true
            container.addSubview(view)

            node = ManagedUIKitNode(id: id, kind: kind, geometry: geometry, instance: instance)
            nodes[id] = node
            isNewlyCreated = true
            wasRemoving = false
        }

        // Apply widget-specific props first so intrinsicContentSize reflects latest content.
        node.instance.apply(props: props)
        node.geometry = geometry
        node.sizeMode = sizeMode

        let view = node.instance.view
        let targetFrame = resolveNodeFrame(
            geometry: geometry,
            sizeMode: sizeMode,
            in: container,
            for: node
        )

        if let zIndex = style?.zIndex, zIndex != node.zIndex {
            node.zIndex = zIndex
            view.layer.zPosition = zIndex
            reorderManagedSubviews(in: container, space: space)
        } else if isNewlyCreated {
            let zIndex = style?.zIndex ?? 0
            node.zIndex = zIndex
            view.layer.zPosition = zIndex
            reorderManagedSubviews(in: container, space: space)
        }

        // Geometry is always updated outside the appearance animator so layout/prop resyncs
        // never interrupt or distort in-flight opacity/transform transitions.
        applyGeometry(
            frame: targetFrame,
            clipRect: style?.clipRect,
            to: node,
            forceLayout: isNewlyCreated
        )

        let targetOpacity = style?.opacity ?? 1
        let targetInteractive = style?.interactive ?? (targetOpacity > 0.01)
        let targetAppearance = UIKitNodeAppearance(
            opacity: targetOpacity,
            transform: style?.transform ?? .identity
        )

        view.isUserInteractionEnabled = targetInteractive
        applyAppearance(
            target: targetAppearance,
            transition: transition,
            isNewlyCreated: isNewlyCreated,
            wasRemoving: wasRemoving,
            to: node
        )

        return nil
    }

    private func applyRemove(payload: [String: Any]) -> (code: String, message: String)? {
        guard let id = payload["id"] as? String, !id.isEmpty else {
            return ("INVALID_PAYLOAD", "Missing node id for uikit.remove")
        }
        guard let node = nodes[id] else {
            return nil
        }

        // Invalidate any prior removal completion before stopping the active animator,
        // since finishAnimation(at: .current) invokes completion blocks synchronously.
        node.removalToken &+= 1
        let expectedToken = node.removalToken
        node.isRemoving = false

        stopActiveAnimator(of: node)
        let view = node.instance.view
        view.isUserInteractionEnabled = false

        let transition = UIKitCodec.parseTransition(payload["transition"])
        let toStyle = UIKitCodec.parseNodeStyle(payload["to_style"])

        guard let transition, transition.duration > 0 else {
            nodes.removeValue(forKey: id)
            node.instance.invalidate()
            view.removeFromSuperview()
            return nil
        }

        node.isRemoving = true
        node.targetAppearance = nil
        node.startAlpha = view.alpha
        node.startTransform = view.transform

        let targetOpacity = toStyle?.opacity ?? 0
        let targetTransform = toStyle?.transform?.affineTransform ?? view.transform

        let animator = UIViewPropertyAnimator(
            duration: transition.duration,
            timingParameters: transition.easing.makeTimingParameters()
        )
        animator.addAnimations {
            view.alpha = targetOpacity
            view.transform = targetTransform
        }
        animator.addCompletion { [weak self] _ in
            guard let self,
                  let current = self.nodes[id],
                  current === node,
                  current.isRemoving,
                  current.removalToken == expectedToken else {
                return
            }
            self.nodes.removeValue(forKey: id)
            current.animator = nil
            current.instance.invalidate()
            current.instance.view.removeFromSuperview()
        }
        animator.startAnimation()
        node.animator = animator
        return nil
    }

    // MARK: - Presenters & Triggers

    private func handlePresent(payload: [String: Any], reply: IOSBridgeReply) {
        guard let kind = payload["kind"] as? String, !kind.isEmpty else {
            reply.reject(code: "INVALID_PAYLOAD", message: "Missing kind for uikit.present")
            return
        }
        guard let presenter = presenters[kind], presenter.isAvailable else {
            reply.reject(code: "UNSUPPORTED_TYPE", message: "UIKit presenter is not available: \(kind)")
            return
        }

        ensureOverlayInstalled()
        let sessionId = payload["session_id"] as? String
        let anchorRect = UIKitCodec.parseRect(payload["anchor_rect"])
        let props = payload["props"] as? [String: Any] ?? [:]

        presenter.present(
            sessionId: sessionId,
            anchorRect: anchorRect,
            props: props,
            context: makePresentationContext(),
            reply: reply
        )
    }

    private func handleDismiss(payload: [String: Any], reply: IOSBridgeReply) {
        let sessionId = payload["session_id"] as? String
        if let kind = payload["kind"] as? String, let presenter = presenters[kind] {
            presenter.dismiss(sessionId: sessionId)
        } else {
            for presenter in presenters.values {
                presenter.dismiss(sessionId: sessionId)
            }
        }
        reply.resolve(nil)
    }

    private func handleTrigger(payload: [String: Any], reply: IOSBridgeReply) {
        guard let kind = payload["kind"] as? String, !kind.isEmpty else {
            reply.reject(code: "INVALID_PAYLOAD", message: "Missing kind for uikit.trigger")
            return
        }
        guard let trigger = triggers[kind], trigger.isAvailable else {
            reply.reject(code: "UNSUPPORTED_TYPE", message: "UIKit trigger is not available: \(kind)")
            return
        }
        let props = payload["props"] as? [String: Any] ?? [:]
        trigger.trigger(props: props, context: makePresentationContext())
        reply.resolve(nil)
    }

    // MARK: - Layout & Container Helpers

    private func targetContainer(for space: UIKitSpace) -> UIView? {
        switch space {
        case .viewport:
            ensureOverlayInstalled()
            return overlayView
        case .document:
            return webView?.scrollView
        }
    }

    private func ensureOverlayInstalled() {
        if let overlayView, overlayView.superview != nil {
            return
        }
        guard let webView, let parent = webView.superview ?? viewController?.view else {
            installAttempts += 1
            if installAttempts < 10 {
                DispatchQueue.main.async { [weak self] in
                    self?.ensureOverlayInstalled()
                }
            }
            return
        }

        let overlay = overlayView ?? UIKitOverlayPassthroughView(frame: webView.frame)
        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.onLayoutChange = { [weak self] in
            self?.relayoutPlacementNodes()
        }
        if webView.superview === parent {
            parent.insertSubview(overlay, aboveSubview: webView)
            NSLayoutConstraint.activate([
                overlay.leadingAnchor.constraint(equalTo: webView.leadingAnchor),
                overlay.trailingAnchor.constraint(equalTo: webView.trailingAnchor),
                overlay.topAnchor.constraint(equalTo: webView.topAnchor),
                overlay.bottomAnchor.constraint(equalTo: webView.bottomAnchor)
            ])
        } else {
            parent.addSubview(overlay)
            NSLayoutConstraint.activate([
                overlay.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
                overlay.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
                overlay.topAnchor.constraint(equalTo: parent.topAnchor),
                overlay.bottomAnchor.constraint(equalTo: parent.bottomAnchor)
            ])
        }
        overlayView = overlay
    }

    private func relayoutPlacementNodes() {
        guard let overlayView else { return }
        for node in nodes.values {
            guard case .viewport = node.geometry else { continue }
            let frame = resolveNodeFrame(
                geometry: node.geometry,
                sizeMode: node.sizeMode,
                in: overlayView,
                for: node
            )
            applyGeometry(frame: frame, clipRect: node.targetClipRect, to: node, forceLayout: false)
        }
    }

    private func resolveNodeFrame(
        geometry: ManagedUIKitGeometry,
        sizeMode: UIKitSizeMode,
        in container: UIView,
        for node: ManagedUIKitNode
    ) -> CGRect {
        let containerRect: CGRect
        let targetSize: CGSize
        let resolvedAnchor: UIKitAnchor

        switch geometry {
        case .viewport(let placement):
            let insetBounds = container.bounds.inset(by: placement.totalInsets(for: container.safeAreaInsets))
            containerRect = CGRect(
                x: insetBounds.minX,
                y: insetBounds.minY,
                width: max(0, insetBounds.width),
                height: max(0, insetBounds.height)
            )
            targetSize = CGSize(
                width: placement.width ?? containerRect.width,
                height: placement.height ?? containerRect.height
            )
            resolvedAnchor = placement.anchor
        case .document(let rect, let anchor):
            containerRect = rect
            targetSize = rect.size
            resolvedAnchor = anchor
        }

        let visualRect = resolveVisualRect(
            in: containerRect,
            targetSize: targetSize,
            sizeMode: sizeMode,
            anchor: resolvedAnchor,
            for: node.instance.view
        )
        let insets = node.instance.visualInsets
        return CGRect(
            x: visualRect.origin.x - insets.left,
            y: visualRect.origin.y - insets.top,
            width: max(0, visualRect.size.width + insets.left + insets.right),
            height: max(0, visualRect.size.height + insets.top + insets.bottom)
        )
    }

    private func resolveVisualRect(
        in containerRect: CGRect,
        targetSize: CGSize,
        sizeMode: UIKitSizeMode,
        anchor: UIKitAnchor,
        for view: UIView
    ) -> CGRect {
        let width: CGFloat
        let height: CGFloat
        if sizeMode == .exact {
            width = targetSize.width
            height = targetSize.height
        } else {
            let fitting = view.sizeThatFits(CGSize(
                width: targetSize.width > 0 ? targetSize.width : CGFloat.greatestFiniteMagnitude,
                height: targetSize.height > 0 ? targetSize.height : CGFloat.greatestFiniteMagnitude
            ))
            let intrinsic = view.intrinsicContentSize
            let naturalWidth = (intrinsic.width != UIView.noIntrinsicMetric && intrinsic.width > 0)
                ? intrinsic.width
                : (fitting.width > 0 ? fitting.width : targetSize.width)
            let naturalHeight = (intrinsic.height != UIView.noIntrinsicMetric && intrinsic.height > 0)
                ? intrinsic.height
                : (fitting.height > 0 ? fitting.height : targetSize.height)

            switch sizeMode {
            case .exact:
                width = targetSize.width
                height = targetSize.height
            case .intrinsic:
                width = naturalWidth
                height = naturalHeight
            case .intrinsicWidth:
                width = naturalWidth
                height = targetSize.height > 0 ? targetSize.height : naturalHeight
            case .intrinsicHeight:
                width = targetSize.width > 0 ? targetSize.width : naturalWidth
                height = naturalHeight
            }
        }

        let x: CGFloat
        let y: CGFloat
        switch anchor {
        case .topLeft:
            x = containerRect.minX; y = containerRect.minY
        case .topCenter:
            x = containerRect.midX - width / 2; y = containerRect.minY
        case .topRight:
            x = containerRect.maxX - width; y = containerRect.minY
        case .leftCenter:
            x = containerRect.minX; y = containerRect.midY - height / 2
        case .center:
            x = containerRect.midX - width / 2; y = containerRect.midY - height / 2
        case .rightCenter:
            x = containerRect.maxX - width; y = containerRect.midY - height / 2
        case .bottomLeft:
            x = containerRect.minX; y = containerRect.maxY - height
        case .bottomCenter:
            x = containerRect.midX - width / 2; y = containerRect.maxY - height
        case .bottomRight:
            x = containerRect.maxX - width; y = containerRect.maxY - height
        }
        return CGRect(x: x, y: y, width: width, height: height)
    }

    private func applyGeometry(
        frame targetFrame: CGRect,
        clipRect: CGRect?,
        to node: ManagedUIKitNode,
        forceLayout: Bool
    ) {
        guard forceLayout || node.targetFrame != targetFrame || node.targetClipRect != clipRect else {
            return
        }
        node.targetFrame = targetFrame
        node.targetClipRect = clipRect

        let view = node.instance.view
        // Position via bounds + center inside performWithoutAnimation so non-identity
        // transforms stay intact and layout updates never disturb appearance animations.
        UIView.performWithoutAnimation {
            view.bounds = CGRect(origin: .zero, size: targetFrame.size)
            view.center = CGPoint(x: targetFrame.midX, y: targetFrame.midY)
            self.applyClipMask(clipRect: clipRect, frameInContainer: targetFrame, to: view)
            if forceLayout {
                view.layoutIfNeeded()
            }
        }
    }

    private func applyAppearance(
        target: UIKitNodeAppearance,
        transition: UIKitTransitionSpec?,
        isNewlyCreated: Bool,
        wasRemoving: Bool,
        to node: ManagedUIKitNode
    ) {
        if !isNewlyCreated && !wasRemoving && node.targetAppearance == target {
            return
        }

        let view = node.instance.view
        if !isNewlyCreated {
            stopActiveAnimator(of: node)
        }

        let targetTransform = target.transform.affineTransform
        if let transition, transition.duration > 0 {
            if isNewlyCreated, let fromStyle = transition.fromStyle {
                UIView.performWithoutAnimation {
                    if let fromOpacity = fromStyle.opacity {
                        view.alpha = fromOpacity
                    }
                    if let fromTransform = fromStyle.transform {
                        view.transform = fromTransform.affineTransform
                    }
                }
            }

            node.startAlpha = view.alpha
            node.startTransform = view.transform
            node.targetAppearance = target

            let animator = UIViewPropertyAnimator(
                duration: transition.duration,
                timingParameters: transition.easing.makeTimingParameters()
            )
            animator.addAnimations {
                view.alpha = target.opacity
                view.transform = targetTransform
            }
            animator.startAnimation()
            node.animator = animator
        } else {
            UIView.performWithoutAnimation {
                view.alpha = target.opacity
                view.transform = targetTransform
            }
            node.startAlpha = target.opacity
            node.startTransform = targetTransform
            node.targetAppearance = target
        }
    }

    private func applyClipMask(clipRect: CGRect?, frameInContainer: CGRect, to view: UIView) {
        guard let clipRect else {
            if view.layer.mask != nil {
                view.layer.mask = nil
            }
            return
        }
        let localRect = CGRect(
            x: clipRect.origin.x - frameInContainer.origin.x,
            y: clipRect.origin.y - frameInContainer.origin.y,
            width: clipRect.width,
            height: clipRect.height
        )
        let maskLayer = (view.layer.mask as? CAShapeLayer) ?? CAShapeLayer()
        maskLayer.path = UIBezierPath(rect: localRect).cgPath
        if view.layer.mask !== maskLayer {
            view.layer.mask = maskLayer
        }
    }

    private func reorderManagedSubviews(in container: UIView, space: UIKitSpace) {
        let ordered = nodes.values
            .filter { $0.space == space && $0.instance.view.superview === container }
            .sorted { lhs, rhs in
                if lhs.zIndex != rhs.zIndex {
                    return lhs.zIndex < rhs.zIndex
                }
                return lhs.id < rhs.id
            }
        for node in ordered {
            container.bringSubviewToFront(node.instance.view)
        }
    }

    private func stopActiveAnimator(of node: ManagedUIKitNode) {
        guard let animator = node.animator else { return }
        node.animator = nil
        guard animator.state == .active else { return }
        animator.pauseAnimation()
        if animator.fractionComplete <= 0.001 {
            animator.stopAnimation(true)
            node.instance.view.alpha = node.startAlpha
            node.instance.view.transform = node.startTransform
        } else {
            animator.stopAnimation(false)
            animator.finishAnimation(at: .current)
        }
    }

    private func emitWidgetEvent(id: String, event: String, payload: [String: Any]) {
        bridge?.emit(
            type: "uikit.event",
            payload: [
                "id": id,
                "event": event,
                "payload": payload
            ]
        )
    }

    private func makePresentationContext() -> UIKitPresentationContext {
        UIKitPresentationContext(
            webView: webView,
            viewController: viewController,
            overlayView: overlayView,
            bridge: bridge
        )
    }

    private func runOnMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread {
            work()
        } else {
            DispatchQueue.main.async(execute: work)
        }
    }
}

/// Default UIKit host preloaded with all supported widgets, presenters, and triggers.
func makeDefaultUIKitHostModule() -> UIKitHostModule {
    let host = UIKitHostModule()
    host.register(widget: TabBarWidgetDescriptor())
    host.register(widget: SegmentedControlWidgetDescriptor())
    host.register(widget: MenuButtonWidgetDescriptor())
    host.register(presenter: AlertPresenter(style: .alert))
    host.register(presenter: AlertPresenter(style: .actionSheet))
    host.register(presenter: MenuPresenter())
    host.register(trigger: HapticTrigger())
    return host
}
