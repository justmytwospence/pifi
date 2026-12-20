import XCTest

/// The Debug app against a running seeded demo (`node site/capture/demo-stack.ts`, port 7490).
/// Skipped unless the runner gets `PIFI_LIVE_PAIR=<pairing link>` (TEST_RUNNER_PIFI_LIVE_PAIR=…).
final class LiveTests: XCTestCase {
  override func setUp() {
    continueAfterFailure = false
  }

  /// A new install against the demo: typing its address finds it (http, as it is local) and opens
  /// its sign-in page. Needs `PIFI_LIVE_SERVER=127.0.0.1:7490` (TEST_RUNNER_PIFI_LIVE_SERVER=…).
  @MainActor
  func testConnectByAddress() throws {
    let address = ProcessInfo.processInfo.environment["PIFI_LIVE_SERVER"] ?? ""
    try XCTSkipIf(address.isEmpty, "Set TEST_RUNNER_PIFI_LIVE_SERVER to a running PiFi's address")
    let app = XCUIApplication()
    app.launchArguments = ["-uiNoServer"]
    app.launch()
    let field = app.textFields["Server address"]
    XCTAssertTrue(field.waitForExistence(timeout: 20))
    field.tap()
    field.typeText("nothing.invalid")
    app.buttons["Connect"].tap()
    XCTAssertTrue(app.element(startingWith: "Couldn't find PiFi at nothing.invalid").waitForExistence(timeout: 40))
    save(app, as: "live-connect-problem")
    field.tap()
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "nothing.invalid".count) + address)
    app.buttons["Connect"].tap()
    // The server's sign-in page opens; or, when this simulator is still signed in to it, its lists.
    let signIn = app.navigationBars["Sign in"]
    let tabs = app.tabBars.firstMatch
    let deadline = Date().addingTimeInterval(40)
    while !signIn.exists && !tabs.exists && Date() < deadline { usleep(300_000) }
    XCTAssertTrue(signIn.exists || tabs.exists)
    sleep(2)
    save(app, as: "live-connect-connected")
    if signIn.exists {
      signIn.buttons.firstMatch.tap()
      XCTAssertTrue(app.staticTexts[address].waitForExistence(timeout: 10))
      save(app, as: "live-connect-welcome")
    }
  }

  /// Single sign-on leaves for Safari, where the provider's session and passkeys are. Needs a build
  /// whose origin offers it and `PIFI_LIVE_SSO=<that origin>/sign-in` (TEST_RUNNER_PIFI_LIVE_SSO=…).
  @MainActor
  func testSingleSignOnOpensSafari() throws {
    let link = ProcessInfo.processInfo.environment["PIFI_LIVE_SSO"] ?? ""
    try XCTSkipIf(link.isEmpty, "Set TEST_RUNNER_PIFI_LIVE_SSO to the origin's sign-in page")
    let app = XCUIApplication()
    app.launchArguments = ["-pairLink", link]
    app.launch()
    let button = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Sign in with")).firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 30))
    button.tap()
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20))
    sleep(4)
    save(safari, as: "live-sso-safari")
    app.activate()
    sleep(2)
    save(app, as: "live-sso-waiting")
  }

  @MainActor
  func testSignInSessionsAndASession() throws {
    let link = ProcessInfo.processInfo.environment["PIFI_LIVE_PAIR"] ?? ""
    try XCTSkipIf(link.isEmpty, "Set TEST_RUNNER_PIFI_LIVE_PAIR to a pairing link")
    let app = XCUIApplication()
    app.launchArguments = ["-pairLink", link]
    app.launch()
    let signIn = app.webViews.buttons["Sign in"]
    if signIn.waitForExistence(timeout: 20) {
      save(app, as: "live-sign-in")
      signIn.tap()
    }
    // The native Sessions list, from the bridge page.
    let row = app.element(startingWith: "storefront · checkout-retry")
    XCTAssertTrue(row.waitForExistence(timeout: 40))
    sleep(2)
    save(app, as: "live-sessions")
    row.tap()
    // The session's web screen under the native bar: its title comes from the page.
    let title = app.navigationBars.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "storefront · checkout-retry"))
    XCTAssertTrue(title.firstMatch.waitForExistence(timeout: 30))
    sleep(3)
    save(app, as: "live-session")
    let more = app.navigationBars.buttons["More actions"]
    if more.waitForExistence(timeout: 10) {
      more.tap()
      sleep(1)
      save(app, as: "live-session-menu")
      app.tap()
    }
    // A session hides the tab bar; back to the list brings it back.
    app.navigationBars.buttons.element(boundBy: 0).tap()
    XCTAssertTrue(app.tabBars.buttons["Attention"].waitForExistence(timeout: 10))
    app.tabBars.buttons["Attention"].tap()
    sleep(2)
    save(app, as: "live-attention")
    app.tabBars.buttons["Board"].tap()
    sleep(4)
    save(app, as: "live-board")
  }
}
