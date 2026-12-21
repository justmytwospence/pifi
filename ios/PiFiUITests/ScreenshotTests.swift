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

  /// View options is a pull-down menu from the toolbar, not a sheet.
  @MainActor
  func testViewOptionsMenu() {
    let app = sessions(theme: "light")
    app.navigationBars.buttons["View options"].tap()
    XCTAssertTrue(app.buttons["Group by"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.switches["Needs input first"].exists)
    XCTAssertEqual(app.sheets.count, 0)
    save(app, as: "sessions-view-options")
  }

  @MainActor
  func testAttention() {
    for theme in ["light", "dark"] {
      let app = launchFixture(screen: "attention", theme: theme)
      XCTAssertTrue(app.element(startingWith: "Retry declined card payments").waitForExistence(timeout: 20))
      save(app, as: "attention-\(theme)")
    }
  }

  /// Other runtimes' sessions: their own section after PiFi's, read-only (no swipe actions), and a push.
  @MainActor
  func testExternalSessions() {
    let app = sessions(theme: "light")
    let row = app.element(startingWith: "Plan the garden app")
    XCTAssertTrue(row.waitForExistence(timeout: 20))
    XCTAssertTrue(app.staticTexts["Other runtimes"].exists)
    row.swipeLeft()
    XCTAssertFalse(app.buttons["Archive"].exists)
    XCTAssertFalse(app.buttons["Stop"].exists)
    save(app, as: "sessions-external")
    let attention = launchFixture(screen: "attention", theme: "light")
    XCTAssertTrue(attention.element(startingWith: "Plan the garden app").waitForExistence(timeout: 20))
    XCTAssertTrue(attention.staticTexts["Open 4"].exists || attention.buttons["Open 4"].exists)
  }

  @MainActor
  func testMore() {
    let app = launchFixture(screen: "more")
    XCTAssertTrue(app.element(startingWith: "Automations").waitForExistence(timeout: 20))
    save(app, as: "more-light")
  }

  /// A new install: type the server's address, and the app is on it.
  @MainActor
  func testConnect() {
    let app = launchFixture(extra: ["-uiNoServer"])
    let field = app.textFields["Server address"]
    XCTAssertTrue(field.waitForExistence(timeout: 20))
    XCTAssertFalse(app.buttons["Connect"].isEnabled)
    save(app, as: "connect-light")
    field.tap()
    field.typeText("pifi.example.com")
    app.buttons["Connect"].tap()
    XCTAssertTrue(app.element(startingWith: "Retry declined card payments").waitForExistence(timeout: 20))
    // More names the server and lets you leave it.
    app.tabBars.buttons["More"].tap()
    XCTAssertTrue(app.element(containing: "pifi.example.com").waitForExistence(timeout: 10))
    app.buttons["Switch server"].tap()
    XCTAssertTrue(app.element(startingWith: "You stay signed in to pifi.example.com").waitForExistence(timeout: 10))
    sleep(1)
    save(app, as: "switch-server-light")
    // The dialog's own button, over the row's.
    let choices = app.buttons.matching(NSPredicate(format: "label == %@", "Switch server")).allElementsBoundByIndex
    choices.max { $0.frame.minY < $1.frame.minY }?.tap()
    XCTAssertTrue(app.textFields["Server address"].waitForExistence(timeout: 10))
  }

  @MainActor
  func testWelcome() {
    let app = launchFixture(signedOut: true)
    XCTAssertTrue(app.buttons["Scan pairing code"].waitForExistence(timeout: 20))
    XCTAssertTrue(app.buttons["Use a different server"].exists)
    save(app, as: "welcome-light")
  }
}
