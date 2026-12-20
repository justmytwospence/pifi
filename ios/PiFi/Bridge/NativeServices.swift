import UIKit

/// What pages may ask of the device: haptics, the share sheet and the colour scheme.
final class NativeServices {
  /// Called with "light" or "dark", and the page's colours when it sent them, when its theme changes.
  var onTheme: ((String, [String: String]?) -> Void)?

  func haptic(_ kind: String) {
    switch kind {
    case "select", "selection":
      UISelectionFeedbackGenerator().selectionChanged()
    case "success":
      UINotificationFeedbackGenerator().notificationOccurred(.success)
    case "warning":
      UINotificationFeedbackGenerator().notificationOccurred(.warning)
    case "error":
      UINotificationFeedbackGenerator().notificationOccurred(.error)
    case "medium":
      UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    case "heavy":
      UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
    case "soft":
      UIImpactFeedbackGenerator(style: .soft).impactOccurred()
    case "rigid":
      UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
    default:
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
  }

  /// Shows the share sheet; "shared" when an activity ran, else "cancelled".
  func share(title: String?, url: URL) async -> String {
    guard let presenter = Self.topViewController() else { return "cancelled" }
    var items: [Any] = [url]
    if let title, !title.isEmpty { items.insert(title, at: 0) }
    let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
    controller.popoverPresentationController?.sourceView = presenter.view
    return await withCheckedContinuation { continuation in
      controller.completionWithItemsHandler = { _, completed, _, _ in
        continuation.resume(returning: completed ? "shared" : "cancelled")
      }
      presenter.present(controller, animated: true)
    }
  }

  func theme(_ theme: String, colors: [String: String]? = nil) {
    onTheme?(theme, colors)
  }

  private static func topViewController() -> UIViewController? {
    let scene = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first { $0.activationState == .foregroundActive }
    var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }
}
