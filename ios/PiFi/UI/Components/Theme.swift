import SwiftUI

extension Color {
  /// A colour with a light and a dark value, as 0xRRGGBB.
  init(light: UInt32, dark: UInt32) {
    self.init(
      uiColor: UIColor { traits in
        UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light)
      })
  }
}

extension UIColor {
  fileprivate convenience init(hex: UInt32) {
    self.init(
      red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
  }
}

/// The web tokens' tone colours.
enum Theme {
  static let accent = Color(light: 0x3B63E6, dark: 0x6B93FF)
  static let success = Color(light: 0x15803D, dark: 0x3ECF8E)
  static let warning = Color(light: 0xB45309, dark: 0xF2B63C)
  static let danger = Color(light: 0xB91C1C, dark: 0xF16A6F)
  static let info = Color(light: 0x0369A1, dark: 0x52B4FF)

  /// The colour for a tone name from the contract; neutral tones use the secondary label colour.
  static func color(_ tone: String?) -> Color {
    switch tone {
    case "accent": accent
    case "success": success
    case "warning": warning
    case "danger": danger
    case "info": info
    default: .secondary
    }
  }
}
