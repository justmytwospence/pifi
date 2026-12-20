import XCTest

final class ScreenshotTests: XCTestCase {
  override func setUp() {
    continueAfterFailure = false
  }

  @MainActor
  private func sessions(theme: String, extra: [String] = []) -> XCUIApplication {
    let app = launchFixture(screen: "sessions", theme: theme, extra: extra)
    XCTAssertTrue(app.element(startingWith: "Retry declined card payments").waitForExistence(timeout: 20))
    return app
  }

  @MainActor
  func testSessions() {
    save(sessions(theme: "light"), as: "sessions-light")
    save(sessions(theme: "dark"), as: "sessions-dark")
  }

  @MainActor
  func testSessionsAccessibility() {
    let app = sessions(
      theme: "light", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
    save(app, as: "sessions-accessibility")
  }

  @MainActor
  func testAttention() {
    for theme in ["light", "dark"] {
      let app = launchFixture(screen: "attention", theme: theme)
      XCTAssertTrue(app.element(startingWith: "Retry declined card payments").waitForExistence(timeout: 20))
      save(app, as: "attention-\(theme)")
    }
  }

  @MainActor
  func testMore() {
    let app = launchFixture(screen: "more")
    XCTAssertTrue(app.element(startingWith: "Automations").waitForExistence(timeout: 20))
    save(app, as: "more-light")
  }

  @MainActor
  func testWelcome() {
    let app = launchFixture(signedOut: true)
    XCTAssertTrue(app.buttons["Scan pairing code"].waitForExistence(timeout: 20))
    save(app, as: "welcome-light")
  }
}
