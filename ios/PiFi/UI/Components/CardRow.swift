import SwiftUI

/// A list row drawn as the web's card (a phone's session and attention rows): the surface colour on
/// the page's, rounded, slightly darker while pressed.
struct CardButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, 8)
      .padding(.vertical, 7)
      .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
      .background(
        configuration.isPressed ? Theme.surface2 : Theme.surface,
        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
  }
}

extension View {
  /// A card's place in a list: 8 pt from the edges, 2 pt from the next card, no separator.
  func cardListRow(vertical: CGFloat = 1) -> some View {
    listRowInsets(EdgeInsets(top: vertical, leading: 8, bottom: vertical, trailing: 8))
      .listRowBackground(Color.clear)
      .listRowSeparator(.hidden)
  }
}

/// A group heading above cards, as the web's: a fold chevron, then the group's status as a pill
/// (or a project's tile and name), then its count.
struct GroupHeader: View {
  let label: String
  var status: Status?
  var projectName: String?
  var count: Int?
  var collapsed: Bool?
  var toggle: (() -> Void)?

  var body: some View {
    HStack(spacing: 6) {
      if let collapsed, let toggle {
        Button(action: toggle) {
          Image(systemName: "chevron.right")
            .font(.system(size: 11, weight: .semibold))
            .rotationEffect(.degrees(collapsed ? 0 : 90))
            .foregroundStyle(Theme.subtle)
            .frame(width: 24, height: 24)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(collapsed ? "Expand" : "Collapse") \(label)")
      }
      if let status {
        HStack(spacing: 5) {
          StatusGlyph(status: status, size: 12, still: true)
            .accessibilityHidden(true)
          Text(label)
        }
        .font(.footnote.weight(.semibold))
        .foregroundStyle(Theme.color(status.tone))
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Theme.soft(status.tone), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
      } else {
        HStack(spacing: 6) {
          if let projectName { ProjectTile(name: projectName) }
          Text(label).lineLimit(1)
        }
        .font(.footnote.weight(.semibold))
        .foregroundStyle(Theme.muted)
      }
      Spacer(minLength: 4)
      if let count {
        Text("\(count)")
          .font(.footnote)
          .monospacedDigit()
          .foregroundStyle(Theme.subtle)
      }
    }
    .padding(.horizontal, 8)
    .padding(.top, 10)
    .padding(.bottom, 4)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

/// A filter chip, as the web's: the selected one filled in the text colour.
struct FilterChip: View {
  let label: String
  let count: Int?
  let selected: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 5) {
        Text(label)
        if let count { Text("\(count)").monospacedDigit().opacity(0.7) }
      }
      .font(.subheadline.weight(.medium))
      .foregroundStyle(selected ? Theme.bg : Theme.muted)
      .padding(.horizontal, 14)
      .frame(height: 34)
      .background(selected ? Theme.text : Theme.surface2, in: Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}
