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

/// A page shown in a sheet (sign-in, New session).
struct WebDestination: Identifiable, Hashable {
  let id = UUID()
  var title: String
  var path: String
}

@Observable
final class AppModel {
  enum Phase { case launching, signedOut, signedIn }

  var phase: Phase = .launching
  var connection: Connection = .connecting
  var me: Me?
  var nav: Nav?
  var sessions: SessionList?
  var attention: AttentionList?
  var tab = "code"
  var paths: [String: [ScreenRef]] = [:]
  var sheet: WebDestination?
  var modalOpen = false
  var notice: String?

  let bridge: any BridgeAPI
  let origin: URL
  let isFixture: Bool
  private let defaults: UserDefaults?

  init(bridge: any BridgeAPI, origin: URL, isFixture: Bool) {
    self.bridge = bridge
    self.origin = origin
    self.isFixture = isFixture
    defaults = isFixture ? nil : .standard
  }

  // MARK: Lifecycle

  func start() {
    bridge.onEvent = { [weak self] event in self?.receive(event) }
    loadCache()
    bridge.start()
  }

  func retry() {
    if connection == .connected {
      Task { await connected() }
    } else {
      bridge.start()
    }
  }

  /// Asks for everything once the bridge page is up.
  func connected() async {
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
      cache(nav, as: "nav")
      cache(sessions, as: "sessions")
      cache(attention, as: "attention")
      phase = .signedIn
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
      if state == .connected { Task { await connected() } }
    case .me(let me):
      self.me = me
      cache(me, as: "me")
      if me == nil { phase = .signedOut }
    case .nav(let nav):
      self.nav = nav
      cache(nav, as: "nav")
    case .sessions(let list):
      sessions = list
      cache(list, as: "sessions")
    case .attention(let list):
      attention = list
      cache(list, as: "attention")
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
    let bridge = bridge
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
