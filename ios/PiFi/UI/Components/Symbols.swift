import Foundation

/// SF Symbols for the destinations.
enum Symbols {
  static let symbols = [
    "code": "bubble.left.and.bubble.right", "board": "rectangle.split.3x1", "attention": "bell",
    "ask": "safari", "tasks": "checklist", "queue": "timer",
    "automations": "point.3.connected.trianglepath.dotted", "time": "hourglass",
    "settings": "gearshape", "more": "ellipsis",
  ]

  static func symbol(_ id: String) -> String { symbols[id] ?? "square" }
}
