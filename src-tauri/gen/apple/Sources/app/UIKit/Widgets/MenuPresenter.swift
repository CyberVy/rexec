import UIKit

private struct NativeMenuItemModel {
    let key: String
    let label: String
    let subtitle: String?
    let icon: UIImage?
    let isDisabled: Bool
    let isDestructive: Bool
    let isSelected: Bool
}

private struct NativeMenuSectionModel {
    let title: String?
    let items: [NativeMenuItemModel]
}

private final class NativePopoverMenuController: UITableViewController {
    private let sections: [NativeMenuSectionModel]
    private let hapticSpec: Any
    private let onSelect: (String) -> Void

    init(
        sections: [NativeMenuSectionModel],
        hapticSpec: Any,
        onSelect: @escaping (String) -> Void
    ) {
        self.sections = sections
        self.hapticSpec = hapticSpec
        self.onSelect = onSelect
        super.init(style: .plain)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        tableView.backgroundColor = .clear
        tableView.separatorInset = UIEdgeInsets(top: 0, left: 16, bottom: 0, right: 0)
        tableView.showsVerticalScrollIndicator = false
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 44
        if #available(iOS 15.0, *) {
            tableView.sectionHeaderTopPadding = 6
        }
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "menuCell")
    }

    func computePreferredSize(maxHeight: CGFloat) -> CGSize {
        var totalHeight: CGFloat = 0
        var maxWidth: CGFloat = 216
        let titleFont = UIFont.preferredFont(forTextStyle: .body)
        let subtitleFont = UIFont.preferredFont(forTextStyle: .caption1)

        for (index, section) in sections.enumerated() {
            if let title = section.title, !title.isEmpty {
                totalHeight += 28
            } else if index > 0 {
                totalHeight += 8
            }
            for item in section.items {
                totalHeight += item.subtitle != nil ? 54 : 44
                let labelWidth = (item.label as NSString).size(withAttributes: [.font: titleFont]).width
                let subtitleWidth = item.subtitle.map {
                    ($0 as NSString).size(withAttributes: [.font: subtitleFont]).width
                } ?? 0
                let iconExtra: CGFloat = item.icon != nil ? 34 : 0
                let checkExtra: CGFloat = item.isSelected ? 28 : 0
                let rowWidth = max(labelWidth, subtitleWidth) + iconExtra + checkExtra + 44
                maxWidth = max(maxWidth, rowWidth)
            }
        }

        let clampedWidth = min(max(maxWidth, 210), 300)
        let clampedHeight = min(max(totalHeight + 8, 44), maxHeight)
        return CGSize(width: clampedWidth, height: clampedHeight)
    }

    override func numberOfSections(in tableView: UITableView) -> Int {
        sections.count
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        sections[section].items.count
    }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        let title = sections[section].title
        return (title?.isEmpty == false) ? title : nil
    }

    override func tableView(_ tableView: UITableView, heightForHeaderInSection section: Int) -> CGFloat {
        if let title = sections[section].title, !title.isEmpty {
            return 28
        }
        return section > 0 ? 8 : 0
    }

    override func tableView(_ tableView: UITableView, viewForHeaderInSection section: Int) -> UIView? {
        if let title = sections[section].title, !title.isEmpty {
            let container = UIView()
            let label = UILabel()
            label.text = title
            label.font = UIFont.preferredFont(forTextStyle: .caption1)
            label.textColor = .secondaryLabel
            label.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(label)
            NSLayoutConstraint.activate([
                label.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 16),
                label.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -16),
                label.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -4)
            ])
            return container
        }
        if section > 0 {
            let divider = UIView()
            divider.backgroundColor = .separator.withAlphaComponent(0.35)
            return divider
        }
        return nil
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let item = sections[indexPath.section].items[indexPath.row]
        let cell = tableView.dequeueReusableCell(withIdentifier: "menuCell", for: indexPath)
        cell.backgroundColor = .clear

        var config = cell.defaultContentConfiguration()
        config.text = item.label
        config.secondaryText = item.subtitle
        config.image = item.icon
        config.textProperties.font = UIFont.preferredFont(forTextStyle: .body)
        config.secondaryTextProperties.font = UIFont.preferredFont(forTextStyle: .caption1)
        config.secondaryTextProperties.color = .secondaryLabel

        if item.isDisabled {
            config.textProperties.color = .tertiaryLabel
            config.imageProperties.tintColor = .tertiaryLabel
        } else if item.isDestructive {
            config.textProperties.color = .systemRed
            config.imageProperties.tintColor = .systemRed
        } else {
            config.textProperties.color = .label
            config.imageProperties.tintColor = .label
        }

        cell.contentConfiguration = config
        cell.accessoryType = item.isSelected ? .checkmark : .none
        cell.selectionStyle = item.isDisabled ? .none : .default
        return cell
    }

    override func tableView(_ tableView: UITableView, willSelectRowAt indexPath: IndexPath) -> IndexPath? {
        sections[indexPath.section].items[indexPath.row].isDisabled ? nil : indexPath
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        let item = sections[indexPath.section].items[indexPath.row]
        tableView.deselectRow(at: indexPath, animated: true)
        UIKitCodec.triggerHaptic(hapticSpec)
        onSelect(item.key)
    }
}

