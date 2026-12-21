import Foundation
import OSLog
import Observation
import SwiftUI

private let log = Logger(subsystem: "com.spencerboucher.pifi", category: "model")

/// One screen on a tab's navigation stack. The key is stable across `route` answers.
struct ScreenRef: Hashable {
  var key: String
  var path: String
  var title: String?
}

/// An open overlay in a web screen: where the web view begins (the app dims everything above it
/// to match the page's own dimming), whether it is in a sheet, and who closes it.
struct WebModal {
  var top: CGFloat
  var inSheet: Bool
  weak var controller: ScreenController?
}

/// A page shown in a sheet (sign-in, New session).
struct WebDestination: Identifiable, Hashable {
  let id = UUID()
  var title: String
  var path: String
}

@Observable
final class AppModel {
  /// `needsServer`: no PiFi server is chosen yet (a new install, or after leaving one).
  enum Phase { case launching, needsServer, signedOut, signedIn }

  var phase: Phase = .launching
  var connection: Connection = .connecting
  var me: Me?
  var nav: Nav?
  var sessions: SessionList?
  var attention: AttentionList?
  var tab = "code"
  var paths: [String: [ScreenRef]] = [:]
  var sheet: WebDestination?
  /// A web screen's overlay (a sheet, a menu, a dialog) is open.
  var modal: WebModal?
  var modalOpen: Bool { modal != nil }
  var notice: String?

  /// The chosen server's origin and the bridge page on it.
  private(set) var origin: URL?
  private(set) var bridge: (any BridgeAPI)?
  /// The bridge to a server that is being tried, until it answers.
  private(set) var trying: (any BridgeAPI)?
  let isFixture: Bool
  private let makeBridge: (URL, Duration) -> any BridgeAPI
  private let defaults: UserDefaults?

  init(origin: URL?, isFixture: Bool, makeBridge: @escaping (URL, Duration) -> any BridgeAPI) {
    self.origin = origin
    self.isFixture = isFixture
    self.makeBridge = makeBridge
    defaults = isFixture ? nil : .standard
  }

  /// The server's origin for building URLs; screens that use it exist only once one is chosen.
  var server: URL { origin ?? URL(string: "about:blank")! }
  var serverLabel: String { ServerAddress.label(origin) }
  var hostViews: [UIView] { [bridge?.hostView, trying?.hostView, pool?.spare].compactMap { $0 } }
  /// The warm web view for the next pushed screen, once signed in.
  private(set) var pool: WebViewPool?

  // MARK: Lifecycle

  func start() {
    guard let origin else {
      phase = .needsServer
      return
    }
    let bridge = makeBridge(origin, .seconds(20))
    attach(bridge)
    loadCache()
    bridge.start()
  }

  private func attach(_ bridge: any BridgeAPI) {
    self.bridge = bridge
    bridge.onEvent = { [weak self] event in self?.receive(event) }
  }

  func retry() {
    guard let bridge else { return }
    if connection == .connected {
      Task { await connected() }
    } else {
      bridge.start()
    }
  }

  // MARK: Choosing a server

  /// Connects to the server at a typed address and opens its sign-in page. Returns what went
  /// wrong, or nil.
  func connect(_ text: String) async -> String? {
    let candidates = ServerAddress.candidates(text)
    guard let first = candidates.first else {
      return "Enter the address you open PiFi at, like pifi.example.com."
    }
    for candidate in candidates where await use(candidate) {
      if phase == .signedOut { sheet = WebDestination(title: "Sign in", path: "/sign-in") }
      return nil
    }
    return Self.notFound(first)
  }

  /// Opens a pairing link's sign-in page. A link for this server (or its public address) opens
  /// here; any other names its own server, which becomes the app's. Returns what went wrong, or nil.
  func pair(_ text: String) async -> String? {
    let link = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parts = URLComponents(string: link), let named = ServerAddress.origin(of: link) else {
      return "That isn't a pairing link."
    }
    if let origin, let path = ServerAddress.pairingPath(link, origin: origin) {
      sheet = WebDestination(title: "Sign in", path: path)
      return nil
    }
    guard await use(named) else { return Self.notFound(named) }
    if phase == .signedOut { sheet = WebDestination(title: "Sign in", path: ServerAddress.path(of: parts)) }
    return nil
  }

  private static func notFound(_ origin: URL) -> String {
    "Couldn't find PiFi at \(ServerAddress.label(origin)). Check the address, and that the server is up to date."
  }

