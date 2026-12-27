import SwiftUI

/// The sessions list as the web's phone list: cards on the page colour under pill headings, the
/// filter chips as the list's first row (they scroll with it), search in the navigation drawer, and
/// View options and New session in the toolbar.
struct SessionsView: View {
  @Environment(AppModel.self) private var model
  @State private var query = ""
  @State private var searching = false
  @State private var renaming: SessionRow?
  @State private var newTitle = ""
  @AppStorage("sessions.collapsed") private var collapsedJSON = "[]"

  private var collapsed: Set<String> {
    Set((try? JSONDecoder().decode([String].self, from: Data(collapsedJSON.utf8))) ?? [])
  }

  private func toggle(_ key: String) {
    var set = collapsed
    if set.contains(key) { set.remove(key) } else { set.insert(key) }
    collapsedJSON = String(data: (try? JSONEncoder().encode(set.sorted())) ?? Data("[]".utf8), encoding: .utf8) ?? "[]"
  }

  var body: some View {
    let list = model.sessions
    List {
      if let list, list.filters.count > 1 {
        chips(list)
      }
      ForEach(list?.sections ?? []) { section in
        if section.key != "all" {
          GroupHeader(
            label: section.label,
            status: section.status,
            projectName: list?.groupBy == "project" ? section.label : nil,
            count: section.rows.count,
            collapsed: collapsed.contains(section.key),
            toggle: { withAnimation(.snappy) { toggle(section.key) } }
          )
          .cardListRow(vertical: 0)
        }
        if section.key == "all" || !collapsed.contains(section.key) {
          ForEach(section.rows) { row in
            card(row, groupedByProject: list?.groupBy == "project")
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
      if let list, let title = list.emptyTitle, (list.external ?? []).isEmpty {
        ContentUnavailableView(title, systemImage: "bubble.left.and.bubble.right")
      }
    }
    .navigationTitle(list?.scope?.name ?? "All sessions")
    .navigationBarTitleDisplayMode(.large)
    .searchable(
      text: $query, isPresented: $searching, placement: .navigationBarDrawer(displayMode: .automatic),
      prompt: "Search sessions"
    )
    .task(id: query) {
      guard let current = model.sessions?.query, current != query else { return }
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
      model.setSessionList(SessionListUpdate(query: query))
    }
    .onAppear { query = model.sessions?.query ?? "" }
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button {
          searching = true
        } label: {
          Label("Search sessions", systemImage: "magnifyingglass")
        }
        if let list { ViewOptionsMenu(list: list) }
      }
      ToolbarSpacer(.fixed, placement: .topBarTrailing)
      ToolbarItem(placement: .topBarTrailing) {
        Button {
          model.sheet = WebDestination(title: "New session", path: "/code?launch=new")
        } label: {
          Label("New session", systemImage: "plus")
        }
        .buttonStyle(.glassProminent)
        .tint(Theme.accent)
        .disabled(!(list?.canStart ?? false))
        .accessibilityHint(list?.startHint ?? "")
      }
    }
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

  private func chips(_ list: SessionList) -> some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(list.filters) { filter in
          FilterChip(label: filter.label, count: filter.count, selected: filter.value == list.filter) {
            AppConfig.services.haptic("select")
            model.setSessionList(SessionListUpdate(filter: filter.value))
          }
        }
      }
      .padding(.horizontal, 16)
    }
    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 6, trailing: 0))
    .listRowBackground(Color.clear)
    .listRowSeparator(.hidden)
  }

  private func card(_ row: SessionRow, groupedByProject: Bool) -> some View {
    Button {
      model.push(ScreenRef(key: "session:\(row.id)", path: row.path, title: row.title))
    } label: {
      SessionRowView(row: row, groupedByProject: groupedByProject)
    }
    .buttonStyle(CardButtonStyle())
    .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 12, style: .continuous))
    .swipeActions(edge: .trailing, allowsFullSwipe: true) { trailing(row) }
    .swipeActions(edge: .leading, allowsFullSwipe: true) {
      if row.canClear {
        Button("Clear") { model.sessionAction(row.id, .clear) }.tint(.indigo)
      }
    }
    .contextMenu { menu(row) }
    .cardListRow()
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
}

/// Scope, grouping, sort and the two toggles, as a pull-down menu from the toolbar.
private struct ViewOptionsMenu: View {
  let list: SessionList
  @Environment(AppModel.self) private var model

  private var current: SessionList { model.sessions ?? list }

  var body: some View {
    Menu {
      Section {
        Picker("Scope", selection: binding(current.scope?.id ?? "") { SessionListUpdate(scopeId: .some($0.isEmpty ? nil : $0)) }) {
          Text("All sessions").tag("")
          ForEach(current.scopes) { Text($0.name).tag($0.id) }
        }
        .pickerStyle(.menu)
      }
      if current.groupings.count > 1 {
        Picker("Group by", selection: binding(current.groupBy) { SessionListUpdate(groupBy: $0) }) {
          ForEach(current.groupings) { Text($0.label).tag($0.value) }
        }
        .pickerStyle(.menu)
      }
      if current.sorts.count > 1 {
        Picker("Sort by", selection: binding(current.sort) { SessionListUpdate(sort: $0) }) {
          ForEach(current.sorts) { Text($0.label).tag($0.value) }
        }
        .pickerStyle(.menu)
      }
      Section {
        if current.sorts.count > 1 {
          Toggle("Needs input first", isOn: binding(current.needsInputFirst) { SessionListUpdate(needsInputFirst: $0) })
        }
        Toggle("Show subagents", isOn: binding(current.showSubagents) { SessionListUpdate(showSubagents: $0) })
      }
    } label: {
      Label("View options", systemImage: "slider.horizontal.3")
    }
  }

  private func binding<V>(_ value: V, update: @escaping (V) -> SessionListUpdate) -> Binding<V> {
    Binding(get: { value }, set: { model.setSessionList(update($0)) })
  }
}
