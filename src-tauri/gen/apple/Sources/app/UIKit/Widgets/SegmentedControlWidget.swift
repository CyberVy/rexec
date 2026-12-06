import UIKit

final class SegmentedControlWidgetDescriptor: UIKitHostedWidgetDescriptor {
    let kind = "segmented_control"

    func makeInstance(
        id: String,
        emit: @escaping (_ event: String, _ payload: [String: Any]) -> Void
    ) -> any UIKitHostedWidgetInstance {
        SegmentedControlWidgetInstance(emit: emit)
    }
}

private final class SegmentedControlWidgetInstance: NSObject, UIKitHostedWidgetInstance {
    private let control = UISegmentedControl()
    private let emit: (_ event: String, _ payload: [String: Any]) -> Void

    private var segmentIds: [String] = []
    private var activeId: String?
    private var activeColorKey: String?
    private var tintColorKey: String?
    private var hapticSpec: Any = "light"
    private var isApplyingProps = false

    var view: UIView { control }

    init(emit: @escaping (_ event: String, _ payload: [String: Any]) -> Void) {
        self.emit = emit
        super.init()
        control.addTarget(self, action: #selector(handleValueChanged), for: .valueChanged)
    }

    func apply(props: [String: Any]) {
        if let haptic = props["haptic"] {
            hapticSpec = haptic
        }
        if let apportions = UIKitCodec.boolValue(props["apportions_by_content"]) {
            control.apportionsSegmentWidthsByContent = apportions
        }

        let items = props["items"] as? [[String: Any]] ?? []
        let nextActiveId = props["active_id"] as? String
        activeId = nextActiveId

        rebuildSegments(items, activeId: nextActiveId)
        applyActiveColor(props["active_color"])
        applyTintColor(props["tint_color"])
    }

    func invalidate() {
        control.removeTarget(self, action: #selector(handleValueChanged), for: .valueChanged)
    }

    @objc private func handleValueChanged() {
        guard !isApplyingProps else { return }
        let index = control.selectedSegmentIndex
        guard index >= 0, index < segmentIds.count else { return }
        let selectedId = segmentIds[index]
        guard selectedId != activeId else { return }
        UIKitCodec.triggerHaptic(hapticSpec)
        emit("select", ["id": selectedId])
    }

    private func rebuildSegments(_ items: [[String: Any]], activeId: String?) {
        let nextIds = items.compactMap { $0["id"] as? String }
        let titles = items.map { $0["label"] as? String ?? "" }
        segmentIds = nextIds

        let needsRebuild = control.numberOfSegments != titles.count
            || (0..<control.numberOfSegments).contains { control.titleForSegment(at: $0) != titles[$0] }

        isApplyingProps = true
        defer { isApplyingProps = false }

        if needsRebuild {
            control.removeAllSegments()
            for (index, item) in items.enumerated() {
                let title = item["label"] as? String ?? ""
                if title.isEmpty, let image = UIKitCodec.parseSymbolImage(item["icon"]) {
                    control.insertSegment(with: image, at: index, animated: false)
                } else {
                    control.insertSegment(withTitle: title, at: index, animated: false)
                }
            }
        }

        for (index, item) in items.enumerated() where index < control.numberOfSegments {
            let disabled = UIKitCodec.boolValue(item["disabled"]) ?? false
            control.setEnabled(!disabled, forSegmentAt: index)
        }

        if let activeId, let index = nextIds.firstIndex(of: activeId) {
            if control.selectedSegmentIndex != index {
                control.selectedSegmentIndex = index
            }
        } else if control.selectedSegmentIndex != UISegmentedControl.noSegment {
            control.selectedSegmentIndex = UISegmentedControl.noSegment
        }
    }

    private func applyActiveColor(_ raw: Any?) {
        let nextKey = UIKitCodec.colorCacheKey(raw)
        guard nextKey != activeColorKey else { return }
        activeColorKey = nextKey
        if let color = UIKitCodec.parseDynamicColor(raw) {
            control.setTitleTextAttributes([.foregroundColor: color], for: .selected)
        } else {
            control.setTitleTextAttributes(nil, for: .selected)
        }
    }

    private func applyTintColor(_ raw: Any?) {
        let nextKey = UIKitCodec.colorCacheKey(raw)
        guard nextKey != tintColorKey else { return }
        tintColorKey = nextKey
        control.selectedSegmentTintColor = UIKitCodec.parseDynamicColor(raw)
    }
}
