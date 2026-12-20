import SwiftUI

/// Group by, Sort by and the two toggles of the sessions list.
struct SessionOptionsSheet: View {
  let list: SessionList
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Picker("Group by", selection: binding(\.groupBy) { SessionListUpdate(groupBy: $0) }) {
            ForEach(list.groupings) { Text($0.label).tag($0.value) }
          }
          Picker("Sort by", selection: binding(\.sort) { SessionListUpdate(sort: $0) }) {
            ForEach(list.sorts) { Text($0.label).tag($0.value) }
          }
        }
        Section {
          Toggle("Needs input first", isOn: binding(\.needsInputFirst) { SessionListUpdate(needsInputFirst: $0) })
          Toggle("Subagents", isOn: binding(\.showSubagents) { SessionListUpdate(showSubagents: $0) })
        }
      }
      .navigationTitle("View options")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { dismiss() }
        }
      }
    }
    .presentationDetents([.medium])
  }

  private func binding<V>(
    _ keyPath: KeyPath<SessionList, V>, update: @escaping (V) -> SessionListUpdate
  ) -> Binding<V> {
    Binding(
      get: { (model.sessions ?? list)[keyPath: keyPath] },
      set: { model.setSessionList(update($0)) })
  }
}
