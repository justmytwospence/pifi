import SwiftUI

struct SessionsView: View {
  @Environment(AppModel.self) private var model
  @State private var query = ""
  @State private var showOptions = false
  @State private var renaming: SessionRow?
  @State private var newTitle = ""

  var body: some View {
    let list = model.sessions
    List {
      ForEach(list?.sections ?? []) { section in
        Section {
          ForEach(section.rows) { row in
            NavigationLink(value: ScreenRef(key: "session:\(row.id)", path: row.path, title: row.title)) {
              SessionRowView(row: row)
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: true) { trailing(row) }
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
              if row.canClear {
                Button("Clear") { model.sessionAction(row.id, .clear) }.tint(.indigo)
              }
            }
            .contextMenu { menu(row) }
          }
        } header: {
          if section.key != "all" {
            HStack {
              Text(section.label).foregroundStyle(Theme.color(section.tone))
              Spacer()
              Text("\(section.rows.count)").foregroundStyle(.secondary)
            }
            .font(.subheadline.weight(.semibold))
            .textCase(nil)
          }
        }
      }
    }
    .listStyle(.plain)
    .overlay {
      if let list, let title = list.emptyTitle {
        ContentUnavailableView(title, systemImage: "bubble.left.and.bubble.right")
      }
    }
    .navigationTitle(list?.scope?.name ?? "All sessions")
    .toolbarTitleMenu {
      Button("All sessions") { model.setSessionList(SessionListUpdate(scopeId: .some(nil))) }
      ForEach(list?.scopes ?? []) { scope in
        Button(scope.name) { model.setSessionList(SessionListUpdate(scopeId: .some(scope.id))) }
      }
    }
    .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search sessions")
    .task(id: query) {
      guard let current = model.sessions?.query, current != query else { return }
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
      model.setSessionList(SessionListUpdate(query: query))
    }
    .onAppear { query = model.sessions?.query ?? "" }
    .safeAreaInset(edge: .top, spacing: 0) {
      if let list, list.filters.count > 1 { FilterChips(list: list) }
    }
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button {
          showOptions = true
        } label: {
          Label("View options", systemImage: "slider.horizontal.3")
        }
      }
    }
    .sheet(isPresented: $showOptions) {
      if let list { SessionOptionsSheet(list: list) }
    }
    .overlay(alignment: .bottomTrailing) { newSessionButton(list) }
    .alert("Rename session", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
      TextField("Title", text: $newTitle)
      Button("Cancel", role: .cancel) {}
      Button("Rename") {
        if let row = renaming, !newTitle.trimmingCharacters(in: .whitespaces).isEmpty {
          model.sessionAction(row.id, .rename, title: newTitle)
        }
      }
    }
  }

  @ViewBuilder private func trailing(_ row: SessionRow) -> some View {
    if row.busy {
      Button("Stop") { model.sessionAction(row.id, .stop) }.tint(.red)
    } else if !row.archived && !row.readOnly {
      Button("Archive") { model.sessionAction(row.id, .archive) }.tint(.orange)
    }
  }

  @ViewBuilder private func menu(_ row: SessionRow) -> some View {
    Button {
      newTitle = row.title
      renaming = row
    } label: {
      Label("Rename", systemImage: "pencil")
    }
    if let url = URL(string: row.path, relativeTo: model.server)?.absoluteURL {
      ShareLink(item: url) { Label("Share link", systemImage: "square.and.arrow.up") }
    }
    if row.archived {
      Button { model.sessionAction(row.id, .unarchive) } label: { Label("Unarchive", systemImage: "tray.and.arrow.up") }
    } else if !row.readOnly {
      Button { model.sessionAction(row.id, .archive) } label: { Label("Archive", systemImage: "archivebox") }
    }
    if row.busy {
      Button(role: .destructive) { model.sessionAction(row.id, .stop) } label: { Label("Stop", systemImage: "stop.circle") }
    }
  }

  private func newSessionButton(_ list: SessionList?) -> some View {
    Button {
      model.sheet = WebDestination(title: "New session", path: "/code?launch=new")
    } label: {
      Image(systemName: "plus")
        .font(.title2.weight(.semibold))
        .frame(width: 56, height: 56)
    }
    .buttonStyle(.glassProminent)
    .buttonBorderShape(.circle)
    .disabled(!(list?.canStart ?? false))
    .accessibilityLabel("New session")
    .accessibilityHint(list?.startHint ?? "")
    .padding(.trailing, 20)
    .padding(.bottom, 12)
  }
}

private struct FilterChips: View {
  let list: SessionList
  @Environment(AppModel.self) private var model

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(list.filters) { filter in
          let selected = filter.value == list.filter
          Button {
            AppConfig.services.haptic("select")
            model.setSessionList(SessionListUpdate(filter: filter.value))
          } label: {
            HStack(spacing: 5) {
              Text(filter.label)
              if let count = filter.count { Text("\(count)").foregroundStyle(selected ? .primary : .secondary) }
            }
            .font(.subheadline.weight(selected ? .semibold : .regular))
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
          }
          .buttonStyle(.plain)
          .glassEffect(selected ? .regular.tint(Theme.accent.opacity(0.35)).interactive() : .regular.interactive(), in: Capsule())
          .accessibilityAddTraits(selected ? .isSelected : [])
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 8)
    }
  }
}
