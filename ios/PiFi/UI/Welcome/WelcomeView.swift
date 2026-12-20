import SwiftUI

struct WelcomeView: View {
  var pairLink: String?
  @Environment(AppModel.self) private var model
  @State private var scanning = false
  @State private var problem: String?

  var body: some View {
    VStack(spacing: 0) {
      Spacer()
      Image("Logo")
        .resizable()
        .frame(width: 96, height: 96)
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityHidden(true)
      Text("PiFi")
        .font(.largeTitle.weight(.bold))
        .padding(.top, 16)
      Text(model.origin.host() ?? "")
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .padding(.top, 2)
      Spacer()
      VStack(spacing: 12) {
        if let problem {
          Text(problem)
            .font(.subheadline)
            .foregroundStyle(Theme.danger)
            .multilineTextAlignment(.center)
        }
        Button {
          scanning = true
        } label: {
          Label("Scan pairing code", systemImage: "qrcode.viewfinder")
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
        }
        .buttonStyle(.glassProminent)
        Button {
          paste()
        } label: {
          Label("Paste pairing link", systemImage: "doc.on.clipboard")
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
        }
        .buttonStyle(.glass)
        Button("Sign in another way") {
          model.sheet = WebDestination(title: "Sign in", path: "/sign-in")
        }
        .padding(.top, 4)
      }
      .controlSize(.large)
      .padding(.horizontal, 24)
      .padding(.bottom, 24)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color(.systemBackground))
    .sheet(isPresented: $scanning) {
      PairingScanner { handle($0) }
    }
    .task {
      if let pairLink { handle(pairLink) }
    }
  }

  private func paste() {
    guard let text = UIPasteboard.general.string else {
      problem = "Copy a pairing link first."
      return
    }
    handle(text)
  }

  /// Opens the sign-in page for a link on this origin; anything else is for another PiFi.
  private func handle(_ text: String) {
    if let path = Self.pairingPath(text, origin: model.origin) {
      problem = nil
      model.sheet = WebDestination(title: "Sign in", path: path)
    } else {
      problem = "That code is for another PiFi."
    }
  }

  /// The path, query and fragment of `text` when it is a link to this PiFi: the origin's own host,
  /// or a parent or subdomain of it on the same port. A coordinator's links name its public URL,
  /// and its other web apps (dev, a preview) sit on subdomains that share its sign-in
  /// (PIFI_SHARED_DOMAIN). The page always loads on this build's origin, so a link for another
  /// PiFi that slips through only fails to sign in.
  static func pairingPath(_ text: String, origin: URL) -> String? {
    guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
      let host = parts.host?.lowercased(), let own = origin.host?.lowercased(),
      host == own || own.hasSuffix("." + host) || host.hasSuffix("." + own),
      host.contains(".") || host == own,
      parts.port == origin.port
    else { return nil }
    var path = parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
    if let query = parts.percentEncodedQuery { path += "?" + query }
    if let fragment = parts.percentEncodedFragment { path += "#" + fragment }
    return path
  }
}
