import UIKit
import WebKit

struct UIKitPresentationContext {
    weak var webView: WKWebView?
    weak var viewController: UIViewController?
    weak var overlayView: UIView?
    weak var bridge: IOSBridge?

    var presentingViewController: UIViewController? {
        var top = viewController
            ?? webView?.window?.rootViewController
            ?? activeWindowRootViewController()
        while let presented = top?.presentedViewController, !presented.isBeingDismissed {
            top = presented
        }
        return top
    }

    private func activeWindowRootViewController() -> UIViewController? {
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            if let keyWindow = windowScene.windows.first(where: { $0.isKeyWindow }) {
                return keyWindow.rootViewController
            }
            if let first = windowScene.windows.first {
                return first.rootViewController
            }
        }
        return nil
    }
}

/// Stateful UIKit control instance bound to a single mounted node ID.
protocol UIKitHostedWidgetInstance: AnyObject {
    var view: UIView { get }

    /// Outward padding between the frontend visible rect and the native view frame.
    /// For example, iOS 26 UITabBar draws its Liquid Glass pill inset inside its frame.
    var visualInsets: UIEdgeInsets { get }

    func apply(props: [String: Any])
    func invalidate()
}

extension UIKitHostedWidgetInstance {
    var visualInsets: UIEdgeInsets { .zero }
    func invalidate() {}
}

/// Factory descriptor for a hosted UIKit widget kind.
protocol UIKitHostedWidgetDescriptor: AnyObject {
    var kind: String { get }
    var capabilityName: String { get }
    var isAvailable: Bool { get }

    func makeInstance(
        id: String,
        emit: @escaping (_ event: String, _ payload: [String: Any]) -> Void
    ) -> any UIKitHostedWidgetInstance
}

extension UIKitHostedWidgetDescriptor {
    var capabilityName: String { "uikit_\(kind)" }
    var isAvailable: Bool { true }
}

/// Imperative UIKit modal/menu presentation handler.
protocol UIKitPresenter: AnyObject {
    var kind: String { get }
    var capabilityName: String { get }
    var isAvailable: Bool { get }

    func present(
        sessionId: String?,
        anchorRect: CGRect?,
        props: [String: Any],
        context: UIKitPresentationContext,
        reply: IOSBridgeReply
    )
    func dismiss(sessionId: String?)
    func invalidate()
}

extension UIKitPresenter {
    var capabilityName: String { "uikit_\(kind)" }
    var isAvailable: Bool { true }
    func dismiss(sessionId: String?) {}
    func invalidate() {}
}

/// Fire-and-forget UIKit feedback/action handler (e.g. haptics).
protocol UIKitTrigger: AnyObject {
    var kind: String { get }
    var capabilityName: String { get }
    var isAvailable: Bool { get }

    func trigger(props: [String: Any], context: UIKitPresentationContext)
}

extension UIKitTrigger {
    var capabilityName: String { "uikit_\(kind)" }
    var isAvailable: Bool { true }
}
