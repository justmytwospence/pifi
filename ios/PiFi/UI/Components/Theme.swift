import Observation
import SwiftUI

/// The web app's colours, one `#rrggbbaa` per token (packages/web/src/native/palette.ts). The
/// native screens draw in them so they match the web screens around them.
struct Palette: Codable, Equatable {
  var bg, surface, surface2, surface3, border, borderStrong: String
  var text, muted, subtle, accent, accentFg, accentSoft: String
  var success, successSoft, warning, warningSoft, danger, dangerSoft, info, infoSoft: String
  var overlay: String

  /// The web's token names, in this struct's order.
  static let keys = [
    "bg", "surface", "surface-2", "surface-3", "border", "border-strong", "text", "muted", "subtle",
    "accent", "accent-fg", "accent-soft", "success", "success-soft", "warning", "warning-soft",
    "danger", "danger-soft", "info", "info-soft", "overlay",
  ]

  /// A palette from the page's `theme.colors`, or nil when any token is missing or unreadable.
  init?(colors: [String: String]) {
    var v: [String] = []
    for key in Self.keys {
      guard let hex = colors[key], RGBA(hex: hex) != nil else { return nil }
      v.append(hex)
    }
    self.init(v)
  }

  private init(_ v: [String]) {
    (bg, surface, surface2, surface3, border, borderStrong) = (v[0], v[1], v[2], v[3], v[4], v[5])
    (text, muted, subtle, accent, accentFg, accentSoft) = (v[6], v[7], v[8], v[9], v[10], v[11])
    (success, successSoft, warning, warningSoft) = (v[12], v[13], v[14], v[15])
    (danger, dangerSoft, info, infoSoft, overlay) = (v[16], v[17], v[18], v[19], v[20])
  }

  /// PiFi's own light theme (packages/web/src/styles.css), until the page sends its colours.
  static let light = Palette([
    "#f7f7f8ff", "#ffffffff", "#f0f1f3ff", "#e4e6eaff", "#1113181a", "#1113183d", "#111318ff",
    "#555966ff", "#6c707dff", "#3b63e6ff", "#ffffffff", "#e3eaffff", "#15803dff", "#dcfce7ff",
    "#b45309ff", "#fef3c7ff", "#b91c1cff", "#fee2e2ff", "#0369a1ff", "#e0f2feff", "#0f172a66",
  ])

  /// PiFi's own dark theme.
  static let dark = Palette([
    "#0d0e11ff", "#15171bff", "#1c1f25ff", "#262a32ff", "#ffffff14", "#ffffff29", "#ececf0ff",
    "#9a9ca8ff", "#7d808cff", "#6b93ffff", "#0a1020ff", "#6b93ff29", "#3ecf8eff", "#3ecf8e24",
    "#f2b63cff", "#f2b63c26", "#f16a6fff", "#f16a6f26", "#52b4ffff", "#52b4ff24", "#0000008c",
  ])
}

/// A colour parsed from `#rrggbb` or `#rrggbbaa`.
struct RGBA: Equatable {
  var r, g, b, a: Double

  init(r: Double, g: Double, b: Double, a: Double = 1) {
    (self.r, self.g, self.b, self.a) = (r, g, b, a)
  }

  init?(hex: String) {
    var s = hex.trimmingCharacters(in: .whitespaces)
    guard s.hasPrefix("#") else { return nil }
    s.removeFirst()
    guard s.count == 6 || s.count == 8, let n = UInt32(s, radix: 16) else { return nil }
    let v = s.count == 6 ? (n << 8) | 0xFF : n
    r = Double((v >> 24) & 0xFF) / 255
    g = Double((v >> 16) & 0xFF) / 255
    b = Double((v >> 8) & 0xFF) / 255
    a = Double(v & 0xFF) / 255
  }

  var uiColor: UIColor { UIColor(red: r, green: g, blue: b, alpha: a) }

