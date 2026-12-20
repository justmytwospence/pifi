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
  /// Where the web view begins on the screen (global), for the scrim over the bars.
  @ObservationIgnored var top: CGFloat = 0
  @ObservationIgnored weak var model: AppModel?
  @ObservationIgnored weak var webView: WKWebView?

  func screen(_ chrome: Chrome) {
    if self.chrome == nil { log.info("screen \(chrome.title, privacy: .public) ready") }
    self.chrome = chrome
  }

  func open(_ path: String) {
    model?.open(path, from: inSheet)
  }

  func pop() {
    model?.pop(fromSheet: inSheet)
  }

  func modal(_ open: Bool) {
    model?.modal = open ? WebModal(top: top, inSheet: inSheet, controller: self) : nil
  }

  /// The scrim over the bars was tapped: close the page's top overlay.
  func dismissModal() { call("dismiss()") }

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
    // A warm web view has the app booted already: it becomes this screen at once.
    if let (webView, proxy) = model.pool?.take() {
      proxy.screen = controller
      webView.navigationDelegate = context.coordinator
      webView.uiDelegate = context.coordinator
      context.coordinator.proxy = proxy
      controller.webView = webView
      let path = (try? String(data: JSONEncoder().encode(path), encoding: .utf8)) ?? "\"/\""
      webView.evaluateJavaScript("window.pifiGo && window.pifiGo(\(path))")
      return webView
    }
    let proxy = MessageProxy(services: AppConfig.services)
    proxy.screen = controller
    let webView = WKWebView(frame: .zero, configuration: WebConfig.make(proxy: proxy))
    webView.navigationDelegate = context.coordinator
    webView.uiDelegate = context.coordinator
    webView.isInspectable = true
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    InputAccessory.remove(from: webView)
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

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      webView.reload()
    }
  }
}
