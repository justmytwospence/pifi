import OSLog
import SwiftUI
import WebKit

private let log = Logger(subsystem: "com.spencerboucher.pifi", category: "bridge")

/// What a visible web screen tells the app (the contract's `screen`, `open`, `pop`, `modal`).
protocol ScreenMessages: AnyObject {
  func screen(_ chrome: Chrome)
  func open(_ path: String)
  func pop()
  func modal(_ open: Bool)
}

/// The page-side handler named `pifi`. Every web view in the app (the hidden bridge page and
/// each visible screen) gets its own, so the right owner answers its messages.
final class MessageProxy: NSObject, WKScriptMessageHandlerWithReply {
  weak var screen: ScreenMessages?
  let services: NativeServices
  /// The bridge page's `ready` and pushes (`me`, `nav`, `sessions`, `attention`).
  var onBridgeMessage: ((String, JSON) -> Void)?
  /// A warm web view's page has booted (`warm`).
  var onWarm: (() -> Void)?

  init(services: NativeServices) {
    self.services = services
  }

  func userContentController(
    _ userContentController: WKUserContentController,
    didReceive message: WKScriptMessage
  ) async -> (Any?, String?) {
    let body = JSON(any: message.body)
    guard let type = body["type"]?.string else { return (nil, "bad message") }
    switch type {
    case "haptic":
      services.haptic(body["kind"]?.string ?? "light")
    case "share":
      guard let raw = body["url"]?.string, let url = URL(string: raw) else { return (nil, "bad url") }
      return (await services.share(title: body["title"]?.string, url: url), nil)
    case "theme":
      if let theme = body["theme"]?.string {
        var colors: [String: String]?
        if case .object(let map)? = body["colors"] {
          colors = map.compactMapValues(\.string)
        }
        services.theme(theme, colors: colors)
      }
    case "screen":
      if let chrome = try? body["chrome"]?.decode(Chrome.self) {
        screen?.screen(chrome)
      } else {
        log.error("undecodable chrome")
      }
    case "open":
      if let path = body["path"]?.string { screen?.open(path) }
    case "pop":
      screen?.pop()
    case "modal":
      screen?.modal(body["open"]?.bool ?? false)
    case "warm":
      onWarm?()
    case "ready":
      onBridgeMessage?("ready", body)
    case "me", "nav", "sessions", "attention":
      onBridgeMessage?(type, body)
    default:
      log.error("unknown message \(type, privacy: .public)")
    }
    return (NSNull(), nil)
  }
}

enum WebConfig {
  /// A configuration on the shared data store (cookies, localStorage, IndexedDB are shared by
  /// every web view) with the app's user agent and the `pifi` message handler.
  static func make(proxy: MessageProxy) -> WKWebViewConfiguration {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    config.applicationNameForUserAgent = "Mobile/15E148 PiFiApp/\(AppConfig.version) (ios)"
    config.allowsInlineMediaPlayback = true
    // window.open goes to Safari (WebScreen's createWebViewWith), also when a page calls it after
    // a request rather than straight from the tap: single sign-on finishes there.
    config.preferences.javaScriptCanOpenWindowsAutomatically = true
    config.userContentController.addScriptMessageHandler(proxy, contentWorld: .page, name: "pifi")
    return config
  }
}

/// The hidden bridge page on the real origin, which runs the web app's own stores.
final class WebBridge: NSObject, WKNavigationDelegate {
  let webView: WKWebView
  private let proxy: MessageProxy
  private let url: URL
  private var ready = false
  private var waiters: [CheckedContinuation<Void, Error>] = []
  private var timeout: Task<Void, Never>?
  private let patience: Duration
  var onEvent: ((BridgeEvent) -> Void)?

