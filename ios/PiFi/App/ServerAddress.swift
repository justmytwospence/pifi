import Foundation

/// What a person types (or scans) to name their PiFi server, turned into origins to try.
enum ServerAddress {
  /// The origin (scheme, host, port) of an http(s) URL, or nil when it names no host.
  static func origin(of text: String) -> URL? {
    guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
      let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
      let host = parts.host, !host.isEmpty
    else { return nil }
    var origin = URLComponents()
    origin.scheme = scheme
    origin.host = host.lowercased()
    origin.port = parts.port
    return origin.url
  }

  /// The origins to try for a typed address, in order. With a scheme, that one. Without, https
  /// first, then http: the other way round for an address on the local network (an IP address,
  /// a bare name, .local, .lan, .internal, .home.arpa), where plain http is the usual setup.
  static func candidates(_ text: String) -> [URL] {
    let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !typed.isEmpty, !typed.contains(" ") else { return [] }
    if typed.contains("://") { return origin(of: typed).map { [$0] } ?? [] }
    guard let secure = origin(of: "https://" + typed), let plain = origin(of: "http://" + typed),
      let host = secure.host()
    else { return [] }
    return isLocal(host) ? [plain, secure] : [secure, plain]
  }

  static func isLocal(_ host: String) -> Bool {
    if !host.contains(".") || host.contains(":") { return true }
    if host.split(separator: ".").allSatisfy({ UInt8($0) != nil }) { return true }
    return [".local", ".lan", ".internal", ".home.arpa"].contains { host.hasSuffix($0) }
  }

  /// The address as people read it: the host, with the port when it has one.
  static func label(_ origin: URL?) -> String {
    guard let origin, let host = origin.host() else { return "" }
    return origin.port.map { "\(host):\($0)" } ?? host
  }

  /// The path, query and fragment of a link when it belongs to `origin`'s PiFi: that host, or a
  /// parent or subdomain of it on the same port. A coordinator's links name its public URL, and
  /// its other web apps (dev, a preview) sit on subdomains that share its sign-in
  /// (PIFI_SHARED_DOMAIN). The page always loads on the chosen origin, so a link for another
  /// PiFi that slips through only fails to sign in.
  static func pairingPath(_ text: String, origin: URL) -> String? {
    guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
      let host = parts.host?.lowercased(), let own = origin.host()?.lowercased(),
      host == own || own.hasSuffix("." + host) || host.hasSuffix("." + own),
      host.contains(".") || host == own,
      parts.port == origin.port
    else { return nil }
    return path(of: parts)
  }

  /// A link's path, query and fragment.
  static func path(of parts: URLComponents) -> String {
    var path = parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
    if let query = parts.percentEncodedQuery { path += "?" + query }
    if let fragment = parts.percentEncodedFragment { path += "#" + fragment }
    return path
  }
}