  /// Tries the server at `candidate`: once its bridge page answers, it becomes the app's server.
  private func use(_ candidate: URL) async -> Bool {
    let bridge = makeBridge(candidate, .seconds(10))
    trying = bridge
    defer { trying = nil }
    let up = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
      var answered = false
      bridge.onEvent = { event in
        guard !answered, case .connection(let state) = event, state != .connecting else { return }
        answered = true
        done.resume(returning: state == .connected)
      }
      bridge.start()
    }
    guard up else {
      bridge.onEvent = nil
      return false
    }
    let resolved = bridge.resolvedOrigin ?? candidate
    forget()
    origin = resolved
    if !isFixture { AppConfig.origin = resolved }
    attach(bridge)
    connection = .connected
    phase = .launching
    await connected()
    return true
  }

  /// Leaves the server, back to choosing one. Its sign-in stays in the web data, so connecting
  /// to it again needs no new sign-in.
  func leaveServer() {
    forget()
    origin = nil
    if !isFixture { AppConfig.origin = nil }
    phase = .needsServer
  }

  private func forget() {
    pool?.drop()
    pool = nil
    bridge?.onEvent = nil
    bridge = nil
    me = nil
    nav = nil
    sessions = nil
    attention = nil
    paths = [:]
    tab = "code"
    sheet = nil
    modal = nil
    connection = .connecting
    for key in ["me", "nav", "sessions", "attention"] { cache(Optional<Me>.none, as: key) }
  }

  /// Asks for everything once the bridge page is up.
  func connected() async {
    guard let bridge else { return }
    do {
      guard let me = try await bridge.me() else {
        self.me = nil
        for key in ["me", "nav", "sessions", "attention"] { cache(Optional<Me>.none, as: key) }
        phase = .signedOut
        return
      }
      self.me = me
      cache(me, as: "me")
      nav = try await bridge.nav()
      sessions = try await bridge.sessions()
      attention = try await bridge.attention()
      // Other runtimes' sessions are never kept on disk: they age out within seconds.
      cache(nav?.managedOnly, as: "nav")
      cache(sessions?.managedOnly, as: "sessions")
      cache(attention?.managedOnly, as: "attention")
      phase = .signedIn
      if pool == nil, !isFixture, let origin { pool = WebViewPool(origin: origin) }
    } catch {
      log.error("connect failed: \(error.localizedDescription, privacy: .public)")
      if phase == .launching { connection = .failed }
      notice = error.localizedDescription
    }
  }

  func receive(_ event: BridgeEvent) {
    switch event {
    case .connection(let state):
      connection = state
      if state == .connected {
        Task { await connected() }
      } else {
        // Without the bridge, other runtimes' rows would only go stale: they leave until it is back.
        sessions?.external = nil
        attention = attention?.managedOnly
        nav = nav?.managedOnly
      }
    case .me(let me):
      self.me = me
      cache(me, as: "me")
      if me == nil { phase = .signedOut }
    case .nav(let nav):
      self.nav = nav
      cache(nav.managedOnly, as: "nav")
    case .sessions(let list):
      sessions = list
      cache(list.managedOnly, as: "sessions")
    case .attention(let list):
      attention = list
      cache(list.managedOnly, as: "attention")
    }
  }

  // MARK: Navigation

  func pathBinding(_ tab: String) -> Binding<[ScreenRef]> {
    Binding(get: { self.paths[tab] ?? [] }, set: { self.paths[tab] = $0 })
  }

  /// Shows the screen for `path` on the tab and stack it belongs to.
  func open(_ path: String, from sheet: Bool = false) {
    if phase == .signedOut {
      self.sheet = nil
      retry()
      return
    }
    if sheet { self.sheet = nil }
    guard let bridge else { return }
    Task {
      do {
        let route = try await bridge.route(path)
        tab = route.tab
        paths[route.tab] = route.chain.dropFirst().map { ScreenRef(key: $0.key, path: $0.path, title: nil) }
      } catch {
        notice = error.localizedDescription
      }
    }
  }

  /// Pushes a screen on the current tab's stack.
  func push(_ ref: ScreenRef) {
    paths[tab, default: []].append(ref)
  }

  /// A web screen went to its parent: leave it.
  func pop(fromSheet: Bool = false) {
    if fromSheet {
      sheet = nil
    } else if !(paths[tab] ?? []).isEmpty {
      paths[tab]?.removeLast()
    }
  }

  // MARK: Calls

  func setSessionList(_ update: SessionListUpdate) {
    perform { try await $0.setSessionList(update) }
  }

  func sessionAction(_ id: String, _ action: SessionAction, title: String? = nil) {
    perform { try await $0.sessionAction(id: id, action: action, title: title) }
  }

  func setAttentionShow(_ show: String) {
    perform { try await $0.setAttentionShow(show) }
  }

  func attentionAction(_ key: String, _ action: AttentionAction) {
    perform { try await $0.attentionAction(key: key, action: action) }
  }

  private func perform(_ body: @escaping (any BridgeAPI) async throws -> Void) {
    guard let bridge else { return }
    Task {
      do { try await body(bridge) } catch { notice = error.localizedDescription }
    }
  }

  // MARK: Cache (the last answers show until the bridge is up)

  private func cache<T: Encodable>(_ value: T?, as key: String) {
    guard let defaults else { return }
    if let value, let data = try? JSONEncoder().encode(value) {
      defaults.set(data, forKey: "cache.\(key)")
    } else {
      defaults.removeObject(forKey: "cache.\(key)")
    }
  }

  private func cached<T: Decodable>(_ type: T.Type, _ key: String) -> T? {
    guard let data = defaults?.data(forKey: "cache.\(key)") else { return nil }
    return try? JSONDecoder().decode(T.self, from: data)
  }

  private func loadCache() {
    guard defaults != nil, let me = cached(Me.self, "me"), let nav = cached(Nav.self, "nav") else { return }
    self.me = me
    self.nav = nav
    sessions = cached(SessionList.self, "sessions")
    attention = cached(AttentionList.self, "attention")
    phase = .signedIn
  }
}
