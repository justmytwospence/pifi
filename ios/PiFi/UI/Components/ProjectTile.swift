import Foundation
import SwiftUI

/// A stable hue (0-359) for a project name, as the web's `projectHue`.
func projectHue(_ name: String) -> Double {
  var h: UInt64 = 0
  for scalar in name.unicodeScalars {
    let unit = UInt64(String(scalar).utf16.first ?? 0)
    h = (h &* 31 &+ unit) & 0xFFFF_FFFF
  }
  return Double(h % 360)
}

/// One or two letters for a project, as the web's `projectInitials`: the initials of its first two
/// words (split at hyphens, spaces, dots, underscores and capitals), or a single word's first two.
func projectInitials(_ name: String) -> String {
  var spaced = ""
  var previous: Character?
  for c in name.trimmingCharacters(in: .whitespaces) {
    if let p = previous, c.isUppercase, p.isLowercase || p.isNumber { spaced.append(" ") }
    spaced.append(c)
    previous = c
  }
  let words = spaced.split(whereSeparator: { " \t\n-_./".contains($0) }).map(String.init)
  guard let first = words.first else { return "?" }
  if words.count > 1, let a = first.first, let b = words[1].first {
    return (String(a) + String(b)).uppercased()
  }
  let letters = Array(first)
  return letters.prefix(1).map(String.init).joined().uppercased()
    + (letters.count > 1 ? String(letters[1]).lowercased() : "")
}

/// sRGB for an OKLCH colour (CSS `oklch(L C h)`), clamped to the gamut.
func oklch(_ l: Double, _ c: Double, _ hue: Double) -> RGBA {
  let rad = hue * .pi / 180
  let a = c * cos(rad)
  let b = c * sin(rad)
  let l_ = l + 0.3963377774 * a + 0.2158037573 * b
  let m_ = l - 0.1055613458 * a - 0.0638541728 * b
  let s_ = l - 0.0894841775 * a - 1.2914855480 * b
  let (L, M, S) = (l_ * l_ * l_, m_ * m_ * m_, s_ * s_ * s_)
  let lin = [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.7076147010 * S,
  ]
  let gamma = lin.map { v -> Double in
    let x = max(0, min(1, v))
    return x <= 0.0031308 ? 12.92 * x : 1.055 * pow(x, 1 / 2.4) - 0.055
  }
  return RGBA(r: gamma[0], g: gamma[1], b: gamma[2])
}

/// A project's letter tile, as the web's small `ProjectAvatar`; its name is always beside it.
struct ProjectTile: View {
  let name: String
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let dark = scheme == .dark
    let hue = projectHue(name)
    let fill = oklch(0.66, 0.15, hue).mixed(with: Theme.rgba(\.surface, dark: dark), 0.24)
    let ink = oklch(0.48, 0.16, hue).mixed(with: Theme.rgba(\.text, dark: dark), 0.72)
    Text(projectInitials(name))
      .font(.system(size: 9, weight: .bold))
      .tracking(-0.2)
      .foregroundStyle(Color(uiColor: ink.uiColor))
      .padding(.horizontal, 3)
      .frame(minWidth: 16, minHeight: 16)
      .background(Color(uiColor: fill.uiColor), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
      .accessibilityHidden(true)
  }
}
