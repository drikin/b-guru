import XCTest

/// 🐶 「読んでいない間のまとめ」 at the 「ここから未読」 line, and 🔔/🔕 under a post (オーナー 2026-12-28).
/// Offline demo, nothing sent.
final class CatchupUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name; a.lifetime = .keepAlways
        add(a)
    }

    private func launch(_ env: [String: String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["BGURU_DEMO"] = "1"
        for (k, v) in env { app.launchEnvironment[k] = v }
        app.launch()
        return app
    }

    func testCatchupAtTheUnreadLine() {
        let app = launch(["BGURU_DEMO_TAB": "chat", "BGURU_DEMO_UNREAD": "1"])
        let open = app.buttons["catchup-open"]
        XCTAssertTrue(open.waitForExistence(timeout: 15))
        XCTAssertTrue(open.isHittable, "the card is off screen on opening")
        shot("catchup-offer")
        open.tap()
        let text = app.staticTexts.containing(NSPredicate(format: "label CONTAINS '収録の時間'")).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["AI のまとめです。あなたにだけ見えています。"].isHittable, "the summary runs off the screen")
        shot("catchup-done")
        app.buttons["まとめを閉じる"].tap()
        XCTAssertTrue(text.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["ここから未読"].exists)
    }

    func testNoCatchupForAFewMessages() {
        let app = launch(["BGURU_DEMO_TAB": "chat", "BGURU_DEMO_UNREAD": "1", "BGURU_DEMO_UNREAD_COUNT": "3"])
        XCTAssertTrue(app.staticTexts["ここから未読"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["catchup-open"].exists)
    }

    func testThreadBell() {
        let app = launch(["BGURU_DEMO_TAB": "timeline"])
        let post = app.staticTexts["mazzo"].firstMatch
        XCTAssertTrue(post.waitForExistence(timeout: 15))
        app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH '4'")).firstMatch.tap()
        let bell = app.buttons["thread-mute"]
        XCTAssertTrue(bell.waitForExistence(timeout: 10))
        XCTAssertEqual(bell.label, "返信を知らせる")
        shot("thread-bell")
        bell.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'thread-mute' AND label == '返信を知らせない'")).firstMatch.waitForExistence(timeout: 5))
        shot("thread-muted")
    }
}
