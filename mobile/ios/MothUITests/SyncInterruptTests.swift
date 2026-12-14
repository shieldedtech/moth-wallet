import XCTest

/// Surviving a kill in the middle of the first sync. A class of its own, so it runs on a fresh
/// install: a wallet that has synced before restores from its cache and is done almost at once.
final class SyncInterruptTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func testKilledMidSyncRecovers() {
        let app = XCUIApplication()
        app.launch()
        unlockOrCreate(app)
        // Sync starts on unlock. Registering is disabled until it finishes, so kill the app while
        // it still is. A tap on the home screen has been lost on CI while it redrew for the first
        // sync's progress, so tap again if the Register screen did not open.
        let register = app.buttons["Register NIGHT for DUST"]
        tap(app.buttons["Generate DUST from NIGHT"], until: register)
        XCTAssertFalse(register.isEnabled, "killed before the first sync finished")
        app.terminate()

        app.launch()
        unlockOrCreate(app)
        tap(app.buttons["Generate DUST from NIGHT"], until: register)
        XCTAssertTrue(register.waitForEnabled(timeout: 180), "synced after relaunch")
    }
}
