import OSLog
import Observation
import SwiftUI
import WebKit

private let log = Logger(subsystem: "com.spencerboucher.pifi", category: "web")

/// Owns what a visible web screen reports (its chrome) and calls back into it.
@Observable
final class ScreenController: ScreenMessages {
  var chrome: Chrome?
  var failed = false
  var inSheet = false
  /// The page's own background, drawn behind the bars and the home indicator so they match it.
  var background: Color?
  @ObservationIgnored weak var model: AppModel?
  @ObservationIgnored weak var webView: WKWebView?

  func screen(_ chrome: Chrome) {
    self.chrome = chrome
    matchBackground()
  }

  func matchBackground() {
    guard let color = webView?.underPageBackgroundColor else { return }
    background = Color(uiColor: color)
  }

  func open(_ path: String) {
    model?.open(path, from: inSheet)
  }

  func pop() {
    model?.pop(fromSheet: inSheet)
  }

  func modal(_ open: Bool) {
    model?.modalOpen = open
  }

  func reload() {
    failed = false
    webView?.reload()
  }

  /// Runs `window.pifiScreen.<call>` in the page.
  func call(_ js: String) {
    webView?.evaluateJavaScript("window.pifiScreen && window.pifiScreen.\(js)")
  }

  private static func quoted(_ s: String) -> String {
    (try? String(data: JSONEncoder().encode(s), encoding: .utf8)) ?? "\"\""
  }

  func action(_ id: String) { call("action(\(Self.quoted(id)))") }
  func menuItem(_ actionId: String, _ itemId: String) {
    call("menuItem(\(Self.quoted(actionId)), \(Self.quoted(itemId)))")
  }
  func primary() { call("primary()") }
  func primaryItem(_ itemId: String) { call("primaryItem(\(Self.quoted(itemId)))") }
  func back() { call("back()") }
}

/// A PiFi page in a web view, drawn under the app's own bars.
struct WebScreen: UIViewRepresentable {
  let path: String
  let controller: ScreenController
  @Environment(AppModel.self) private var model

  func makeCoordinator() -> Coordinator {
    Coordinator(controller: controller, origin: model.server)
  }

  func makeUIView(context: Context) -> WKWebView {
    controller.model = model
    let proxy = MessageProxy(services: AppConfig.services)
    proxy.screen = controller
    let webView = WKWebView(frame: .zero, configuration: WebConfig.make(proxy: proxy))
    webView.navigationDelegate = context.coordinator
    webView.uiDelegate = context.coordinator
    webView.isInspectable = true
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    context.coordinator.proxy = proxy
    controller.webView = webView
    if let url = URL(string: path, relativeTo: model.server)?.absoluteURL {
      webView.load(URLRequest(url: url))
    }
    return webView
  }

  func updateUIView(_ webView: WKWebView, context: Context) {}

  static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
    webView.configuration.userContentController.removeScriptMessageHandler(forName: "pifi", contentWorld: .page)
  }

  final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
    let controller: ScreenController
    let origin: URL
    var proxy: MessageProxy?

    init(controller: ScreenController, origin: URL) {
      self.controller = controller
      self.origin = origin
    }

    private func isInternal(_ url: URL) -> Bool {
      url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
    }

    /// Links off the origin, and `target=_blank`, open in Safari.
    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
      guard let url = action.request.url else { return .allow }
      let web = url.scheme == "http" || url.scheme == "https"
      if action.targetFrame == nil || (web && !isInternal(url)) || (!web && url.scheme != "about") {
        if action.navigationType == .linkActivated || action.targetFrame == nil {
          await UIApplication.shared.open(url)
          return .cancel
        }
      }
      return .allow
    }

    func webView(
      _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
      for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
      if let url = action.request.url { UIApplication.shared.open(url) }
      return nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
      log.error("screen failed: \(error.localizedDescription, privacy: .public)")
      controller.failed = true
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
      controller.failed = false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      controller.matchBackground()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      webView.reload()
    }
  }
}
