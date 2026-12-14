import XCTest

/// Walks the paths that handle the recovery phrase in an unfunded wallet: create and back up, a
/// first sync, a DUST registration (with no NIGHT it stops before anything is proved), deriving
/// the Cardano address, showing the phrase again, a rejected and a successful import, and a
/// relaunch. Paths that need funds, and so send keys to the prover, are not walked.
/// scripts/ui-test.sh then searches the system log, a debug-level log stream and the app's files
/// for the phrase, its seed and its entropy (see scripts/phrase-scan.py), and fails the run if
/// any holds them.
///
/// The phrase is written to $MOTH_CONTROL/phrase for that scan; the script deletes it afterwards.
/// XCTest echoes the first words it types into the test output, so the wallet is one created for
/// this run and never funded.
final class RecoveryPhraseLeakTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func testPhrasePathsForScan() throws {
        let dir = try XCTUnwrap(ProcessInfo.processInfo.environment["MOTH_CONTROL"], "run through scripts/ui-test.sh")
        let app = XCUIApplication()
        app.launch()

        // Create and back up, reading the phrase off the screen. Each word follows its number.
        let create = app.buttons["Create a new wallet"]
        XCTAssertTrue(create.waitForExistence(timeout: firstScreenTimeout), "welcome screen")
        create.tap()
        XCTAssertTrue(app.staticTexts["Your recovery phrase"].waitForExistence(timeout: 60), "backup screen")
        let labels = app.staticTexts.allElementsBoundByIndex.map(\.label)
        let words = (1...24).compactMap { n in labels.firstIndex(of: "\(n)").flatMap { $0 + 1 < labels.count ? labels[$0 + 1] : nil } }
        XCTAssertEqual(words.count, 24, "read all 24 words")
        XCTAssertTrue(words.allSatisfy { $0.range(of: "^[a-z]+$", options: .regularExpression) != nil }, "words look like BIP-39 words")
        let phrase = words.joined(separator: " ")
        try phrase.write(to: URL(fileURLWithPath: dir).appendingPathComponent("phrase"), atomically: true, encoding: .utf8)
        app.switches.firstMatch.switches.firstMatch.tap()
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.navigationBars["Moth"].waitForExistence(timeout: 120), "unlocked")

        // Use the keys: sync, then ask to register for DUST, which stops early with no NIGHT.
        app.buttons["Generate DUST from NIGHT"].tap()
        let register = app.buttons["Register NIGHT for DUST"]
        XCTAssertTrue(register.waitForEnabled(timeout: 180), "synced")
        register.tap()
        XCTAssertTrue(app.staticTexts["This account has no NIGHT to register."].waitForExistence(timeout: 60), "registration answered")
        app.alerts.buttons["OK"].tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Derive the Cardano address, which hands the phrase to the engine's Cardano code.
        tap(app.buttons["Receive"], until: app.buttons["Cardano"])
        app.buttons["Cardano"].tap()
        let cardano = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'addr_test1q'")).firstMatch
        XCTAssertTrue(cardano.waitForExistence(timeout: 60), "Cardano address derived")
        app.buttons["Done"].tap()

        // Show the phrase again.
        app.tabBars.buttons["Settings"].tap()
        app.buttons["Show recovery phrase"].tap()
        XCTAssertTrue(app.staticTexts["24"].waitForExistence(timeout: 30), "phrase shown again")
        app.buttons["Done"].tap()

        // Import a phrase that fails its checksum: the rejection must not write the words anywhere.
        let restoreSheet = app.navigationBars["Restore"]
        let failed = app.alerts["Something went wrong"]
        var swapped = words
        swapped.swapAt(0, 1)
        importPhrase(swapped.joined(separator: " "), in: app)
        XCTAssertTrue(failed.waitForExistence(timeout: 30), "bad phrase rejected")
        failed.buttons.firstMatch.tap()
        // Today a rejected import also closes its sheet, losing the typed words, which may change.
        // Either way is fine here: what matters is that the next import starts from an empty sheet,
        // which importPhrase checks.
        if restoreSheet.waitForExistence(timeout: 2) { restoreSheet.buttons["Cancel"].tap() }
        XCTAssertTrue(restoreSheet.waitForNonExistence(timeout: 10), "import sheet closed")

        // Then the real one, which encrypts and stores a new keystore for the scan to read. Restore
        // never rejects a phrase that is already on the phone; it adds it as the next account.
        importPhrase(phrase, in: app)
        XCTAssertTrue(restoreSheet.waitForNonExistence(timeout: 120), "the real phrase imported")
        XCTAssertFalse(failed.exists, "the real phrase imported without an error")
        let restored = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'account-2'")).firstMatch
        XCTAssertTrue(restored.waitForExistence(timeout: 120), "the restored account is open")

        app.terminate()
        app.launch()
        unlockOrCreate(app)
    }

    /// Opens Settings → Import, checks the sheet starts empty, and submits `phrase`.
    private func importPhrase(_ phrase: String, in app: XCUIApplication) {
        app.tabBars.buttons["Settings"].tap()
        reveal(app.buttons["Import a recovery phrase"], in: app).tap()
        let editor = app.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 10), "import sheet")
        // Not XCTAssertEqual: on failure that prints the editor's text, the phrase, into the CI log.
        XCTAssertTrue((editor.value as? String ?? "").isEmpty, "the import sheet starts empty")
        editor.tap()
        editor.typeText(phrase)
        app.navigationBars["Restore"].buttons["Restore"].tap()
    }
}
