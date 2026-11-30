import XCTest

/// Locking on background and on idle.
final class LifecycleTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func testBackgroundLocks() {
        let app = XCUIApplication()
        app.launch()
        unlockOrCreate(app)

        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 3)
        app.activate()
        XCTAssertTrue(app.staticTexts["Moth is locked"].waitForExistence(timeout: 30), "locked after the background")
        XCTAssertFalse(app.navigationBars["Moth"].exists, "wallet not shown")
    }

    /// The idle watcher checks every 20 seconds, so a 1-minute lock starts within about 80 seconds.
    func testAutoLockAfterOneMinute() {
        let app = XCUIApplication()
        app.launch()
        unlockOrCreate(app)

        app.tabBars.buttons["Settings"].tap()
        let autoLock = reveal(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Auto-lock'")).firstMatch, in: app)
        choose(app.buttons["After 1 minute"], fromMenu: autoLock)
        app.tabBars.buttons["Wallet"].tap()

        // The idle check runs every 20 s, so a one-minute lock starts 60–80 s after the last tap, and
        // locking takes more (about 13 s on a local simulator, which showed it at 93 s). A two-minute
        // lock would show at about 133 s at the earliest, so the bound sits between the two.
        let started = Date()
        XCTAssertTrue(app.staticTexts["Moth is locked"].waitForExistence(timeout: 120), "auto-locked within 120 s of idling")
        let elapsed = Date().timeIntervalSince(started)
        XCTAssertGreaterThan(elapsed, 50, "not before the minute was up (locked after \(Int(elapsed)) s)")
    }
}
