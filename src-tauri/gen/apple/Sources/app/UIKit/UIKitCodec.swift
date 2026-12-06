import UIKit

@_silgen_name("app_built_with_ios26_sdk")
private func appBuiltWithIOS26SDK() -> Bool

enum UIKitSpace: String {
    case viewport
    case document
}

enum UIKitSizeMode: String {
    case exact
    case intrinsic
    case intrinsicWidth = "intrinsic-width"
    case intrinsicHeight = "intrinsic-height"
}

enum UIKitAnchor: String {
    case center
    case topLeft = "top-left"
    case topCenter = "top-center"
    case topRight = "top-right"
    case leftCenter = "left-center"
    case rightCenter = "right-center"
    case bottomLeft = "bottom-left"
    case bottomCenter = "bottom-center"
    case bottomRight = "bottom-right"
}

struct UIKitViewportPlacementSpec: Equatable {
    let anchor: UIKitAnchor
    let insets: UIEdgeInsets
    /// Per-edge safe-area extra inset (`nil` ignores edge; `0` applies raw safe area; `> 0` adds extra when safe area > 0).
    let safeTop: CGFloat?
    let safeBottom: CGFloat?
    let safeLeft: CGFloat?
    let safeRight: CGFloat?
    let width: CGFloat?
    let height: CGFloat?

    func totalInsets(for safeArea: UIEdgeInsets) -> UIEdgeInsets {
        func edge(_ base: CGFloat, _ safe: CGFloat, _ extra: CGFloat?) -> CGFloat {
            base + (extra.map { safe > 0 ? safe + $0 : 0 } ?? 0)
        }
        return UIEdgeInsets(
            top: edge(insets.top, safeArea.top, safeTop),
            left: edge(insets.left, safeArea.left, safeLeft),
            bottom: edge(insets.bottom, safeArea.bottom, safeBottom),
            right: edge(insets.right, safeArea.right, safeRight)
        )
    }
}

struct UIKitTransformSpec: Equatable {
    let x: CGFloat
    let y: CGFloat
    let scale: CGFloat
    let rotation: CGFloat

    static let identity = UIKitTransformSpec(x: 0, y: 0, scale: 1, rotation: 0)

    var affineTransform: CGAffineTransform {
        var transform = CGAffineTransform.identity
        if x != 0 || y != 0 {
            transform = transform.translatedBy(x: x, y: y)
        }
        if rotation != 0 {
            transform = transform.rotated(by: rotation)
        }
        if scale != 1 {
            transform = transform.scaledBy(x: scale, y: scale)
        }
        return transform
    }
}

struct UIKitNodeStyle {
    let opacity: CGFloat?
    let interactive: Bool?
    let zIndex: CGFloat?
    let transform: UIKitTransformSpec?
    let clipRect: CGRect?
}

enum UIKitEasing {
    case easeOut
    case easeInOut
    case linear
    case spring(damping: CGFloat, velocity: CGFloat)
    case cubic(CGFloat, CGFloat, CGFloat, CGFloat)

    func makeTimingParameters() -> UITimingCurveProvider {
        switch self {
        case .easeOut:
            return UICubicTimingParameters(animationCurve: .easeOut)
        case .easeInOut:
            return UICubicTimingParameters(animationCurve: .easeInOut)
        case .linear:
            return UICubicTimingParameters(animationCurve: .linear)
        case .spring(let damping, let velocity):
            return UISpringTimingParameters(
                dampingRatio: max(0.05, min(damping, 1.5)),
                initialVelocity: CGVector(dx: velocity, dy: velocity)
            )
        case .cubic(let x1, let y1, let x2, let y2):
            return UICubicTimingParameters(
                controlPoint1: CGPoint(x: x1, y: y1),
                controlPoint2: CGPoint(x: x2, y: y2)
            )
        }
    }
}

struct UIKitTransitionSpec {
    let duration: TimeInterval
    let easing: UIKitEasing
    let fromStyle: UIKitNodeStyle?
}

