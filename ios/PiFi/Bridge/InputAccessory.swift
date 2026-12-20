import ObjectiveC
import UIKit
import WebKit

/// Removes WebKit's bar above the keyboard (previous, next, Done): a chat composer is not a form,
/// and the page dismisses the keyboard itself (a drag on the transcript).
enum InputAccessory {
  static func remove(from webView: WKWebView) {
    guard
      let target = webView.scrollView.subviews.first(where: {
        String(describing: type(of: $0)).hasPrefix("WKContent")
      }),
      let base = object_getClass(target)
    else { return }
    let name = "PiFiNoAccessory_\(NSStringFromClass(base))"
    var subclass: AnyClass? = NSClassFromString(name)
    if subclass == nil {
      guard let made = objc_allocateClassPair(base, name, 0) else { return }
      let selector = #selector(getter: UIResponder.inputAccessoryView)
      let block: @convention(block) (AnyObject) -> UIView? = { _ in nil }
      guard let method = class_getInstanceMethod(UIResponder.self, selector) else { return }
      class_addMethod(made, selector, imp_implementationWithBlock(block), method_getTypeEncoding(method))
      objc_registerClassPair(made)
      subclass = made
    }
    if let subclass { object_setClass(target, subclass) }
  }
}
