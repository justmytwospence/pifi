import SwiftUI

struct MoreView: View {
  @Environment(AppModel.self) private var model
  @State private var switching = false

  var body: some View {
    List {
      Section {
        ForEach(model.nav?.more ?? []) { dest in
          NavigationLink(value: ScreenRef(key: dest.id, path: dest.path, title: dest.label)) {
            HStack(spacing: 14) {
              Image(systemName: Symbols.symbol(dest.id))
                .font(.title3)
                .foregroundStyle(Theme.accent)
                .frame(width: 28)
              VStack(alignment: .leading, spacing: 2) {
                Text(dest.label).font(.headline).foregroundStyle(Theme.text)
                Text(dest.description).font(.subheadline).foregroundStyle(Theme.muted)
              }
              Spacer(minLength: 4)
              if let badge = dest.badge, badge.count > 0 {
                Text("\(badge.count)")
                  .font(.caption.weight(.semibold))
                  .foregroundStyle(.white)
                  .padding(.horizontal, 8)
                  .padding(.vertical, 2)
                  .background(Theme.color(badge.tone), in: Capsule())
              }
            }
            .accessibilityElement(children: .combine)
          }
          .listRowBackground(Theme.surface)
        }
      }
      Section {
        LabeledContent("Server") {
          Text(model.serverLabel).foregroundStyle(Theme.muted)
        }
        .foregroundStyle(Theme.text)
        .listRowBackground(Theme.surface)
        Button("Switch server") { switching = true }
          .foregroundStyle(Theme.accent)
          .listRowBackground(Theme.surface)
          .confirmationDialog(
            "Switch to another PiFi server?", isPresented: $switching, titleVisibility: .visible
          ) {
            Button("Switch server", role: .destructive) { model.leaveServer() }
          } message: {
            Text("You stay signed in to \(model.serverLabel) and can connect to it again.")
          }
      } footer: {
        Text("PiFi \(AppConfig.version)")
          .foregroundStyle(Theme.subtle)
          .frame(maxWidth: .infinity)
          .padding(.top, 8)
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .background(Theme.bg)
    .navigationTitle("More")
  }
}