  /// `timeout` is how long the page gets to say it is ready: a PiFi too old to have the bridge
  /// page, or something that is not PiFi at all, loads but never does.
  init(origin: URL, services: NativeServices, timeout: Duration) {
    patience = timeout
    url = origin.appending(path: "native/bridge")
    proxy = MessageProxy(services: services)
    webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: WebConfig.make(proxy: proxy))
    super.init()
    webView.navigationDelegate = self
    webView.isInspectable = true
    proxy.onBridgeMessage = { [weak self] type, body in self?.receive(type, body) }
  }

  func load() {
    ready = false
    onEvent?(.connection(.connecting))
    webView.load(URLRequest(url: url))
    timeout?.cancel()
    timeout = Task { [weak self] in
      try? await Task.sleep(for: self?.patience ?? .seconds(20))
      guard !Task.isCancelled else { return }
      self?.fail()
    }
  }

  private func receive(_ type: String, _ body: JSON) {
    do {
      switch type {
      case "ready":
        ready = true
        timeout?.cancel()
        for waiter in waiters { waiter.resume() }
        waiters = []
        onEvent?(.connection(.connected))
      case "me":
        onEvent?(.me(try body["me"]?.decode(Me?.self) ?? nil))
      case "nav":
        if let nav = body["nav"] { onEvent?(.nav(try nav.decode(Nav.self))) }
      case "sessions":
        if let list = body["list"] { onEvent?(.sessions(try list.decode(SessionList.self))) }
      case "attention":
        if let list = body["list"] { onEvent?(.attention(try list.decode(AttentionList.self))) }
      default:
        break
      }
    } catch {
      log.error("bad \(type, privacy: .public) push: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func fail() {
    timeout?.cancel()
    for waiter in waiters { waiter.resume(throwing: BridgeError(code: "offline", message: "Couldn't reach PiFi.")) }
    waiters = []
    onEvent?(.connection(.failed))
  }

  private func waitUntilReady() async throws {
    if ready { return }
    try await withCheckedThrowingContinuation { waiters.append($0) }
  }

  /// Calls `window.pifiBridge.call(name, args)` and returns the result as JSON.
  func call(_ name: String, _ args: [String: JSON]) async throws -> JSON {
    try await waitUntilReady()
    let script = """
      try {
        const value = await window.pifiBridge.call(name, JSON.parse(args));
        return JSON.stringify({ ok: value === undefined ? null : value });
      } catch (e) {
        return JSON.stringify({ error: { code: (e && (e.code || e.name)) || "failed", message: String((e && e.message) || e) } });
      }
      """
    let result: Any?
    do {
      result = try await webView.callAsyncJavaScript(
        script, arguments: ["name": name, "args": JSON.object(args).text], in: nil, contentWorld: .page)
    } catch {
      throw BridgeError(code: "failed", message: error.localizedDescription)
    }
    guard let text = result as? String, let data = text.data(using: .utf8),
      let envelope = try? JSONDecoder().decode(JSON.self, from: data)
    else { throw BridgeError(code: "failed", message: "Bad reply from the bridge.") }
    if let error = envelope["error"] {
      throw BridgeError(
        code: error["code"]?.string ?? "failed", message: error["message"]?.string ?? "Something went wrong.")
    }
    return envelope["ok"] ?? .null
  }

  // MARK: WKNavigationDelegate

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    log.error("bridge page failed: \(error.localizedDescription, privacy: .public)")
    fail()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    fail()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    load()
  }
}

/// Keeps the hidden bridge web views (the server's, and one being tried) in the window, so iOS
/// does not suspend them.
struct BridgeHost: UIViewRepresentable {
  let views: [UIView]

  func makeUIView(context: Context) -> UIView {
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    host.isUserInteractionEnabled = false
    host.alpha = 0.01
    return host
  }

  func updateUIView(_ host: UIView, context: Context) {
    for old in host.subviews where !views.contains(where: { $0 === old }) { old.removeFromSuperview() }
    for view in views where view.superview !== host {
      view.frame = host.bounds
      host.addSubview(view)
    }
  }
}
