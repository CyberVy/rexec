import UIKit

/// Imperative presenter for UIAlertController in both `.alert` and `.actionSheet` styles.
final class AlertPresenter: UIKitPresenter {
    private let alertStyle: UIAlertController.Style
    private var activeSessions: [String: ActiveSession] = [:]

    private final class ActiveSession {
        weak var controller: UIAlertController?
        let reply: IOSBridgeReply
        var observers: [NSObjectProtocol] = []

        init(controller: UIAlertController, reply: IOSBridgeReply) {
            self.controller = controller
            self.reply = reply
        }

        deinit {
            for observer in observers {
                NotificationCenter.default.removeObserver(observer)
            }
        }
    }

    init(style: UIAlertController.Style) {
        self.alertStyle = style
    }

    var kind: String {
        alertStyle == .alert ? "alert" : "action_sheet"
    }

    func present(
        sessionId: String?,
        anchorRect: CGRect?,
        props: [String: Any],
        context: UIKitPresentationContext,
        reply: IOSBridgeReply
    ) {
        guard let presenter = context.presentingViewController else {
            reply.reject(code: "UNAVAILABLE", message: "No view controller available to present \(kind)")
            return
        }

        let resolvedSessionId = sessionId ?? UUID().uuidString
        dismiss(sessionId: resolvedSessionId)

        let title = props["title"] as? String
        let message = props["message"] as? String
        let alert = UIAlertController(title: title, message: message, preferredStyle: alertStyle)
        let session = ActiveSession(controller: alert, reply: reply)

        var nonEmptyGuardedActions: [UIAlertAction] = []

        if alertStyle == .alert, let textFields = props["text_fields"] as? [[String: Any]] {
            for fieldSpec in textFields {
                alert.addTextField { textField in
                    textField.placeholder = fieldSpec["placeholder"] as? String
                    textField.text = fieldSpec["initial_value"] as? String
                    textField.isSecureTextEntry = UIKitCodec.boolValue(fieldSpec["secure"]) ?? false
                    textField.clearButtonMode = .whileEditing
                    if let keyboard = fieldSpec["keyboard_type"] as? String {
                        textField.keyboardType = Self.parseKeyboardType(keyboard)
                    }
                }
            }
        }

        let actions = props["actions"] as? [[String: Any]] ?? []
        var preferredAction: UIAlertAction?

        for actionSpec in actions {
            guard let key = actionSpec["key"] as? String, !key.isEmpty else { continue }
            let label = actionSpec["label"] as? String ?? key
            let style = Self.parseActionStyle(actionSpec["style"] as? String)
            let isDisabled = UIKitCodec.boolValue(actionSpec["disabled"]) ?? false
            let disableWhenEmpty = UIKitCodec.boolValue(actionSpec["disable_when_empty"]) ?? false
            let isPreferred = UIKitCodec.boolValue(actionSpec["preferred"]) ?? false

            let action = UIAlertAction(title: label, style: style) { [weak self, weak alert] _ in
                guard let self else { return }
                self.activeSessions.removeValue(forKey: resolvedSessionId)
                let textValues = alert?.textFields?.map { $0.text ?? "" } ?? []
                reply.resolve([
                    "cancelled": style == .cancel && (UIKitCodec.boolValue(actionSpec["is_cancel_result"]) ?? false),
                    "action_key": key,
                    "text_values": textValues
                ])
            }

            if disableWhenEmpty, let firstText = alert.textFields?.first?.text {
                action.isEnabled = !isDisabled && !firstText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                nonEmptyGuardedActions.append(action)
            } else {
                action.isEnabled = !isDisabled
            }

            alert.addAction(action)
            if isPreferred {
                preferredAction = action
            }
        }

        if let preferredAction {
            alert.preferredAction = preferredAction
        }

        if !nonEmptyGuardedActions.isEmpty, let firstField = alert.textFields?.first {
            let observer = NotificationCenter.default.addObserver(
                forName: UITextField.textDidChangeNotification,
                object: firstField,
                queue: .main
            ) { [weak firstField] _ in
                let hasText = !(firstField?.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                for guarded in nonEmptyGuardedActions {
                    guarded.isEnabled = hasText
                }
            }
            session.observers.append(observer)
        }

        if alertStyle == .actionSheet, let popover = alert.popoverPresentationController {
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
        }

        activeSessions[resolvedSessionId] = session
        presenter.present(alert, animated: true)
    }

    func dismiss(sessionId: String?) {
        if let sessionId {
            guard let session = activeSessions.removeValue(forKey: sessionId) else { return }
            session.controller?.dismiss(animated: true)
            session.reply.resolve(["cancelled": true])
        } else {
            let sessions = activeSessions
            activeSessions.removeAll()
            for session in sessions.values {
                session.controller?.dismiss(animated: false)
                session.reply.resolve(["cancelled": true])
            }
        }
    }

    func invalidate() {
        dismiss(sessionId: nil)
    }

    private static func parseActionStyle(_ raw: String?) -> UIAlertAction.Style {
        switch raw {
        case "cancel": return .cancel
        case "destructive": return .destructive
        default: return .default
        }
    }

    private static func parseKeyboardType(_ raw: String) -> UIKeyboardType {
        switch raw {
        case "url": return .URL
        case "email": return .emailAddress
        case "number": return .numberPad
        case "decimal": return .decimalPad
        case "search": return .webSearch
        default: return .default
        }
    }
}
