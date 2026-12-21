import Foundation
import UIKit
import WebKit

enum Connection: Equatable {
  case connecting, connected, failed
}

/// What the bridge pushes (the contract's `me`, `nav`, `sessions`, `attention`) plus its own state.
enum BridgeEvent {
  case connection(Connection)
  case me(Me?)
  case nav(Nav)
  case sessions(SessionList)
  case attention(AttentionList)
}

/// A failed bridge call: `code` is one of `unknown_call`, `bad_request`, `offline`,
/// `unauthorized`, the server's error code, or `failed`.
struct BridgeError: Error, LocalizedError {
  let code: String
  let message: String
  var errorDescription: String? { message }
}

struct SessionListUpdate {
  var filter: String?
  var query: String?
  var groupBy: String?
  var sort: String?
  var needsInputFirst: Bool?
  var showSubagents: Bool?
  /// `.some(nil)` selects all scopes.
  var scopeId: String??
}

enum SessionAction: String {
  case stop, archive, unarchive, clear, rename
}

enum AttentionAction: String {
  case dismiss, clear
}

/// The typed side of the contract (docs/native-bridge.md). `Bridge` talks to the bridge page;
/// `FixtureBridge` answers from bundled JSON.
protocol BridgeAPI: AnyObject {
  var onEvent: ((BridgeEvent) -> Void)? { get set }
  /// The hidden bridge page's web view, for `BridgeHost`.
  var hostView: UIView? { get }
  /// The origin the bridge page ended up on (after redirects, such as http to https), once up.
  var resolvedOrigin: URL? { get }
  func start()
  func me() async throws -> Me?
  func nav() async throws -> Nav
  func route(_ path: String) async throws -> Route
  func sessions() async throws -> SessionList
  func setSessionList(_ update: SessionListUpdate) async throws
  func sessionAction(id: String, action: SessionAction, title: String?) async throws
  func attention() async throws -> AttentionList
  func setAttentionShow(_ show: String) async throws
  func attentionAction(key: String, action: AttentionAction) async throws
}

final class Bridge: BridgeAPI {
  private let web: WebBridge

  var onEvent: ((BridgeEvent) -> Void)? {
    get { web.onEvent }
    set { web.onEvent = newValue }
  }
  var hostView: UIView? { web.webView }

  var resolvedOrigin: URL? { web.webView.url.flatMap { ServerAddress.origin(of: $0.absoluteString) } }

  init(origin: URL, services: NativeServices, timeout: Duration = .seconds(20)) {
    web = WebBridge(origin: origin, services: services, timeout: timeout)
  }

  func start() { web.load() }

  func me() async throws -> Me? {
    try await web.call("me", [:]).decode(Me?.self)
  }

  func nav() async throws -> Nav {
    try await web.call("nav", ["includeExternal": .bool(true)]).decode()
  }

  func route(_ path: String) async throws -> Route {
    try await web.call("route", ["path": .string(path)]).decode()
  }

  func sessions() async throws -> SessionList {
    try await web.call("sessions", ["includeExternal": .bool(true)]).decode()
  }

  func setSessionList(_ update: SessionListUpdate) async throws {
    var args: [String: JSON] = [:]
    if let v = update.filter { args["filter"] = .string(v) }
    if let v = update.query { args["query"] = .string(v) }
    if let v = update.groupBy { args["groupBy"] = .string(v) }
    if let v = update.sort { args["sort"] = .string(v) }
    if let v = update.needsInputFirst { args["needsInputFirst"] = .bool(v) }
    if let v = update.showSubagents { args["showSubagents"] = .bool(v) }
    if let scope = update.scopeId { args["scopeId"] = scope.map(JSON.string) ?? .null }
    _ = try await web.call("setSessionList", args)
  }

  func sessionAction(id: String, action: SessionAction, title: String?) async throws {
    var args: [String: JSON] = ["id": .string(id), "action": .string(action.rawValue)]
    if let title { args["title"] = .string(title) }
    _ = try await web.call("sessionAction", args)
  }

  func attention() async throws -> AttentionList {
    try await web.call("attention", ["includeExternal": .bool(true)]).decode()
  }

  func setAttentionShow(_ show: String) async throws {
    _ = try await web.call("setAttentionShow", ["show": .string(show)])
  }

  func attentionAction(key: String, action: AttentionAction) async throws {
    _ = try await web.call("attentionAction", ["key": .string(key), "action": .string(action.rawValue)])
  }
}
