import SwiftUI

/// Attention as the web's phone list: the Open / Dismissed / History switch as the first row, then
/// card rows under each group's heading.
struct AttentionView: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    let list = model.attention
    List {
      if let list {
        Picker(
          "Show",
          selection: Binding(
            get: { list.show },
            set: { model.setAttentionShow($0) })
        ) {
          Text("Open \(list.openCount)").tag("open")
          Text("Dismissed").tag("dismissed")
          Text("History").tag("history")
        }
        .pickerStyle(.segmented)
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 6, trailing: 16))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
      }
      ForEach(list?.groups ?? []) { group in
        if !group.rows.isEmpty {
          GroupHeader(label: group.label, count: group.rows.count)
            .cardListRow(vertical: 0)
          ForEach(group.rows) { row in
            card(row)
          }
        }
      }
      ExternalRowsSection(rows: list?.external ?? [])
      Color.clear.frame(height: 8).cardListRow(vertical: 0)
    }
    .listStyle(.plain)
    .scrollContentBackground(.hidden)
    .background(Theme.bg)
    .environment(\.defaultMinListRowHeight, 0)
    .overlay {
      if let list, list.groups.allSatisfy({ $0.rows.isEmpty }), (list.external ?? []).isEmpty {
        ContentUnavailableView("Nothing needs you", systemImage: "checkmark.circle")
      }
    }
    .navigationTitle("Attention")
    .navigationBarTitleDisplayMode(.large)
  }

  private func card(_ row: AttentionRow) -> some View {
    Button {
      model.push(ScreenRef(key: "attention:\(row.key)", path: row.detailPath, title: "Attention item"))
    } label: {
      HStack(alignment: .top, spacing: 12) {
        StatusGlyph(status: row.status)
          .frame(height: 20)
        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(row.title)
              .font(.subheadline.weight(.semibold))
              .foregroundStyle(Theme.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            Text(row.time)
              .font(.caption)
              .monospacedDigit()
              .foregroundStyle(Theme.subtle)
          }
          if !row.meta.isEmpty {
            Text(row.meta)
              .font(.footnote)
              .foregroundStyle(Theme.muted)
              .lineLimit(1)
          }
        }
      }
      .accessibilityElement(children: .combine)
    }
    .buttonStyle(CardButtonStyle())
    .swipeActions(edge: .trailing) {
      if row.canClear {
        Button("Clear") { model.attentionAction(row.key, .clear) }.tint(.indigo)
      }
      if row.canDismiss {
        Button("Dismiss") { model.attentionAction(row.key, .dismiss) }.tint(.gray)
      }
    }
    .swipeActions(edge: .leading) {
      if let path = row.sessionPath {
        Button("Open session") { model.open(path) }.tint(Theme.accent)
      }
    }
    .cardListRow()
  }
}