enum UIKitCodec {
    static var isIOS26LiquidGlassAvailable: Bool {
        guard #available(iOS 26.0, *), appBuiltWithIOS26SDK() else { return false }
        if (Bundle.main.object(forInfoDictionaryKey: "UIDesignRequiresCompatibility") as? Bool) == true {
            return false
        }
        return true
    }

    static func boolValue(_ value: Any?) -> Bool? {
        (value as? NSNumber)?.boolValue
    }

    static func cgFloatValue(_ value: Any?) -> CGFloat? {
        guard let number = value as? NSNumber else { return nil }
        let raw = number.doubleValue
        guard raw.isFinite else { return nil }
        return CGFloat(raw)
    }

    static func doubleValue(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber else { return nil }
        let raw = number.doubleValue
        return raw.isFinite ? raw : nil
    }

    static func parseRect(_ raw: Any?) -> CGRect? {
        guard let dict = raw as? [String: Any],
              let x = cgFloatValue(dict["x"]),
              let y = cgFloatValue(dict["y"]),
              let width = cgFloatValue(dict["width"]),
              let height = cgFloatValue(dict["height"]) else {
            return nil
        }
        return CGRect(x: x, y: y, width: max(0, width), height: max(0, height))
    }

    static func parseSpace(_ raw: Any?) -> UIKitSpace {
        guard let str = raw as? String, let space = UIKitSpace(rawValue: str) else {
            return .viewport
        }
        return space
    }

    static func parseSizeMode(_ raw: Any?) -> UIKitSizeMode {
        guard let str = raw as? String, let mode = UIKitSizeMode(rawValue: str) else {
            return .exact
        }
        return mode
    }

    static func parseAnchor(_ raw: Any?) -> UIKitAnchor {
        guard let str = raw as? String, let anchor = UIKitAnchor(rawValue: str) else {
            return .center
        }
        return anchor
    }

    static func parseViewportPlacement(_ raw: Any?) -> UIKitViewportPlacementSpec? {
        guard let dict = raw as? [String: Any] else { return nil }
        let insetsDict = dict["insets"] as? [String: Any]
        let safeDict = dict["safe_area"] as? [String: Any]
        let sizeDict = dict["size"] as? [String: Any]

        func safeEdge(_ key: String) -> CGFloat? {
            guard let number = safeDict?[key] as? NSNumber else { return nil }
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                return number.boolValue ? 0 : nil
            }
            return number.doubleValue.isFinite ? CGFloat(number.doubleValue) : nil
        }

