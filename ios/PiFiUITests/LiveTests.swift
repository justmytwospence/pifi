import XCTest

/// The Debug app against a running seeded demo (`node site/capture/demo-stack.ts`, port 7490).
/// Skipped unless the runner gets `PIFI_LIVE_PAIR=<pairing link>` (TEST_RUNNER_PIFI_LIVE_PAIR=…).
final class LiveTests: XCTestCase {
  override func setUp() {
    continueAfterFailure = false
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
    XCTAssertTrue(app.navigationBars.staticTexts["storefront · checkout-retry"].waitForExistence(timeout: 30))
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