/// Imperative popover menu presenter anchored to a frontend viewport rect.
/// Uses UIPopoverPresentationController with `.none` adaptive presentation so it renders
/// as a compact native floating menu on both iPhone and iPad using 100% public UIKit APIs.
final class MenuPresenter: NSObject, UIKitPresenter, UIPopoverPresentationControllerDelegate {
    let kind = "menu"

    private final class ActiveSession {
        let sessionId: String
        weak var controller: UIViewController?
        let reply: IOSBridgeReply

        init(sessionId: String, controller: UIViewController, reply: IOSBridgeReply) {
            self.sessionId = sessionId
            self.controller = controller
            self.reply = reply
        }
    }

    private var activeSession: ActiveSession?

    func present(
        sessionId: String?,
        anchorRect: CGRect?,
        props: [String: Any],
        context: UIKitPresentationContext,
        reply: IOSBridgeReply
    ) {
        guard let presenter = context.presentingViewController else {
            reply.reject(code: "UNAVAILABLE", message: "No view controller available to present menu")
            return
        }

        let resolvedSessionId = sessionId ?? UUID().uuidString
        dismiss(sessionId: nil)

        let selectedKey = props["selected_key"] as? String
        let hapticSpec: Any = props["haptic"] ?? "selection"
        let rawSections = props["sections"] as? [[String: Any]] ?? []
        let parsedSections = parseSections(rawSections, selectedKey: selectedKey)

        guard !parsedSections.isEmpty else {
            reply.resolve(["cancelled": true])
            return
        }

        let menuController = NativePopoverMenuController(
            sections: parsedSections,
            hapticSpec: hapticSpec
        ) { [weak self] selectedItemKey in
            guard let self, let session = self.activeSession, session.sessionId == resolvedSessionId else {
                return
            }
            self.activeSession = nil
            session.controller?.dismiss(animated: true) {
                session.reply.resolve([
                    "cancelled": false,
                    "key": selectedItemKey
                ])
            }
        }

        menuController.modalPresentationStyle = .popover
        let maxHeight = max(220, (context.webView?.bounds.height ?? 600) * 0.6)
        menuController.preferredContentSize = menuController.computePreferredSize(maxHeight: maxHeight)

        if let popover = menuController.popoverPresentationController {
            popover.delegate = self
            let sourceView = context.webView ?? presenter.view!
            popover.sourceView = sourceView
            if let anchorRect {
                popover.sourceRect = CGRect(
                    x: anchorRect.origin.x,
                    y: anchorRect.origin.y,
                    width: max(1, anchorRect.width),
                    height: max(1, anchorRect.height)
                )
            } else {
                popover.sourceRect = CGRect(
                    x: sourceView.bounds.midX,
                    y: sourceView.bounds.midY,
                    width: 1,
                    height: 1
                )
                popover.permittedArrowDirections = []
            }
            if UIKitCodec.boolValue(props["hide_arrow"]) == true {
                popover.permittedArrowDirections = []
            }
        }

        activeSession = ActiveSession(sessionId: resolvedSessionId, controller: menuController, reply: reply)
        presenter.present(menuController, animated: true)
    }

    func dismiss(sessionId: String?) {
        guard let session = activeSession else { return }
        if let sessionId, session.sessionId != sessionId {
            return
        }
        activeSession = nil
        session.controller?.dismiss(animated: true)
        session.reply.resolve(["cancelled": true])
    }

    func invalidate() {
        dismiss(sessionId: nil)
    }

    func adaptivePresentationStyle(
        for controller: UIPresentationController,
        traitCollection: UITraitCollection
    ) -> UIModalPresentationStyle {
        .none
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard let session = activeSession,
              session.controller === presentationController.presentedViewController else {
            return
        }
        activeSession = nil
        session.reply.resolve(["cancelled": true])
    }

    private func parseSections(_ rawSections: [[String: Any]], selectedKey: String?) -> [NativeMenuSectionModel] {
        rawSections.compactMap { section in
            let title = section["title"] as? String
            let rawItems = section["items"] as? [[String: Any]] ?? []
            let items: [NativeMenuItemModel] = rawItems.compactMap { item in
                guard let key = item["key"] as? String, !key.isEmpty else { return nil }
                let label = item["label"] as? String ?? key
                let subtitle = item["description"] as? String
                let icon = UIKitCodec.parseSymbolImage(item["icon"])
                let isDisabled = UIKitCodec.boolValue(item["disabled"]) ?? false
                let isDestructive = (item["tone"] as? String) == "destructive"
                let isSelected = UIKitCodec.boolValue(item["selected"]) ?? (selectedKey == key)
                return NativeMenuItemModel(
                    key: key,
                    label: label,
                    subtitle: subtitle,
                    icon: icon,
                    isDisabled: isDisabled,
                    isDestructive: isDestructive,
                    isSelected: isSelected
                )
            }
            guard !items.isEmpty else { return nil }
            return NativeMenuSectionModel(title: title, items: items)
        }
    }
}
