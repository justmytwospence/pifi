import Foundation

// The contract's shapes (docs/native-bridge.md). Keep in step with
// packages/web/src/native/bridge.ts. Unknown fields are ignored.

struct Me: Codable, Equatable {
  var deviceId: String
  var deviceName: String
  var admin: Bool
  var origin: String
}

struct Badge: Codable, Equatable {
  var count: Int
  var tone: String
}

// Destination IDs are open: projects and its worktrees use WebScreenView.
struct Dest: Codable, Equatable, Identifiable {
  var id: String
  var path: String
  var label: String
  var description: String
  var badge: Badge?
}

struct Nav: Codable, Equatable {
  var bar: [Dest]
  var more: [Dest]
  /// How much of the Attention badge is other runtimes' sessions (nil from an older web app).
  var externalCount: Int?

  /// The nav to keep on disk: the badge without other runtimes' sessions, which age out.
  var managedOnly: Nav {
    let n = externalCount ?? 0
    guard n > 0 else { return Nav(bar: bar, more: more, externalCount: nil) }
    func strip(_ d: Dest) -> Dest {
      guard d.id == "attention", let b = d.badge else { return d }
      var copy = d
      copy.badge = b.count > n ? Badge(count: b.count - n, tone: b.tone) : nil
      return copy
    }
    return Nav(bar: bar.map(strip), more: more.map(strip), externalCount: nil)
  }
}

/// A session another runtime owns (a session feed): read-only, opened at PiFi's own page for it.
struct ExternalRow: Codable, Equatable, Identifiable {
  var key: String
  var title: String
  var meta: String
  var status: Status
  var path: String
  var id: String { key }
}

struct RouteFrame: Codable, Equatable {
  var key: String
  var path: String
}

struct Route: Codable, Equatable {
  var tab: String
  var chain: [RouteFrame]
}

struct Status: Codable, Equatable {
  var label: String
  var tone: String
  var glyph: String?
  var spin: Bool
}

struct Pill: Codable, Equatable, Hashable {
  var text: String
  var tone: String?
}

struct SessionRow: Codable, Equatable, Identifiable {
  var id: String
  var path: String
  var title: String
  var meta: String
  var projectName: String?
  var status: Status
  var preview: String?
  var previewTone: String
  var time: String
  var pills: [Pill]
  var depth: Int
  var archived: Bool
  var busy: Bool
  var readOnly: Bool
  var canClear: Bool
}

struct SessionSection: Codable, Equatable, Identifiable {
  var key: String
  var label: String
  var tone: String?
  /// The group's status when the list is grouped by status (its heading's pill).
  var status: Status?
  var rows: [SessionRow]
  var id: String { key }
}

struct Choice: Codable, Equatable, Hashable, Identifiable {
  var value: String
  var label: String
  var id: String { value }
}

struct Scope: Codable, Equatable, Hashable, Identifiable {
  var id: String
  var name: String
}

struct FilterOption: Codable, Equatable, Identifiable {
  var value: String
  var label: String
  var count: Int?
  var id: String { value }
}

struct SessionList: Codable, Equatable {
  var ready: Bool
  var canStart: Bool
  var startHint: String?
  var scope: Scope?
  var scopes: [Scope]
  var filter: String
  var filters: [FilterOption]
  var query: String
  var groupBy: String
  var groupings: [Choice]
  var sort: String
  var sorts: [Choice]
  var needsInputFirst: Bool
  var showSubagents: Bool
  var sections: [SessionSection]
  var emptyTitle: String?
  /// Other runtimes' sessions under the same filters (nil from an older web app).
  var external: [ExternalRow]?

  /// The list to keep on disk: PiFi's own sessions only.
  var managedOnly: SessionList {
    var copy = self
    copy.external = nil
    return copy
  }
}

struct AttentionRow: Codable, Equatable, Identifiable {
  var key: String
  var kind: String
  var title: String
  var meta: String
  var time: String
  var status: Status
  var sessionPath: String?
  var detailPath: String
  var canDismiss: Bool
  var canClear: Bool
  var id: String { key }
}

struct AttentionGroup: Codable, Equatable, Identifiable {
  var key: String
  var label: String
  var tone: String?
  var rows: [AttentionRow]
  var id: String { key }
}

struct AttentionList: Codable, Equatable {
  var show: String
  var openCount: Int
  var dismissedCount: Int
  var groups: [AttentionGroup]
  /// Other runtimes' sessions waiting on you or failed (nil from an older web app).
  var external: [ExternalRow]?
  /// How much of `openCount` they are.
  var externalCount: Int?

  /// The list to keep on disk: PiFi's own items and count only.
  var managedOnly: AttentionList {
    AttentionList(
      show: show, openCount: max(0, openCount - (externalCount ?? 0)), dismissedCount: dismissedCount,
      groups: groups, external: nil, externalCount: nil)
  }
}

// MARK: Screen chrome

struct ChromeItem: Codable, Equatable {
  var id: String
  var label: String
  var danger: Bool
  var disabled: Bool
  var checked: Bool?
  var hint: String?
}

/// A menu entry: an item, a separator or a heading.
enum ChromeMenuItem: Codable, Equatable {
  case item(ChromeItem)
  case separator
  case heading(String)

  private enum Keys: String, CodingKey { case separator, heading }

  init(from decoder: Decoder) throws {
    let keys = try decoder.container(keyedBy: Keys.self)
    if keys.contains(.separator) {
      self = .separator
    } else if let heading = try keys.decodeIfPresent(String.self, forKey: .heading) {
      self = .heading(heading)
    } else {
      self = .item(try ChromeItem(from: decoder))
    }
  }

  func encode(to encoder: Encoder) throws {
    switch self {
    case .item(let item): try item.encode(to: encoder)
    case .separator:
      var keys = encoder.container(keyedBy: Keys.self)
      try keys.encode(true, forKey: .separator)
    case .heading(let text):
      var keys = encoder.container(keyedBy: Keys.self)
      try keys.encode(text, forKey: .heading)
    }
  }
}

/// `badge` is a boolean or a count on the wire.
enum ChromeBadge: Codable, Equatable {
  case none
  case dot
  case count(Int)

  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let flag = try? c.decode(Bool.self) {
      self = flag ? .dot : .none
    } else if let n = try? c.decode(Int.self) {
      self = n > 0 ? .count(n) : .none
    } else {
      self = .none
    }
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .none: try c.encode(false)
    case .dot: try c.encode(true)
    case .count(let n): try c.encode(n)
    }
  }
}

struct ChromeAction: Codable, Equatable, Identifiable {
  var id: String
  var label: String
  var symbol: String?
  var badge: ChromeBadge
  var disabled: Bool
  var menu: [ChromeMenuItem]?
}

struct ChromePrimary: Codable, Equatable {
  var label: String
  var symbol: String?
  var disabled: Bool
  var menu: [ChromeMenuItem]?
}

struct ChromeBack: Codable, Equatable {
  var label: String
}

struct Chrome: Codable, Equatable {
  var title: String
  var subtitle: String?
  var back: ChromeBack?
  var actions: [ChromeAction]
  var primary: ChromePrimary?
  var tabBar: String
}
