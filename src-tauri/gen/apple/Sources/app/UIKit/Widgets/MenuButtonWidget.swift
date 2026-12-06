import UIKit

/// Hosted UIButton with `showsMenuAsPrimaryAction = true` backed by a native UIMenu.
/// Can be mounted either transparently over a web trigger (`transparent: true`) or styled natively.
final class MenuButtonWidgetDescriptor: UIKitHostedWidgetDescriptor {
    let kind = "menu_button"

    func makeInstance(
        id: String,
        emit: @escaping (_ event: String, _ payload: [String: Any]) -> Void
    ) -> any UIKitHostedWidgetInstance {
        MenuButtonWidgetInstance(emit: emit)
    }
}

private final class MenuButtonWidgetInstance: NSObject, UIKitHostedWidgetInstance {
    private let button = UIButton(type: .system)
    private let emit: (_ event: String, _ payload: [String: Any]) -> Void
    private var hapticSpec: Any = "selection"

    var view: UIView { button }

    init(emit: @escaping (_ event: String, _ payload: [String: Any]) -> Void) {
        self.emit = emit
        super.init()
        button.showsMenuAsPrimaryAction = true
        button.backgroundColor = .clear
    }

    func apply(props: [String: Any]) {
        if let haptic = props["haptic"] {
            hapticSpec = haptic
        }

        let isDisabled = UIKitCodec.boolValue(props["disabled"]) ?? false
        button.isEnabled = !isDisabled

        let isTransparent = UIKitCodec.boolValue(props["transparent"]) ?? true
        if isTransparent {
            button.configuration = nil
            button.setTitle(nil, for: .normal)
            button.setImage(nil, for: .normal)
            button.backgroundColor = .clear
        } else {
            applyVisualConfiguration(props)
        }

        let menuTitle = props["title"] as? String ?? ""
        let selectedKey = props["selected_key"] as? String
        let sections = props["sections"] as? [[String: Any]] ?? []
        let children = buildMenuChildren(sections: sections, selectedKey: selectedKey)
        button.menu = UIMenu(title: menuTitle, children: children)
    }

    func invalidate() {
        button.menu = nil
    }

    private func applyVisualConfiguration(_ props: [String: Any]) {
        let style = props["style"] as? String ?? "plain"
        var config: UIButton.Configuration
        switch style {
        case "filled":
            config = .filled()
        case "tinted":
            config = .tinted()
        case "gray":
            config = .gray()
        default:
            config = .plain()
        }
        config.title = props["label"] as? String
        config.image = UIKitCodec.parseSymbolImage(props["icon"])
        config.imagePadding = 6
        if let tint = UIKitCodec.parseDynamicColor(props["tint_color"]) {
            config.baseForegroundColor = tint
        }
        button.configuration = config
    }

    private func buildMenuChildren(sections: [[String: Any]], selectedKey: String?) -> [UIMenuElement] {
        var elements: [UIMenuElement] = []
        for section in sections {
            let title = section["title"] as? String ?? ""
            let items = section["items"] as? [[String: Any]] ?? []
            let actions = items.compactMap { buildMenuElement($0, selectedKey: selectedKey) }
            guard !actions.isEmpty else { continue }
            if sections.count == 1 && title.isEmpty {
                elements.append(contentsOf: actions)
            } else {
                elements.append(UIMenu(title: title, options: .displayInline, children: actions))
            }
        }
        return elements
    }

    private func buildMenuElement(_ item: [String: Any], selectedKey: String?) -> UIMenuElement? {
        let title = item["label"] as? String ?? ""
        let image = UIKitCodec.parseSymbolImage(item["icon"])

        if let subItems = item["children"] as? [[String: Any]], !subItems.isEmpty {
            let children = subItems.compactMap { buildMenuElement($0, selectedKey: selectedKey) }
            return UIMenu(title: title, image: image, children: children)
        }

        guard let key = item["key"] as? String, !key.isEmpty else { return nil }
        let subtitle = item["description"] as? String
        let isDisabled = UIKitCodec.boolValue(item["disabled"]) ?? false
        let isDestructive = (item["tone"] as? String) == "destructive"
        let isSelected = UIKitCodec.boolValue(item["selected"]) ?? (selectedKey == key)

        var attributes: UIMenuElement.Attributes = []
        if isDisabled {
            attributes.insert(.disabled)
        }
        if isDestructive {
            attributes.insert(.destructive)
        }

        return UIAction(
            title: title,
            subtitle: subtitle,
            image: image,
            attributes: attributes,
            state: isSelected ? .on : .off
        ) { [weak self] _ in
            guard let self else { return }
            UIKitCodec.triggerHaptic(self.hapticSpec)
            self.emit("select", ["key": key])
        }
    }
}
