import XCTest

final class LatestRepliesShot: XCTestCase {
    func testShots() {
        for n in ["0", "1", "2"] {
            let app = XCUIApplication()
            app.launchEnvironment["BGURU_DEMO"] = "1"
            app.launchEnvironment["BGURU_DEMO_TAB"] = "timeline"
            app.launchEnvironment["BGURU_DEMO_REPLIES"] = n
            app.launch()
            XCTAssertTrue(app.staticTexts["Tamper Kenta"].waitForExistence(timeout: 15))
            sleep(2)
            let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = "replies\(n)"; a.lifetime = .keepAlways; add(a)
            app.terminate()
        }
    }
}
