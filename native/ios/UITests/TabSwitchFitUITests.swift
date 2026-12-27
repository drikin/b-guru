import XCTest

/// iPhone: the switch in the title bar never runs under the buttons on its two sides, on any page and in either
/// arrangement — every tab in it, and 「⋯」, can be tapped (オーナー 2026-12-26「タブがあふれて操作できない」: 📰 was
/// under 🔇 and 「⋯」 under the chat's menu). Offline demo, nothing sent.
final class TabSwitchFitUITests: XCTestCase {
    private static let names = ["timeline": "タイムライン", "chat": "チャット", "dm": "DM", "neta": "ネタ帳", "jukebox": "プレイヤー",
                                "script": "台本", "room": "部室", "shogi": "将棋", "game": "ゲーム", "offkai": "オフ会",
                                "watch": "みんなで見る", "beagle": "ビーグルと話す"]

    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    override func setUpWithError() throws {
        continueAfterFailure = true
        XCUIDevice.shared.orientation = .portrait
    }

    private func launch(tabs: String, open: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-mainTabBar", tabs, "-ipadTimelineWidth", "300"]
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launchEnvironment["BGURU_DEMO_ROOM"] = "1"
        app.launchEnvironment["BGURU_DEMO_JUKEBOX"] = "1"
        app.launchEnvironment["BGURU_DEMO_ALL_TABS"] = "1" // 📝 and 📜 as well: without them the switch is short enough
        app.launchEnvironment["BGURU_DEMO_TAB"] = open
        app.launch()
        return app
    }

    private func check(tabs: String, open: String) {
        let app = launch(tabs: tabs, open: open)
        // iPad: the left column at its narrowest (300 points), the chat beside it.
        let width = isPad ? 300 : app.windows.firstMatch.frame.width
        func onScreen(_ e: XCUIElement) -> Bool { e.exists && e.frame.midX > 0 && e.frame.midX < width }
        let more = app.buttons.matching(identifier: "tab-more")
        XCTAssertTrue(more.firstMatch.waitForExistence(timeout: 10), "no 「⋯」")
        sleep(2)
        // The pages are side by side: only the one on screen counts.
        let bars = app.navigationBars.allElementsBoundByIndex.filter(onScreen)
        XCTAssertEqual(bars.count, 1, "\(open): one title bar on screen")
        guard let bar = bars.first else { return }
        let buttons = bar.buttons.allElementsBoundByIndex.filter(onScreen)
        let labels = Set(Self.names.values)
        let inSwitch = buttons.filter { $0.identifier == "tab-more" || labels.contains($0.label) }
        // 「🔈 読み上げ」 is a toggle; the menu's inner button repeats its frame.
        let toggles = bar.switches.allElementsBoundByIndex.filter(onScreen)
        let sides = (buttons + toggles).filter { b in !inSwitch.contains { $0.frame.insetBy(dx: -1, dy: -1).contains(b.frame) } }
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = "\(open)-\(tabs)"; a.lifetime = .keepAlways
        add(a)
        print("FIT \(open) switch:", inSwitch.map { "\($0.label) \($0.frame)" }, "sides:", sides.map { "\($0.label) \($0.frame)" })
        XCTAssertGreaterThanOrEqual(inSwitch.count, 4, "\(open): too few tabs in the switch")
        for t in inSwitch {
            XCTAssertGreaterThanOrEqual(t.frame.minX, 0)
            XCTAssertLessThanOrEqual(t.frame.maxX, width)
            XCTAssertGreaterThanOrEqual(t.frame.width, 32, "\(open): \(t.label) is too narrow to tap")
            XCTAssertTrue(t.isHittable, "\(open): \(t.label) cannot be tapped")
            for s in sides {
                XCTAssertFalse(t.frame.insetBy(dx: 1, dy: 0).intersects(s.frame), "\(open): \(t.label) \(t.frame) is under \(s.label) \(s.frame)")
            }
        }
    }

    private let six = "timeline,chat,dm,neta,jukebox,script"

    func testChat() throws { if isPad { throw XCTSkip("the chat is the iPad's right column") }; check(tabs: six, open: "chat") }
    func testTimeline() { check(tabs: six, open: "timeline") }
    func testDM() { check(tabs: six, open: "dm") }
    func testNeta() { check(tabs: six, open: "neta") }
    func testShogiUnderMore() { check(tabs: six, open: "shogi") }
    func testOtherArrangement() { check(tabs: "timeline,chat,beagle,shogi,room,game", open: isPad ? "timeline" : "chat") }
}
