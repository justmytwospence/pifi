import Foundation

/// A dynamic JSON value: message bodies from the web and arguments for bridge calls.
enum JSON: Codable, Equatable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSON])
  case object([String: JSON])

  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() {
      self = .null
    } else if let b = try? c.decode(Bool.self) {
      self = .bool(b)
    } else if let n = try? c.decode(Double.self) {
      self = .number(n)
    } else if let s = try? c.decode(String.self) {
      self = .string(s)
    } else if let a = try? c.decode([JSON].self) {
      self = .array(a)
    } else {
      self = .object(try c.decode([String: JSON].self))
    }
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .null: try c.encodeNil()
    case .bool(let b): try c.encode(b)
    case .number(let n): try c.encode(n)
    case .string(let s): try c.encode(s)
    case .array(let a): try c.encode(a)
    case .object(let o): try c.encode(o)
    }
  }

  /// Converts what WebKit hands over (NSDictionary, NSArray, NSNumber, NSString, NSNull).
  init(any value: Any?) {
    switch value {
    case nil, is NSNull:
      self = .null
    case let n as NSNumber:
      // NSNumber also bridges Bool; CFBoolean is the only one with this type id.
      if CFGetTypeID(n) == CFBooleanGetTypeID() {
        self = .bool(n.boolValue)
      } else {
        self = .number(n.doubleValue)
      }
    case let s as String:
      self = .string(s)
    case let a as [Any]:
      self = .array(a.map { JSON(any: $0) })
    case let o as [String: Any]:
      self = .object(o.mapValues { JSON(any: $0) })
    default:
      self = .null
    }
  }

  subscript(key: String) -> JSON? {
    if case .object(let o) = self { return o[key] }
    return nil
  }

  var string: String? {
    if case .string(let s) = self { return s }
    return nil
  }

  var bool: Bool? {
    if case .bool(let b) = self { return b }
    return nil
  }

  /// The value as JSON text.
  var text: String {
    guard let data = try? JSONEncoder().encode(self), let s = String(data: data, encoding: .utf8)
    else { return "null" }
    return s
  }

  /// Decodes this value into a model.
  func decode<T: Decodable>(_ type: T.Type = T.self) throws -> T {
    try JSONDecoder().decode(T.self, from: JSONEncoder().encode(self))
  }
}
