import SwiftUI

struct RootView: View {
  var pairLink: String?
  @Environment(AppModel.self) private var model
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    @Bindable var model = model
    Group {
      switch model.phase {
      case .launching:
        LaunchView()
      case .needsServer:
        ConnectView(pairLink: pairLink)
      case .signedOut:
        WelcomeView(pairLink: pairLink)
      case .signedIn:
        MainTabs()
      }
    }
    .background { BridgeHost(views: model.hostViews).frame(width: 1, height: 1) }
    .sheet(item: $model.sheet, onDismiss: { if model.phase == .signedOut { model.retry() } }) { destination in
      WebSheet(destination: destination)
    }
    .alert("PiFi", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(model.notice ?? "")
    }
    .task { model.start() }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active, model.connection == .failed { model.retry() }
    }
  }
}

private struct MainTabs: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    @Bindable var model = model
    let bar = model.nav?.bar ?? []
    TabView(selection: $model.tab) {
      ForEach(bar) { dest in
        Tab(dest.label, systemImage: Symbols.symbol(dest.id), value: dest.id) {
          stack(dest.id) { root(dest) }
        }
        .badge(dest.badge?.count ?? 0)
      }
      Tab("More", systemImage: Symbols.symbol("more"), value: "more") {
        stack("more") { MoreView() }
      }
    }
    .tabBarMinimizeBehavior(.onScrollDown)
    .overlay(alignment: .bottom) {
      if model.modalOpen {
        // A web sheet only dims its own web view: this keeps the tab bar inert as well.
        Color.black.opacity(0.4)
          .frame(height: 140)
          .ignoresSafeArea()
          .contentShape(Rectangle())
          .onTapGesture {}
      }
    }
  }

  @ViewBuilder private func root(_ dest: Dest) -> some View {
    switch dest.id {
    case "code": SessionsView()
    case "attention": AttentionView()
    default: WebScreenView(path: dest.path)
    }
  }

  private func stack<Content: View>(_ id: String, @ViewBuilder content: () -> Content) -> some View {
    NavigationStack(path: model.pathBinding(id)) {
      content()
        .navigationDestination(for: ScreenRef.self) { ref in
          WebScreenView(path: ref.path, placeholderTitle: ref.title)
        }
    }
  }
}

private struct LaunchView: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    if model.connection == .failed {
      ContentUnavailableView {
        Label("Can't reach PiFi", systemImage: "wifi.slash")
      } description: {
        Text("Couldn't reach \(model.serverLabel).")
      } actions: {
        Button("Try Again") { model.retry() }
          .buttonStyle(.glassProminent)
        Button("Use a different server") { model.leaveServer() }
      }
    } else {
      ProgressView()
        .controlSize(.large)
    }
  }
}
