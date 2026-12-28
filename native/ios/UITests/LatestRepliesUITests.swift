import XCTest

/// The newest two replies under a post in the timeline list (オーナー 2026-12-28), and a tap on them opens the thread.
/// Offline demo, nothing sent.
final class LatestRepliesUITests: XCTestCase {
    func testRepliesUnderThePostOpenTheThread() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launchEnvironment["BGURU_DEMO_TAB"] = "timeline"
        app.launchEnvironment["BGURU_DEMO_REPLIES"] = "2"
        app.launch()
        let reply = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '返信が付いてるのに気づかない'")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = "latest-replies"; a.lifetime = .keepAlways; add(a)
        reply.tap()
        XCTAssertTrue(app.staticTexts["Tamper Kenta さんの投稿"].waitForExistence(timeout: 10), "a tap on a reply did not open the thread")
    }
}
