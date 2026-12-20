import SwiftUI

/// The logo and name both welcome screens open with.
struct WelcomeHeader: View {
  let subtitle: String

  var body: some View {
    VStack(spacing: 0) {
      Image("Logo")
        .resizable()
        .frame(width: 96, height: 96)
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityHidden(true)
      Text("PiFi")
        .font(.largeTitle.weight(.bold))
        .padding(.top, 16)
      Text(subtitle)
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .padding(.top, 2)
    }
  }
}

/// Scanning and pasting a pairing link, shared by both welcome screens. A link signs in to the
/// chosen server, or names its own.
@Observable
final class PairingEntry {
  var scanning = false
  var busy = false
  var problem: String?

  func paste(into model: AppModel) {
    guard let text = UIPasteboard.general.string, !text.isEmpty else {
      problem = "Copy a pairing link first."
      return
    }
    open(text, in: model)
  }

  func open(_ link: String, in model: AppModel) {
    guard !busy else { return }
    busy = true
    problem = nil
    Task {
      problem = await model.pair(link)
      busy = false
    }
  }
}

/// Signed out of the chosen server: sign in, pair, or go to another server.
struct WelcomeView: View {
  var pairLink: String?
  @Environment(AppModel.self) private var model
  @State private var pairing = PairingEntry()

  var body: some View {
    VStack(spacing: 0) {
      Spacer()
      WelcomeHeader(subtitle: model.serverLabel)
      Spacer()
      VStack(spacing: 12) {
        if let problem = pairing.problem {
          Text(problem)
            .font(.subheadline)
            .foregroundStyle(Theme.danger)
            .multilineTextAlignment(.center)
        }
        Button {
          model.sheet = WebDestination(title: "Sign in", path: "/sign-in")
        } label: {
          Label("Sign in", systemImage: "person.crop.circle")
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
        }
        .buttonStyle(.glassProminent)
        Button {
          pairing.scanning = true
        } label: {
          Label("Scan pairing code", systemImage: "qrcode.viewfinder")
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
        }
        .buttonStyle(.glass)
        Button {
          pairing.paste(into: model)
        } label: {
          Label("Paste pairing link", systemImage: "doc.on.clipboard")
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
        }
        .buttonStyle(.glass)
        Button("Use a different server") { model.leaveServer() }
          .padding(.top, 4)
      }
      .controlSize(.large)
      .disabled(pairing.busy)
      .padding(.horizontal, 24)
      .padding(.bottom, 24)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color(.systemBackground))
    .sheet(isPresented: $pairing.scanning) {
      PairingScanner { pairing.open($0, in: model) }
    }
    .task {
      if let pairLink { pairing.open(pairLink, in: model) }
    }
  }
}
