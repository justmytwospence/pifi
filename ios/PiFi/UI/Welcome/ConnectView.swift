import SwiftUI

/// No server yet: type the address PiFi is opened at, or scan a pairing code, which names the
/// server and signs in at once.
struct ConnectView: View {
  var pairLink: String?
  @Environment(AppModel.self) private var model
  @State private var address = ""
  @State private var connecting = false
  @State private var problem: String?
  @State private var pairing = PairingEntry()
  @FocusState private var focused: Bool

  private var busy: Bool { connecting || pairing.busy }

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        WelcomeHeader(subtitle: "Connect to your PiFi server")
          .padding(.top, 56)
          .padding(.bottom, 36)
        VStack(spacing: 12) {
          TextField("pifi.example.com", text: $address)
            .textContentType(.URL)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.go)
            .focused($focused)
            .onSubmit(connect)
            .accessibilityLabel("Server address")
            .padding(.horizontal, 18)
            .frame(minHeight: 52)
            .background(Theme.surface, in: Capsule())
            .overlay(Capsule().strokeBorder(Theme.border))
          Button(action: connect) {
            HStack(spacing: 8) {
              if connecting { ProgressView() }
              Text(connecting ? "Connecting" : "Connect")
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
          }
          .buttonStyle(.glassProminent)
          .disabled(address.trimmingCharacters(in: .whitespaces).isEmpty)
          if let problem = problem ?? pairing.problem {
            Text(problem)
              .font(.subheadline)
              .foregroundStyle(Theme.danger)
              .multilineTextAlignment(.center)
          }
          Text("The address you open PiFi at in a browser.")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
          HStack(spacing: 12) {
            Rectangle().fill(.separator).frame(height: 1)
            Text("or").font(.footnote).foregroundStyle(.secondary)
            Rectangle().fill(.separator).frame(height: 1)
          }
          .padding(.vertical, 8)
          .accessibilityHidden(true)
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
          Text("A pairing code from your server (`pifi pair`) connects and signs in at once.")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
        }
        .controlSize(.large)
        .disabled(busy)
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
      }
      .frame(maxWidth: 480)
      .frame(maxWidth: .infinity)
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollDismissesKeyboard(.interactively)
    .background(Theme.bg)
    .sheet(isPresented: $pairing.scanning) {
      PairingScanner { pairing.open($0, in: model) }
    }
    .task {
      if let pairLink { pairing.open(pairLink, in: model) }
    }
  }

  private func connect() {
    guard !busy else { return }
    focused = false
    connecting = true
    problem = nil
    pairing.problem = nil
    Task {
      problem = await model.connect(address)
      connecting = false
    }
  }
}
