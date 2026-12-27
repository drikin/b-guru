import XCTest

/// ルーム・☗・🎮・🍻・📺 はタイムラインと並ぶタブ（オーナー 2026-12-06）。「⋯」から開き、iPad では左の列に出て
/// チャットは右に残る。チャットの将棋カードからも将棋のタブが開く。オフラインのデモ。何も送らない。
final class FeatureTabsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait // an earlier test may have left it sideways
    }

    /// `defaultTabs`: start from the first arrangement whatever an earlier run saved (the argument domain wins).
    private func launch(defaultTabs: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        if defaultTabs { app.launchArguments += ["-mainTabBar", "timeline,chat,dm,neta,jukebox,script"] }
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launchEnvironment["BGURU_DEMO_ROOM"] = "1"
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["FEATURETABS_SHOT_DIR"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation
            .write(to: URL(fileURLWithPath: dir).appendingPathComponent("featuretabs-\(name).png"))
    }

    private func openFromMore(_ app: XCUIApplication, _ label: String) {
        let more = app.buttons["tab-more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 8), "no 「⋯」")
        more.tap()
        let item = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 3), "\(label) is not under 「⋯」")
        item.tap()
        sleep(2)
    }

    /// Polls `cond` every 0.3 s until it holds or `seconds` pass.
    private func waitUntil(_ seconds: TimeInterval, _ cond: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if cond() { return true }
            usleep(300_000)
        }
        return cond()
    }

    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    func testShogiTabFromMoreKeepsChatBeside() throws {
        let app = launch()
        openFromMore(app, "将棋")
        shot("shogi")
        // The ☗ page's lobby (not the ☗ card in the chat beside it: the left half on the iPad).
        let width = app.windows.firstMatch.frame.width
        func lobbyShown() -> Bool {
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS '対局中'")).allElementsBoundByIndex
                .contains { $0.isHittable && (!isPad || $0.frame.midX < width / 2) }
        }
        var waited = 0
        while !lobbyShown(), waited < 5 { sleep(1); waited += 1 }
        XCTAssertTrue(lobbyShown(), "the ☗ page did not show")
        if isPad {
            // The chat stays on the right.
            XCTAssertTrue(app.textViews.firstMatch.exists, "the chat's message box is gone on the iPad")
        }
        // Back to the timeline from the switch.
        app.buttons["タイムライン"].firstMatch.tap()
        sleep(2)
        XCTAssertFalse(lobbyShown(), "the ☗ page is still shown after 📰")
    }

    func testRoomTabEnterAndLeave() throws {
        let app = launch()
        openFromMore(app, "部室")
        let door = app.buttons["部室に入る"].firstMatch
        XCTAssertTrue(door.waitForExistence(timeout: 5), "no door on the 🏠 page")
        door.tap()
        let leave = app.buttons["部室を出る"].firstMatch
        XCTAssertTrue(leave.waitForExistence(timeout: 5), "not in the room after the door")
        shot("room")
        // Another tab and back: still in the room (the voice goes on).
        app.buttons["タイムライン"].firstMatch.tap()
        sleep(1)
        openFromMore(app, "部室")
        XCTAssertTrue(leave.waitForExistence(timeout: 3), "left the room when the tab changed")
        leave.tap()
        XCTAssertTrue(door.waitForExistence(timeout: 5), "「出る」 did not leave the room")
    }

    /// A ☗ card in the chat (「盤を開く」) brings the ☗ tab up.
    func testChatShogiCardOpensShogiTab() throws {
        guard isPad else { throw XCTSkip("the iPad shows the chat beside the timeline from the start") }
        let app = launch()
        let card = app.buttons.matching(NSPredicate(format: "label CONTAINS '盤を開く'")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 8), "no ☗ card in the demo chat")
        // The card reads as one element: tap its 「盤を開く」 at the right end.
        card.coordinate(withNormalizedOffset: CGVector(dx: card.frame.width > 300 ? 0.9 : 0.5, dy: 0.5)).tap()
        // Wait for the tab to land (the pager settles over a few hundred ms): one read after a fixed sleep failed
        // once (2026-12-06, 「ほかのタブ」).
        let more = app.buttons["tab-more"].firstMatch
        XCTAssertTrue(waitUntil(8) { more.label.contains("将棋") }, "the ☗ tab is not the one open (\(more.label))")
        shot("shogi-from-card")
    }

    /// iPad landscape (a short left column): the game's top row (‹ ロビーへ, ⋯) stays below the switch, not under it
    /// (0.3.16 on the owner's iPad: 「上の方のメニューが切れてる」, 2026-12-07). The same for 🎮's ⤢.
    func testFeatureTopRowBelowTheSwitchInLandscape() throws {
        guard isPad else { throw XCTSkip("the iPad's left column") }
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        let app = launch()
        sleep(2)
        let card = app.buttons.matching(NSPredicate(format: "label CONTAINS '盤を開く'")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 8), "no ☗ card in the demo chat")
        card.coordinate(withNormalizedOffset: CGVector(dx: card.frame.width > 300 ? 0.9 : 0.5, dy: 0.5)).tap()
        sleep(3)
        shot("landscape-shogi")
        let more = app.buttons["tab-more"].firstMatch
        let lobby = app.buttons["ロビーへ"].firstMatch
        XCTAssertTrue(lobby.waitForExistence(timeout: 5), "no game on the ☗ tab")
        XCTAssertGreaterThanOrEqual(lobby.frame.minY, more.frame.maxY, "☗'s top row is under the switch (\(lobby.frame) / \(more.frame))")
        XCTAssertTrue(lobby.isHittable, "☗'s ‹ cannot be tapped")
        openFromMore(app, "ゲーム")
        shot("landscape-game")
        // The game reads as one element (its ⤢ inside it).
        let game = app.descendants(matching: .any)["ゲーム（散財ダッシュ）"].firstMatch
        XCTAssertTrue(game.waitForExistence(timeout: 8), "no game on the 🎮 tab")
        XCTAssertGreaterThanOrEqual(game.frame.minY, more.frame.maxY, "🎮's top is under the switch (\(game.frame))")
    }

    func testArrangeMovesShogiIntoTheSwitch() throws {
        let app = launch(defaultTabs: false)
        let more = app.buttons["tab-more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 8))
        more.tap()
        app.buttons.matching(NSPredicate(format: "label CONTAINS 'タブを並べ替え'")).firstMatch.tap()
        let add = app.buttons["将棋 を上に出す"].firstMatch
        // A run that failed half way left ☗ in the switch (the simulator keeps the setting): start from the first one.
        if !add.waitForExistence(timeout: 3) {
            app.buttons["最初の並びに戻す"].firstMatch.tap()
        }
        XCTAssertTrue(add.waitForExistence(timeout: 3), "no 将棋 in the arrange sheet")
        add.tap()
        shot("arrange")
        app.buttons["完了"].firstMatch.tap()
        sleep(1)
        let shogi = app.buttons["将棋"].firstMatch
        XCTAssertTrue(shogi.waitForExistence(timeout: 3), "☗ is not in the switch after arranging")
        // Put it back as it was (the simulator keeps the setting).
        more.tap()
        app.buttons.matching(NSPredicate(format: "label CONTAINS 'タブを並べ替え'")).firstMatch.tap()
        // iPhone: below the fold of the sheet.
        let reset = app.buttons["最初の並びに戻す"].firstMatch
        for _ in 0..<4 where !(reset.exists && reset.isHittable) { app.swipeUp() }
        reset.tap()
        app.buttons["完了"].firstMatch.tap()
    }
}
