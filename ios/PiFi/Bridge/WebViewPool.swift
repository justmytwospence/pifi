import Observation
import OSLog
import WebKit

private let log = Logger(subsystem: "com.spencerboucher.pifi", category: "pool")

/// One web view kept warm on `<origin>/native/blank`, with the web app already booted, so a pushed
/// web screen shows at once: the screen takes it and moves it to its path (`window.pifiGo`) instead
/// of loading the whole app in a new web view. A cold load is the fallback while none is ready.
@Observable
final class WebViewPool: NSObject, WKNavigationDelegate {
  /// The spare, kept in the window (BridgeHost) so iOS does not suspend it while it boots.
  private(set) var spare: WKWebView?
  @ObservationIgnored private var proxy: MessageProxy?
  @ObservationIgnored private var ready = false
  @ObservationIgnored private var refilling: Task<Void, Never>?
  @ObservationIgnored private let origin: URL

  init(origin: URL) {
    self.origin = origin
    super.init()
    refill()
  }

  /// The warm web view and its message handler, when one is ready; a new one starts warming.
  func take() -> (WKWebView, MessageProxy)? {
    guard ready, let webView = spare, let proxy else {
      log.info("no warm web view ready (spare: \(self.spare != nil))")
      return nil
    }
    log.info("pushing on the warm web view")
    spare = nil
    self.proxy = nil
    ready = false
    webView.navigationDelegate = nil
    webView.removeFromSuperview()
    refilling?.cancel()
    refilling = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled else { return }
      self?.refill()
    }
    return (webView, proxy)
  }

  func refill() {
    guard spare == nil else { return }
    let proxy = MessageProxy(services: AppConfig.services)
    let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: WebConfig.make(proxy: proxy))
    webView.isInspectable = true
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    InputAccessory.remove(from: webView)
    webView.navigationDelegate = self
    proxy.onWarm = { [weak self] in
      log.info("warm web view ready")
      self?.ready = true
    }
    self.proxy = proxy
    spare = webView
    webView.load(URLRequest(url: origin.appending(path: "native/blank")))
  }

  /// Gives up the spare (signing out, another server).
  func drop() {
    refilling?.cancel()
    spare?.navigationDelegate = nil
    spare?.removeFromSuperview()
    spare = nil
    proxy = nil
    ready = false
  }

  private func discard() {
    log.error("warm web view lost; next screen loads cold")
    drop()
    refilling = Task { [weak self] in
      try? await Task.sleep(for: .seconds(5))
      guard !Task.isCancelled else { return }
      self?.refill()
    }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    discard()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    discard()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    discard()
  }
}
