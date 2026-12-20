import XCTest

/// Walks the app against the seeded demo and saves a screenshot of every screen, so the UI can be
/// reviewed by eye (`scripts/ios.sh audit`). Needs PIFI_LIVE_PAIR (a fresh pairing link);
/// PIFI_AUDIT_THEME=dark|light. Each test launches the app again, so one stuck screen does not
/// derail the rest. Skipped without a pairing link.
final class AuditTests: XCTestCase {
  private final class Box: @unchecked Sendable { var shot: XCUIScreenshot? }

  override func setUp() { continueAfterFailure = true }

  @MainActor private static var counter = 0

  @MainActor private func shot(_ name: String) {
    Self.counter += 1
    let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    a.name = "\(self.name.split(separator: " ").last!.dropLast().dropFirst(4))-\(String(format: "%02d", Self.counter))-\(name)"
    a.lifetime = .keepAlways
    add(a)
  }

  @MainActor private func dump(_ app: XCUIApplication, _ name: String) {
    let a = XCTAttachment(string: app.debugDescription)
    a.name = "tree-\(name)"
    a.lifetime = .keepAlways
    add(a)
  }

  @MainActor @discardableResult private func tap(_ e: XCUIElement, _ what: String, wait: TimeInterval = 8) -> Bool {
    guard e.waitForExistence(timeout: wait) else {
      let a = XCTAttachment(string: "MISSING: \(what)")
      a.name = "missing-\(what)"
      a.lifetime = .keepAlways
      add(a)
      return false
    }
    e.tap()
    return true
  }

  @MainActor private func any(_ app: XCUIApplication, _ type: XCUIElement.ElementType = .any, beginning text: String) -> XCUIElement {
    app.descendants(matching: type).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
  }

  /// Launches signed in (the first launch pairs; later ones find the sign-in kept).
  @MainActor private func launch() throws -> XCUIApplication {
    let env = ProcessInfo.processInfo.environment
    let link = env["PIFI_LIVE_PAIR"] ?? ""
    try XCTSkipIf(link.isEmpty, "Set TEST_RUNNER_PIFI_LIVE_PAIR")
    let app = XCUIApplication()
    app.launchArguments = ["-pairLink", link, "-uiTheme", env["PIFI_AUDIT_THEME"] ?? "light"]
    app.launch()
    let signIn = app.webViews.buttons["Sign in"]
    let list = app.tabBars.firstMatch
    let deadline = Date().addingTimeInterval(30)
    while !signIn.exists && !list.exists && Date() < deadline { usleep(300_000) }
    if signIn.exists { signIn.tap() }
    XCTAssertTrue(list.waitForExistence(timeout: 40))
    sleep(2)
    return app
  }

  @MainActor private func back(_ app: XCUIApplication) {
    let b = app.navigationBars.buttons.element(boundBy: 0)
    if b.exists { b.tap() }
    sleep(1)
  }

