import XCTest

extension XCTestCase {
  /// Launches the app on bundled fixtures, in `theme` ("light" or "dark").
  @MainActor
  func launchFixture(screen: String? = nil, theme: String = "light", signedOut: Bool = false, extra: [String] = [])
    -> XCUIApplication
  {
    let app = XCUIApplication()
    var args = ["-uiFixture", "-uiTheme", theme]
    if signedOut { args.append("-uiSignedOut") }
    if let screen { args += ["-uiScreen", screen] }
    app.launchArguments = args + extra
    app.launch()
    return app
  }

  /// Saves a screenshot as an attachment that is kept even when the test passes.
  @MainActor
  func save(_ app: XCUIApplication, as name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }
}

extension XCUIApplication {
  /// An element whose label starts with `text` (rows combine their texts into one label).
  func element(containing text: String) -> XCUIElement {
    descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch
  }

  func element(startingWith text: String) -> XCUIElement {
    descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
  }
}
