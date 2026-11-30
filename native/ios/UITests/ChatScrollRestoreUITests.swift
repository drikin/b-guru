import XCTest

/// チャットの場所: アプリが裏に回って戻ってきても、読んでいた場所のまま（オーナー 2026-11-30「アプリが裏面に回って
/// 戻ってくるとスクロール位置が変なところに行って、前回のスクロール位置がキープされない」）。オフラインのデモ。何も送らない。
final class ChatScrollRestoreUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String: String] = [:]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launchEnvironment["BGURU_DEMO_UNREAD"] = "1"
        app.launchEnvironment["BGURU_DEMO_UNREAD_COUNT"] = "80"
        for (k, v) in extra { app.launchEnvironment[k] = v }
        app.launch()
        return app
    }

    /// The demo's backlog rows on screen: (number, top edge), top first.
    private func visibleRows(_ app: XCUIApplication) -> [(n: Int, y: CGFloat)] {
        let window = app.windows.firstMatch.frame
        let q = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '未読のメッセージ '"))
        var out: [(Int, CGFloat)] = []
        for e in q.allElementsBoundByIndex {
            let f = e.frame
            guard f.minY >= window.minY + 80, f.maxY <= window.maxY - 80, f.height > 0 else { continue }
            let label = e.label
            guard let r = label.range(of: #"未読のメッセージ (\d+) 件目"#, options: .regularExpression) else { continue }
            let digits = label[r].filter(\.isNumber)
            if let n = Int(digits) { out.append((n, f.minY)) }
        }
        return out.sorted { $0.1 < $1.1 }
    }

    /// The chat's scroll view (on the iPad the timeline's is beside it).
    private func chatList(_ app: XCUIApplication) -> XCUIElement? {
        let row = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '未読のメッセージ '")).firstMatch
        guard row.waitForExistence(timeout: 5) else { return nil }
        let x = row.frame.midX
        return app.scrollViews.allElementsBoundByIndex.first { $0.frame.minX <= x && x <= $0.frame.maxX && $0.frame.height > 300 }
    }

    private func jumpButton(_ app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS '最新へ移動'")).firstMatch
    }

    private func toNewest(_ app: XCUIApplication) {
        let jump = jumpButton(app)
        if jump.exists { jump.tap(); sleep(2) }
    }

    private func newestVisible(_ app: XCUIApplication) -> Bool {
        let last = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '未読のメッセージ 80 件目'")).firstMatch
        return last.exists && last.isHittable
    }

    private func toBackgroundAndBack(_ app: XCUIApplication, seconds: UInt32 = 4) {
        XCUIDevice.shared.press(.home)
        sleep(seconds)
        app.activate()
        sleep(3) // settle (the follow-up scrolls run within ~1 s)
    }

    private func shot(_ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["CHATSCROLL_SHOT_DIR"] else { return }
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("chatscroll-\(name).png"))
    }

    /// Reading further up: the same messages are on screen after coming back.
    func testKeepsPlaceWhenReadingUp() throws {
        let app = launch()
        sleep(10) // the unread line, then the late message (8 s)
        // Up from wherever it opened to somewhere in the middle.
        guard let list = chatList(app) else { return XCTFail("no list") }
        toNewest(app)
        list.swipeDown(velocity: .slow)
        sleep(2)
        let before = visibleRows(app)
        guard let top = before.first else { return XCTFail("no rows on screen") }
        shot("readingup-before")
        print("[chatscroll] before: \(before.map(\.n))")

        toBackgroundAndBack(app)
        let after = visibleRows(app)
        shot("readingup-after")
        print("[chatscroll] after: \(after.map(\.n))")
        guard let first = after.first else { return XCTFail("no rows on screen after coming back") }
        XCTAssertLessThanOrEqual(abs(first.n - top.n), 1, "the list moved: \(before.map(\.n)) → \(after.map(\.n))")
        // And not shifted on screen by more than a row.
        if let same = after.first(where: { $0.n == top.n }) {
            XCTAssertLessThan(abs(same.y - top.y), 60, "row \(top.n) moved from y \(top.y) to \(same.y)")
        }
    }

    /// At the newest: still at the newest after coming back (the last message on screen).
    func testStaysAtBottom() throws {
        let app = launch(["BGURU_DEMO_UNREAD_COUNT": "80"])
        sleep(10)
        toNewest(app)
        XCTAssertTrue(newestVisible(app), "not at the newest before going away")
        shot("bottom-before")
        for i in 0..<2 {
            toBackgroundAndBack(app)
            shot("bottom-after\(i)")
            XCTAssertTrue(newestVisible(app), "not at the newest after coming back (\(i + 1))")
            XCTAssertFalse(jumpButton(app).exists, "「最新へ」 shows after coming back (\(i + 1))")
        }
    }

    /// Reading up, then away twice (the second return must not undo the first).
    func testKeepsPlaceTwice() throws {
        let app = launch()
        sleep(10)
        guard let list = chatList(app) else { return XCTFail("no list") }
        toNewest(app)
        list.swipeDown(velocity: .slow)
        sleep(1)
        list.swipeDown(velocity: .slow)
        sleep(2)
        guard let top = visibleRows(app).first else { return XCTFail("no rows on screen") }
        for i in 0..<2 {
            toBackgroundAndBack(app, seconds: 3)
            let after = visibleRows(app)
            print("[chatscroll] twice \(i): \(top.n) → \(after.map(\.n))")
            guard let first = after.first else { return XCTFail("no rows after coming back (\(i + 1))") }
            XCTAssertLessThanOrEqual(abs(first.n - top.n), 1, "moved on return \(i + 1): \(top.n) → \(after.map(\.n))")
        }
    }

    /// Messages came in while away, reading further up: stays where it was (「↓ 新着」 instead of moving).
    func testKeepsPlaceWhenMessagesCameWhileAway() throws {
        let app = launch(["BGURU_DEMO_AWAY_MESSAGES": "5"])
        sleep(10)
        guard let list = chatList(app) else { return XCTFail("no list") }
        toNewest(app)
        list.swipeDown(velocity: .slow)
        sleep(2)
        guard let top = visibleRows(app).first else { return XCTFail("no rows on screen") }
        toBackgroundAndBack(app)
        let after = visibleRows(app)
        shot("away-readingup-after")
        print("[chatscroll] away reading up: \(top.n) → \(after.map(\.n))")
        guard let first = after.first else { return XCTFail("no backlog rows on screen after coming back") }
        XCTAssertLessThanOrEqual(abs(first.n - top.n), 1, "moved: \(top.n) → \(after.map(\.n))")
    }

    /// Messages came in while away, at the newest: the new ones are on screen (from the unread line or the bottom).
    func testShowsWhatCameWhileAwayFromBottom() throws {
        let app = launch(["BGURU_DEMO_AWAY_MESSAGES": "3"])
        sleep(10)
        toNewest(app)
        XCTAssertTrue(newestVisible(app), "not at the newest before going away")
        toBackgroundAndBack(app)
        shot("away-bottom-after")
        let fresh = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '裏にいる間の新着 1 件目'")).firstMatch
        XCTAssertTrue(fresh.exists && fresh.isHittable, "the first message that came while away is not on screen")
    }
}
