import SwiftUI

/// A web screen under native bars built from what the page's `Screen` declares.
struct WebScreenView: View {
  let path: String
  var placeholderTitle: String?
  var inSheet = false
  @Environment(AppModel.self) private var model
  @State private var controller = ScreenController()

  var body: some View {
    let chrome = controller.chrome
    // Without the tab bar the page runs to the screen's edge and keeps its own content above the
    // home indicator; with it, the page ends at the tab bar so nothing hides under it.
    let tabBarHidden = chrome?.tabBar == "hidden" || model.modalOpen
    Group {
      if model.isFixture {
        ContentUnavailableView(
          placeholderTitle ?? "Web screen", systemImage: "globe",
          description: Text(path))
      } else {
        WebScreen(path: path, controller: controller)
          .ignoresSafeArea(.container, edges: tabBarHidden || inSheet ? .bottom : [])
          .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { controller.top = $0 }
          .overlay {
            if controller.failed {
              ContentUnavailableView {
                Label("Couldn't reach PiFi.", systemImage: "wifi.slash")
              } actions: {
                Button("Try Again") { controller.reload() }
              }
              .background(Theme.bg)
            }
          }
      }
    }
    .background(Theme.bg.ignoresSafeArea())
    .onAppear { controller.inSheet = inSheet }
    .navigationTitle(chrome?.title ?? placeholderTitle ?? "")
    .navigationSubtitle(chrome?.subtitle ?? "")
    .navigationBarTitleDisplayMode(.inline)
    // An open overlay is a sheet: the tab bar steps aside, as under a native sheet.
    .toolbarVisibility(tabBarHidden ? .hidden : .automatic, for: .tabBar)
    .navigationBarBackButtonHidden(model.modalOpen || chrome?.back != nil)
    .toolbar {
      if chrome?.back != nil {
        ToolbarItem(placement: .topBarLeading) {
          Button {
            controller.back()
          } label: {
            Label("Back", systemImage: "chevron.left")
          }
          .disabled(model.modalOpen)
        }
      }
      if let chrome {
        ToolbarItemGroup(placement: .topBarTrailing) {
          ForEach(chrome.actions) { action in
            ActionButton(action: action, controller: controller)
              .disabled(action.disabled || model.modalOpen)
          }
        }
        if let primary = chrome.primary {
          ToolbarItem(placement: .primaryAction) {
            PrimaryButton(primary: primary, controller: controller)
              .disabled(primary.disabled || model.modalOpen)
          }
        }
      }
    }
  }
}

private func isSymbol(_ name: String?) -> Bool {
  guard let name else { return false }
  return UIImage(systemName: name) != nil
}

private struct ActionButton: View {
  let action: ChromeAction
  let controller: ScreenController

  var body: some View {
    if let menu = action.menu {
      Menu {
        MenuItems(items: menu) { controller.menuItem(action.id, $0) }
      } label: {
        label
      }
    } else {
      Button {
        controller.action(action.id)
      } label: {
        label
      }
    }
  }

  @ViewBuilder private var label: some View {
    if isSymbol(action.symbol), let symbol = action.symbol {
      Label(action.label, systemImage: symbol)
    } else {
      Text(action.label)
    }
  }
}

private struct PrimaryButton: View {
  let primary: ChromePrimary
  let controller: ScreenController

  var body: some View {
    if let menu = primary.menu {
      Menu {
        MenuItems(items: menu) { controller.primaryItem($0) }
      } label: {
        label
      }
      .buttonStyle(.glassProminent)
    } else {
      Button {
        controller.primary()
      } label: {
        label
      }
      .buttonStyle(.glassProminent)
    }
  }

  @ViewBuilder private var label: some View {
    if isSymbol(primary.symbol), let symbol = primary.symbol {
      Label(primary.label, systemImage: symbol)
    } else {
      Text(primary.label)
    }
  }
}

/// A menu's entries: items (destructive, checkmarked, with a hint), separators and headings.
private struct MenuItems: View {
  let items: [ChromeMenuItem]
  let select: (String) -> Void

  var body: some View {
    ForEach(Array(items.enumerated()), id: \.offset) { _, entry in
      switch entry {
      case .item(let item):
        if let checked = item.checked {
          Toggle(isOn: Binding(get: { checked }, set: { _ in select(item.id) })) {
            Text(item.label)
          }
          .disabled(item.disabled)
        } else {
          Button(role: item.danger ? .destructive : nil) {
            select(item.id)
          } label: {
            Text(item.label)
            if let hint = item.hint { Text(hint) }
          }
          .disabled(item.disabled)
        }
      case .separator:
        Divider()
      case .heading(let text):
        Text(text)
      }
    }
  }
}

/// A web page in a sheet with a close button (sign-in, New session).
struct WebSheet: View {
  let destination: WebDestination
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      WebScreenView(path: destination.path, placeholderTitle: destination.title, inSheet: true)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button {
              dismiss()
            } label: {
              Label("Close", systemImage: "xmark")
            }
          }
        }
    }
    .modalScrim(inSheet: true)
    .presentationDetents([.large])
  }
}
