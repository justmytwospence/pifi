import SwiftUI

extension View {
  /// While a web screen's overlay is open, dims the bars above the web view in the page's own
  /// overlay colour, so the page's dimming and the app's read as one; a tap closes the overlay.
  func modalScrim(inSheet: Bool) -> some View {
    modifier(ModalScrim(inSheet: inSheet))
  }
}

private struct ModalScrim: ViewModifier {
  let inSheet: Bool
  @Environment(AppModel.self) private var model

  func body(content: Content) -> some View {
    content.overlay(alignment: .top) {
      if let modal = model.modal, modal.inSheet == inSheet {
        GeometryReader { geometry in
          // The web view's top, measured from this overlay's own top.
          let height = max(0, modal.top - geometry.frame(in: .global).minY)
          Theme.overlay
            .frame(height: height)
            .contentShape(Rectangle())
            .onTapGesture { modal.controller?.dismissModal() }
            .accessibilityLabel("Close")
            .accessibilityAddTraits(.isButton)
        }
        .ignoresSafeArea()
        .transition(.opacity)
      }
    }
    .animation(.easeOut(duration: 0.2), value: model.modalOpen)
  }
}
