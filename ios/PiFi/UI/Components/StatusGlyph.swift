import SwiftUI

/// A session or attention status as a symbol coloured by tone; a spinner while it works.
struct StatusGlyph: View {
  let status: Status

  private var symbol: String {
    switch status.tone {
    case "warning": "questionmark.circle.fill"
    case "success": "circle.inset.filled"
    case "danger": "xmark.circle.fill"
    case "info": "circle.dotted"
    default: "circle"
    }
  }

  var body: some View {
    Group {
      if status.spin {
        ProgressView().controlSize(.small)
      } else {
        Image(systemName: symbol)
          .font(.system(size: 17))
          .foregroundStyle(Theme.color(status.tone))
      }
    }
    .frame(width: 22, height: 22)
    .accessibilityLabel(status.label)
  }
}
