import UIKit

/// A tab bar placed above the home indicator still inherits a large bottom
/// safe-area inset, which crushes the icon and title inside a short frame.
private final class FloatingTabBar: UITabBar {
    override var safeAreaInsets: UIEdgeInsets { .zero }
}

final class TabBarWidgetDescriptor: UIKitHostedWidgetDescriptor {
    let kind = "tab_bar"

    var isAvailable: Bool {
        UIKitCodec.isIOS26LiquidGlassAvailable
    }

    func makeInstance(
        id: String,
        emit: @escaping (_ event: String, _ payload: [String: Any]) -> Void
    ) -> any UIKitHostedWidgetInstance {
        TabBarWidgetInstance(emit: emit)
    }
}

private final class TabBarWidgetInstance: NSObject, UIKitHostedWidgetInstance, UITabBarDelegate {
    private let tabBar = FloatingTabBar()
    private let emit: (_ event: String, _ payload: [String: Any]) -> Void

    private var activeId: String?
    private var iconKeys: [String] = []
    private var tintColorKey: String?
    private var unselectedColorKey: String?
    private var hapticSpec: Any = "light"

    var view: UIView { tabBar }

    /// UITabBar's iOS 26 Liquid Glass pill sits inset inside its layout frame
    /// (21pt on each horizontal side, 7pt on top, and 21pt on bottom).
    var visualInsets: UIEdgeInsets {
        UIEdgeInsets(top: 7, left: 21, bottom: 21, right: 21)
    }

    init(emit: @escaping (_ event: String, _ payload: [String: Any]) -> Void) {
        self.emit = emit
        super.init()
        tabBar.delegate = self
        tabBar.itemPositioning = .centered
    }

    func apply(props: [String: Any]) {
        if let haptic = props["haptic"] {
            hapticSpec = haptic
        }

        let items = props["items"] as? [[String: Any]] ?? []
        let nextActiveId = props["active_id"] as? String
        activeId = nextActiveId

        rebuildItems(items, activeId: nextActiveId)
        applyTintColor(props["tint_color"] ?? props["active_color"])
        applyUnselectedColor(props["unselected_color"])
    }

    func invalidate() {
        tabBar.delegate = nil
    }

    func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
        guard let itemId = item.accessibilityIdentifier, !itemId.isEmpty, itemId != activeId else {
            return
        }
        UIKitCodec.triggerHaptic(hapticSpec)
        emit("select", ["id": itemId])
    }

    private func rebuildItems(_ items: [[String: Any]], activeId: String?) {
        let currentIds = tabBar.items?.compactMap(\.accessibilityIdentifier) ?? []
        let nextIds = items.compactMap { $0["id"] as? String }
        let nextIconKeys = items.map { iconCacheKey($0["icon"]) }

        if currentIds != nextIds {
            iconKeys = nextIconKeys
            tabBar.items = items.enumerated().map { index, item in
                let image = UIKitCodec.parseSymbolImage(item["icon"])
                let tab = UITabBarItem(title: item["label"] as? String ?? "", image: image, tag: index)
                tab.accessibilityIdentifier = item["id"] as? String
                if let badge = item["badge"] as? String, !badge.isEmpty {
                    tab.badgeValue = badge
                }
                return tab
            }
        } else if let tabs = tabBar.items, tabs.count == items.count {
            for (index, (tab, item)) in zip(tabs, items).enumerated() {
                let title = item["label"] as? String ?? ""
                if tab.title != title {
                    tab.title = title
                }
                let nextKey = nextIconKeys[index]
                if index >= iconKeys.count || iconKeys[index] != nextKey {
                    tab.image = UIKitCodec.parseSymbolImage(item["icon"])
                }
                let badge = (item["badge"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                if tab.badgeValue != badge {
                    tab.badgeValue = badge
                }
            }
            iconKeys = nextIconKeys
        }

        if let activeId, let selected = tabBar.items?.first(where: { $0.accessibilityIdentifier == activeId }) {
            if tabBar.selectedItem !== selected {
                tabBar.selectedItem = selected
            }
        } else if tabBar.selectedItem != nil {
            tabBar.selectedItem = nil
        }
    }

    private func applyTintColor(_ raw: Any?) {
        let nextKey = UIKitCodec.colorCacheKey(raw)
        guard nextKey != tintColorKey else { return }
        tintColorKey = nextKey
        tabBar.tintColor = UIKitCodec.parseDynamicColor(raw)
    }

    private func applyUnselectedColor(_ raw: Any?) {
        let nextKey = UIKitCodec.colorCacheKey(raw)
        guard nextKey != unselectedColorKey else { return }
        unselectedColorKey = nextKey
        tabBar.unselectedItemTintColor = UIKitCodec.parseDynamicColor(raw)
    }

    private func iconCacheKey(_ raw: Any?) -> String {
        if let name = raw as? String {
            return name
        }
        if let dict = raw as? [String: Any] {
            let name = dict["name"] as? String ?? ""
            let weight = dict["weight"] as? String ?? ""
            let scale = dict["scale"] as? String ?? ""
            let size = UIKitCodec.cgFloatValue(dict["point_size"]).map { "\($0)" } ?? ""
            let color = UIKitCodec.colorCacheKey(dict["color"]) ?? ""
            return "\(name)|\(weight)|\(scale)|\(size)|\(color)"
        }
        return ""
    }
}
