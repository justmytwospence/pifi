import SwiftUI

/// Sessions another runtime owns (session feeds), after PiFi's own: read-only cards that push PiFi's own page for
/// each. No swipe actions and no context menu: PiFi does not act on them.
struct ExternalRowsSection: View {
  @Environment(AppModel.self) private var model
  let rows: [ExternalRow]

  var body: some View {
    if !rows.isEmpty {
      GroupHeader(label: "Other runtimes", count: rows.count)
        .cardListRow(vertical: 0)
      ForEach(rows) { row in
        Button {
          model.push(ScreenRef(key: "external:\(row.key)", path: row.path, title: row.title))
        } label: {
          HStack(alignment: .top, spacing: 12) {
            StatusGlyph(status: row.status)
              .frame(height: 20)
            VStack(alignment: .leading, spacing: 2) {
              Text(row.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.text)
                .lineLimit(1)
              Text(row.meta)
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .lineLimit(2)
            }
          }
          .accessibilityElement(children: .combine)
        }
        .buttonStyle(CardButtonStyle())
        .cardListRow()
      }
    }
  }
}
