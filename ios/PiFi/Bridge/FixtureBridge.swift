import Foundation
import UIKit

/// Answers the bridge's calls from bundled JSON in the contract's shapes, so the UI renders
/// and is tested without a coordinator (`-uiFixture`). Actions resolve without effect;
/// `setSessionList` changes the filter, query and scope in memory.
final class FixtureBridge: BridgeAPI {
  var onEvent: ((BridgeEvent) -> Void)?
  var hostView: UIView? { nil }

  private let signedOut: Bool
  private var base: SessionList
  private var current: SessionList
  private var attentionList: AttentionList
  private let navValue: Nav
  private let meValue: Me

  init(signedOut: Bool) {
    self.signedOut = signedOut
    base = Self.load("sessions")
    current = base
    attentionList = Self.load("attention")
    navValue = Self.load("nav")
    meValue = Self.load("me")
  }

  private static func load<T: Decodable>(_ name: String) -> T {
    guard let url = Bundle.main.url(forResource: name, withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let value = try? JSONDecoder().decode(T.self, from: data)
    else { fatalError("Missing or bad fixture \(name).json") }
    return value
  }

  var resolvedOrigin: URL? { nil }

  func start() {
    onEvent?(.connection(.connected))
  }

  func me() async throws -> Me? { signedOut ? nil : meValue }

  func nav() async throws -> Nav { navValue }

  func route(_ path: String) async throws -> Route {
    let url = URL(string: path, relativeTo: URL(string: "http://fixture"))
    let pathname = url?.path ?? path
    let all = navValue.bar + navValue.more
    let first = "/" + (pathname.split(separator: "/").first.map(String.init) ?? "code")
    guard let dest = all.first(where: { $0.path == first }) else {
      return Route(tab: "code", chain: [RouteFrame(key: "code", path: "/code")])
    }
    let inMore = navValue.more.contains(dest)
    var chain = inMore ? [RouteFrame(key: "more", path: "/more")] : []
    chain.append(RouteFrame(key: dest.id, path: dest.path))
    let parts = pathname.split(separator: "/")
    if parts.count > 1 {
      chain.append(RouteFrame(key: "\(dest.id):\(parts[1])", path: pathname))
    }
    return Route(tab: inMore ? "more" : dest.id, chain: chain)
  }

  func sessions() async throws -> SessionList { current }

  func setSessionList(_ update: SessionListUpdate) async throws {
    if let v = update.filter { current.filter = v }
    if let v = update.query { current.query = v }
    if let v = update.groupBy { current.groupBy = v }
    if let v = update.sort { current.sort = v }
    if let v = update.needsInputFirst { current.needsInputFirst = v }
    if let v = update.showSubagents { current.showSubagents = v }
    if let scope = update.scopeId { current.scope = base.scopes.first { $0.id == scope } }
    var sections = base.sections
    if current.filter != "all" { sections = sections.filter { $0.key == current.filter } }
    if let name = current.scope?.name {
      sections = sections.map { var s = $0; s.rows = s.rows.filter { $0.projectName == name }; return s }
    }
    let query = current.query.trimmingCharacters(in: .whitespaces)
    if !query.isEmpty {
      sections = sections.map {
        var s = $0
        s.rows = s.rows.filter { $0.title.localizedCaseInsensitiveContains(query) }
        return s
      }
    }
    sections = sections.filter { !$0.rows.isEmpty }
    if current.groupBy == "none" {
      sections = [SessionSection(key: "all", label: "", tone: nil, rows: sections.flatMap(\.rows))]
        .filter { !$0.rows.isEmpty }
    }
    current.sections = sections
    current.emptyTitle = sections.isEmpty ? "No sessions match" : nil
    onEvent?(.sessions(current))
  }

  func sessionAction(id: String, action: SessionAction, title: String?) async throws {}

  func attention() async throws -> AttentionList { attentionList }

  func setAttentionShow(_ show: String) async throws {
    attentionList.show = show
    onEvent?(.attention(attentionList))
  }

  func attentionAction(key: String, action: AttentionAction) async throws {}
}
