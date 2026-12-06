import UIKit

final class HapticTrigger: UIKitTrigger {
    let kind = "haptic"

    func trigger(props: [String: Any], context: UIKitPresentationContext) {
        UIKitCodec.triggerHaptic(props["style"] ?? "light")
    }
}
