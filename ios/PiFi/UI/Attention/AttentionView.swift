import SwiftUI

struct AttentionView: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    let list = model.attention
    List {
      ForEach(list?.groups ?? []) { group in
        Section {
          ForEach(group.rows) { row in
            NavigationLink(
              value: ScreenRef(key: "attention:\(row.key)", path: row.detailPath, title: "Attention item")
            ) {
              HStack(alignment: .top, spacing: 12) {
                StatusGlyph(status: row.status).padding(.top, 1)
                VStack(alignment: .leading, spacing: 3) {
                  Text(row.title).font(.headline).lineLimit(2)
                  Text(row.meta).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
                Spacer(minLength: 4)
                Text(row.time).font(.footnote).foregroundStyle(.tertiary)
              }
              .accessibilityElement(children: .combine)
            }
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
          }
        } header: {
          Text(group.label)
            .foregroundStyle(Theme.color(group.tone))
            .font(.subheadline.weight(.semibold))
            .textCase(nil)
        }
      }
    }
    .listStyle(.plain)
    .overlay {
      if let list, list.groups.allSatisfy({ $0.rows.isEmpty }) {
        ContentUnavailableView("Nothing needs you", systemImage: "checkmark.circle")
      }
    }
    .navigationTitle("Attention")
    .safeAreaInset(edge: .top, spacing: 0) {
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
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
      }
    }
  }
}