  @MainActor
  func test01Sessions() throws {
    let app = try launch()
    let retry = app.element(startingWith: "storefront · checkout-retry")
    XCTAssertTrue(retry.waitForExistence(timeout: 40))
    shot("sessions")

    // Overscroll: pull the list down and hold; a screenshot is taken while held.
    let box = Box()
    let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42))
    let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.70))
    let t = Thread { Thread.sleep(forTimeInterval: 1.6); box.shot = XCUIScreen.main.screenshot() }
    t.start()
    from.press(forDuration: 0.05, thenDragTo: to, withVelocity: 400, thenHoldForDuration: 2.4)
    if let s = box.shot {
      let a = XCTAttachment(screenshot: s)
      a.name = "01Sessions-00-overscroll"
      a.lifetime = .keepAlways
      add(a)
    }
    sleep(1)
    shot("sessions-after-overscroll")
    let up0 = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.60))
    let up1 = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
    up0.press(forDuration: 0.05, thenDragTo: up1, withVelocity: 500, thenHoldForDuration: 0.6)
    sleep(1)
    shot("sessions-scrolled")
    up1.press(forDuration: 0.05, thenDragTo: up0, withVelocity: 900, thenHoldForDuration: 0.2)
    sleep(1)
    if tap(app.navigationBars.buttons["View options"], "view options") {
      sleep(1)
      shot("sessions-view-options")
      dump(app, "view-options")
    }
  }

  @MainActor
  func test02SessionQuestion() throws {
    let app = try launch()
    let retry = app.element(startingWith: "storefront · checkout-retry")
    XCTAssertTrue(retry.waitForExistence(timeout: 40))
    retry.tap()
    sleep(5)
    shot("session-question")
    dump(app, "session-question")
    if tap(app.navigationBars.buttons["More actions"], "more actions") {
      sleep(1)
      shot("session-menu")
      if tap(app.buttons["Rename"], "rename") {
        sleep(2)
        shot("session-rename-dialog")
        dump(app, "rename")
        // The dimmed bar above the sheet closes it.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        sleep(1)
        shot("session-rename-closed")
      }
    }
    for tab in ["Changes", "Details"] {
      let seg = any(app, beginning: tab)
      if tap(seg, "segment \(tab)", wait: 4) {
        sleep(2)
        shot("session-\(tab.lowercased())")
        if tab == "Details" {
          app.swipeUp()
          sleep(1)
          shot("session-details-scrolled")
        }
      }
    }
  }

  /// The idle session is not Active: show Current first.
  @MainActor private func openIdle(_ app: XCUIApplication) {
    let current = any(app, .button, beginning: "Current")
    if current.waitForExistence(timeout: 20) { current.tap() }
    sleep(2)
    shot("sessions-current")
    dump(app, "sessions-current")
    let idle = any(app, beginning: "storefront · cart-focus")
    if !idle.waitForExistence(timeout: 5) { app.swipeUp(); sleep(1) }
    XCTAssertTrue(idle.waitForExistence(timeout: 10))
    // How long a pushed web screen takes to show its content, the second time (the first push
    // after launch may come before the warm web view is ready).
    let content = app.element(containing: "Ready for review in #36")
    idle.tap()
    _ = content.waitForExistence(timeout: 30)
    app.navigationBars.buttons.element(boundBy: 0).tap()
    sleep(4)
    let start = Date()
    idle.tap()
    _ = content.waitForExistence(timeout: 30)
    let took = Date().timeIntervalSince(start)
    // XCUITest sees web content late; the app logs its own time (subsystem com.spencerboucher.pifi, "pool" and "web").
    let a = XCTAttachment(string: String(format: "push to content as XCUITest sees it: %.2f s", took))
    a.name = "tree-timing"
    a.lifetime = .keepAlways
    add(a)
    sleep(3)
  }

  @MainActor
  func test03SessionIdle() throws {
    let app = try launch()
    openIdle(app)
    shot("session-idle")
    dump(app, "session-idle")
    // Model & effort, a web sheet: full width, the bars dimmed above it; the dim closes it.
    let model = any(app, .button, beginning: "Model:")
    if tap(model, "model control", wait: 4) {
      sleep(2)
      shot("model-sheet")
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
      sleep(1)
      shot("model-sheet-closed")
    }
    let field = any(app, beginning: "Message Pi")
    if field.waitForExistence(timeout: 4) {
      field.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).tap()
      sleep(2)
      shot("composer-focused")
      dump(app, "composer-focused")
      app.typeText("Add a test for the escape key and run the whole suite again so we know it holds")
      sleep(1)
      shot("composer-typed")
    }
  }

  @MainActor
  func test05NewSession() throws {
    let app = try launch()
    if tap(app.buttons["New session"], "new session") {
      sleep(5)
      shot("new-session")
      dump(app, "new-session")
    }
  }

  @MainActor
  func test06Attention() throws {
    let app = try launch()
    if tap(app.tabBars.buttons["Attention"], "attention tab") {
      sleep(2)
      shot("attention")
      let row = app.element(containing: "How many times")
      if row.waitForExistence(timeout: 5) {
        row.tap()
        sleep(4)
        shot("attention-item")
      }
    }
  }

  @MainActor
  func test07Board() throws {
    let app = try launch()
    if tap(app.tabBars.buttons["Board"], "board tab") {
      sleep(5)
      shot("board")
      dump(app, "board")
      if tap(app.navigationBars.buttons["View options"], "board view options", wait: 3) {
        sleep(2)
        shot("board-view-options")
        dump(app, "board-view-options")
      }
    }
  }

  @MainActor
  func test08BoardCard() throws {
    let app = try launch()
    if tap(app.tabBars.buttons["Board"], "board tab") {
      sleep(5)
      let card = any(app, beginning: "Retry declined card payments")
      if tap(card, "board card", wait: 4) {
        sleep(3)
        shot("board-card")
        dump(app, "board-card")
      }
    }
  }

  @MainActor
  func test09Ask() throws {
    let app = try launch()
    if tap(app.tabBars.buttons["Ask"], "ask tab") {
      sleep(5)
      shot("ask")
    }
  }

  @MainActor
  func test10More() throws {
    let app = try launch()
    guard tap(app.tabBars.buttons["More"], "more tab") else { return }
    sleep(2)
    shot("more")
    for name in ["Tasks", "Queue", "Automations", "Time", "Settings"] {
      let row = any(app, beginning: name)
      if tap(row, "more \(name)", wait: 4) {
        sleep(4)
        shot("more-\(name.lowercased())")
        if name == "Settings" {
          dump(app, "settings")
          for sub in ["Hosts", "Notifications", "This device", "Sessions", "Projects"] {
            let link = app.webViews.links.matching(NSPredicate(format: "label BEGINSWITH %@", sub)).firstMatch
            if link.exists {
              link.tap()
              sleep(3)
              shot("settings-\(sub.lowercased().replacingOccurrences(of: " ", with: "-"))")
              back(app)
            }
          }
        }
        back(app)
      }
    }
  }
}