        return UIKitViewportPlacementSpec(
            anchor: parseAnchor(dict["anchor"]),
            insets: UIEdgeInsets(
                top: cgFloatValue(insetsDict?["top"]) ?? 0,
                left: cgFloatValue(insetsDict?["left"]) ?? 0,
                bottom: cgFloatValue(insetsDict?["bottom"]) ?? 0,
                right: cgFloatValue(insetsDict?["right"]) ?? 0
            ),
            safeTop: safeEdge("top"),
            safeBottom: safeEdge("bottom"),
            safeLeft: safeEdge("left"),
            safeRight: safeEdge("right"),
            width: cgFloatValue(sizeDict?["width"]).map { max(0, $0) },
            height: cgFloatValue(sizeDict?["height"]).map { max(0, $0) }
        )
    }

    static func parseTransform(_ raw: Any?) -> UIKitTransformSpec? {
        guard let dict = raw as? [String: Any] else { return nil }
        let x = cgFloatValue(dict["x"]) ?? 0
        let y = cgFloatValue(dict["y"]) ?? 0
        let scale = cgFloatValue(dict["scale"]) ?? 1
        let rotation = cgFloatValue(dict["rotation"]) ?? 0
        return UIKitTransformSpec(x: x, y: y, scale: scale, rotation: rotation)
    }

    static func parseNodeStyle(_ raw: Any?) -> UIKitNodeStyle? {
        guard let dict = raw as? [String: Any] else { return nil }
        return UIKitNodeStyle(
            opacity: cgFloatValue(dict["opacity"]).map { min(max($0, 0), 1) },
            interactive: boolValue(dict["interactive"]),
            zIndex: cgFloatValue(dict["z_index"]),
            transform: parseTransform(dict["transform"]),
            clipRect: parseRect(dict["clip_rect"])
        )
    }

    static func parseTransition(_ raw: Any?) -> UIKitTransitionSpec? {
        guard let dict = raw as? [String: Any] else { return nil }
        let duration = max(0, doubleValue(dict["duration"]) ?? 0)
        let easing = parseEasing(dict["easing"])
        let fromStyle = parseNodeStyle(dict["from_style"])
        return UIKitTransitionSpec(duration: duration, easing: easing, fromStyle: fromStyle)
    }

    static func parseEasing(_ raw: Any?) -> UIKitEasing {
        if let name = raw as? String {
            switch name {
            case "ease_in_out":
                return .easeInOut
            case "linear":
                return .linear
            case "spring":
                return .spring(damping: 0.85, velocity: 0)
            default:
                return .easeOut
            }
        }
        if let points = raw as? [Any], points.count == 4,
           let x1 = cgFloatValue(points[0]),
           let y1 = cgFloatValue(points[1]),
           let x2 = cgFloatValue(points[2]),
           let y2 = cgFloatValue(points[3]) {
            return .cubic(x1, y1, x2, y2)
        }
        if let dict = raw as? [String: Any], dict["type"] as? String == "spring" {
            let damping = cgFloatValue(dict["damping"]) ?? 0.85
            let velocity = cgFloatValue(dict["velocity"]) ?? 0
            return .spring(damping: damping, velocity: velocity)
        }
        return .easeOut
    }

    static func colorCacheKey(_ raw: Any?) -> String? {
        if let str = raw as? String {
            return str
        }
        if let dict = raw as? [String: Any],
           let light = dict["light"] as? String,
           let dark = dict["dark"] as? String {
            return "\(light)|\(dark)"
        }
        return nil
    }

    static func parseDynamicColor(_ raw: Any?) -> UIColor? {
        if let str = raw as? String {
            return parseSingleColor(str)
        }
        guard let dict = raw as? [String: Any],
              let lightString = dict["light"] as? String,
              let darkString = dict["dark"] as? String,
              let lightColor = parseSingleColor(lightString),
              let darkColor = parseSingleColor(darkString) else {
            return nil
        }
        if lightString == darkString {
            return lightColor
        }
        return UIColor { traits in
            traits.userInterfaceStyle == .dark ? darkColor : lightColor
        }
    }

    static func parseSingleColor(_ raw: String) -> UIColor? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        switch value {
        case "label": return .label
        case "secondaryLabel": return .secondaryLabel
        case "tertiaryLabel": return .tertiaryLabel
        case "systemBlue": return .systemBlue
        case "systemRed": return .systemRed
        case "systemGreen": return .systemGreen
        case "systemBackground": return .systemBackground
        case "secondarySystemBackground": return .secondarySystemBackground
        case "clear": return .clear
        default: break
        }

        let lowered = value.lowercased()
        if lowered.hasPrefix("#") {
            let hex = String(lowered.dropFirst())
            let expanded: String
            switch hex.count {
            case 3:
                expanded = hex.map { "\($0)\($0)" }.joined() + "ff"
            case 4:
                expanded = hex.map { "\($0)\($0)" }.joined()
            case 6:
                expanded = hex + "ff"
            case 8:
                expanded = hex
            default:
                return nil
            }
            guard let rgba = UInt64(expanded, radix: 16) else { return nil }
            let r = CGFloat((rgba & 0xff000000) >> 24) / 255.0
            let g = CGFloat((rgba & 0x00ff0000) >> 16) / 255.0
            let b = CGFloat((rgba & 0x0000ff00) >> 8) / 255.0
            let a = CGFloat(rgba & 0x000000ff) / 255.0
            return UIColor(red: r, green: g, blue: b, alpha: a)
        }

        let prefix: String
        if lowered.hasPrefix("rgba(") {
            prefix = "rgba("
        } else if lowered.hasPrefix("rgb(") {
            prefix = "rgb("
        } else {
            return nil
        }
        guard lowered.hasSuffix(")") else { return nil }
        let inner = lowered.dropFirst(prefix.count).dropLast()
        let parts = inner
            .replacingOccurrences(of: ",", with: " ")
            .replacingOccurrences(of: "/", with: " ")
            .split(whereSeparator: { $0.isWhitespace })
            .map(String.init)
        guard parts.count == 3 || parts.count == 4 else { return nil }

        func parseChannel(_ token: String, maxVal: CGFloat) -> CGFloat? {
            if token.hasSuffix("%"), let num = Double(token.dropLast()) {
                return min(max(CGFloat(num) / 100.0, 0), 1)
            }
            guard let num = Double(token) else { return nil }
            return min(max(CGFloat(num) / maxVal, 0), 1)
        }

        guard let r = parseChannel(parts[0], maxVal: 255),
              let g = parseChannel(parts[1], maxVal: 255),
              let b = parseChannel(parts[2], maxVal: 255) else {
            return nil
        }
        let a: CGFloat
        if parts.count == 4 {
            guard let parsedAlpha = parseChannel(parts[3], maxVal: 1) else { return nil }
            a = parsedAlpha
        } else {
            a = 1
        }
        return UIColor(red: r, green: g, blue: b, alpha: a)
    }

    static func parseSymbolImage(_ raw: Any?) -> UIImage? {
        if let name = raw as? String {
            guard !name.isEmpty else { return nil }
            return UIImage(systemName: name)
        }
        guard let dict = raw as? [String: Any],
              let name = dict["name"] as? String,
              !name.isEmpty else {
            return nil
        }

        var configs: [UIImage.SymbolConfiguration] = []
        let weight = parseSymbolWeight(dict["weight"] as? String)
        if let pointSize = cgFloatValue(dict["point_size"]), pointSize > 0 {
            if let weight {
                configs.append(UIImage.SymbolConfiguration(pointSize: pointSize, weight: weight))
            } else {
                configs.append(UIImage.SymbolConfiguration(pointSize: pointSize))
            }
        } else if let weight {
            configs.append(UIImage.SymbolConfiguration(weight: weight))
        }

        if let scale = parseSymbolScale(dict["scale"] as? String) {
            configs.append(UIImage.SymbolConfiguration(scale: scale))
        }

        var combined: UIImage.SymbolConfiguration?
        for config in configs {
            combined = combined?.applying(config) ?? config
        }

        var image = combined != nil
            ? UIImage(systemName: name, withConfiguration: combined)
            : UIImage(systemName: name)

        if let color = parseDynamicColor(dict["color"]) {
            image = image?.withTintColor(color, renderingMode: .alwaysOriginal)
        }
        return image
    }

    static func triggerHaptic(_ raw: Any?) {
        let style: String
        if let str = raw as? String {
            style = str
        } else if let flag = boolValue(raw) {
            guard flag else { return }
            style = "light"
        } else {
            return
        }

        switch style {
        case "light":
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case "medium":
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case "heavy":
            UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
        case "soft":
            UIImpactFeedbackGenerator(style: .soft).impactOccurred()
        case "rigid":
            UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
        case "selection":
            UISelectionFeedbackGenerator().selectionChanged()
        case "success":
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning":
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case "error":
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        default:
            break
        }
    }

    private static func parseSymbolWeight(_ raw: String?) -> UIImage.SymbolWeight? {
        switch raw {
        case "ultra_light": return .ultraLight
        case "thin": return .thin
        case "light": return .light
        case "regular": return .regular
        case "medium": return .medium
        case "semibold": return .semibold
        case "bold": return .bold
        case "heavy": return .heavy
        case "black": return .black
        default: return nil
        }
    }

    private static func parseSymbolScale(_ raw: String?) -> UIImage.SymbolScale? {
        switch raw {
        case "small": return .small
        case "medium": return .medium
        case "large": return .large
        default: return nil
        }
    }
}