  /// `amount` of self over `other` (CSS `color-mix(in srgb, self amount, other)`).
  func mixed(with other: RGBA, _ amount: Double) -> RGBA {
    RGBA(
      r: r * amount + other.r * (1 - amount), g: g * amount + other.g * (1 - amount),
      b: b * amount + other.b * (1 - amount), a: a * amount + other.a * (1 - amount))
  }
}

/// The palettes in effect, kept across launches so the first frame is already in the right colours.
@Observable
final class ThemeStore {
  static let shared = ThemeStore()

  var light: Palette
  var dark: Palette

  private init() {
    if let data = UserDefaults.standard.data(forKey: "palette"),
      let saved = try? JSONDecoder().decode([String: Palette].self, from: data)
    {
      light = saved["light"] ?? .light
      dark = saved["dark"] ?? .dark
    } else {
      light = .light
      dark = .dark
    }
  }

  /// The page sent its colours for `scheme` ("light" or "dark").
  func apply(scheme: String, colors: [String: String]) {
    guard let palette = Palette(colors: colors) else { return }
    if scheme == "dark" {
      guard palette != dark else { return }
      dark = palette
    } else {
      guard palette != light else { return }
      light = palette
    }
    if let data = try? JSONEncoder().encode(["light": light, "dark": dark]) {
      UserDefaults.standard.set(data, forKey: "palette")
    }
  }
}

extension Color {
  /// A colour with a light and a dark value, as `#rrggbbaa`.
  init(light: String, dark: String) {
    let l = RGBA(hex: light)?.uiColor ?? .clear
    let d = RGBA(hex: dark)?.uiColor ?? .clear
    self.init(uiColor: dynamicColor(light: l, dark: d))
  }
}

/// SwiftUI resolves colours off the main thread too (a glass tint), so the provider must not be
/// main-actor isolated, as the target's default isolation would make it.
nonisolated private func dynamicColor(light: UIColor, dark: UIColor) -> UIColor {
  UIColor { @Sendable traits in traits.userInterfaceStyle == .dark ? dark : light }
}

/// The web tokens as SwiftUI colours. Reading one inside a view's body tracks the store, so the
/// view redraws when the page sends new colours.
enum Theme {
  private static func token(_ key: KeyPath<Palette, String>) -> Color {
    let store = ThemeStore.shared
    return Color(light: store.light[keyPath: key], dark: store.dark[keyPath: key])
  }

  static var bg: Color { token(\.bg) }
  static var surface: Color { token(\.surface) }
  static var surface2: Color { token(\.surface2) }
  static var surface3: Color { token(\.surface3) }
  static var border: Color { token(\.border) }
  static var borderStrong: Color { token(\.borderStrong) }
  static var text: Color { token(\.text) }
  static var muted: Color { token(\.muted) }
  static var subtle: Color { token(\.subtle) }
  static var accent: Color { token(\.accent) }
  static var accentFg: Color { token(\.accentFg) }
  static var success: Color { token(\.success) }
  static var warning: Color { token(\.warning) }
  static var danger: Color { token(\.danger) }
  static var info: Color { token(\.info) }
  static var overlay: Color { token(\.overlay) }

  /// The colour for a tone name from the contract; neutral tones use the muted text colour.
  static func color(_ tone: String?) -> Color {
    switch tone {
    case "accent": accent
    case "success": success
    case "warning": warning
    case "danger": danger
    case "info": info
    default: muted
    }
  }

  /// The soft fill behind a tone (a status pill's).
  static func soft(_ tone: String?) -> Color {
    switch tone {
    case "accent": token(\.accentSoft)
    case "success": token(\.successSoft)
    case "warning": token(\.warningSoft)
    case "danger": token(\.dangerSoft)
    case "info": token(\.infoSoft)
    default: surface2
    }
  }

  /// A token's raw value in the current scheme, for colour arithmetic (project tiles).
  static func rgba(_ key: KeyPath<Palette, String>, dark: Bool) -> RGBA {
    let store = ThemeStore.shared
    return RGBA(hex: (dark ? store.dark : store.light)[keyPath: key]) ?? RGBA(r: 0, g: 0, b: 0)
  }
}
