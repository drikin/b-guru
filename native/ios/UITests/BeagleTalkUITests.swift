import XCTest

/// 🐶 ビーグルと話す（オーナー 2026-12-26）。デモの決まった答えで、会話 → 計器 → 下書き → 投稿画面・チャットの入力欄。何も送らない。
final class BeagleTalkUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    private func launch(_ mode: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-mainTabBar", "timeline,chat,dm,neta,jukebox,script", "-beagleTalkMeterOpen", "NO"]
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launchEnvironment["BGURU_DEMO_BEAGLE"] = mode
        app.launchEnvironment["BGURU_DEMO_TAB"] = "beagle"
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name; a.lifetime = .keepAlways
        add(a)
        guard let dir = ProcessInfo.processInfo.environment["BEAGLETALK_SHOT_DIR"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("beagle-\(name).png"))
    }

    private func gone(_ e: XCUIElement, _ t: TimeInterval) -> Bool {
        XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: e)], timeout: t) == .completed
    }

    func testTalkMeterAndDraftToComposer() throws {
        let app = launch("talk")
        let meter = app.buttons["beagle-talk-meter"].firstMatch
        XCTAssertTrue(meter.waitForExistence(timeout: 10), "計器がない")
        meter.tap()
        // 見本の文を入れて送る
        app.buttons["ビーグルに送る"].firstMatch.waitForExistence(timeout: 3)
        let box = app.textViews.allElementsBoundByIndex.first { $0.isHittable && $0.frame.minX < app.windows.firstMatch.frame.width / 2 }
        XCTAssertNotNil(box)
        box!.tap()
        box!.typeText("Hello")
        app.buttons["ビーグルに送る"].firstMatch.tap()
        let stop = app.buttons["止める"].firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 5), "書いている間の「止める」がない")
        sleep(1)
        shot("writing")
        XCTAssertTrue(gone(stop, 20), "終わらない")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '正面の壁'")).firstMatch.exists)
        shot("answered")
        // 投稿の下書き → 投稿画面に入る
        app.buttons["beagle-talk-post"].firstMatch.tap()
        let next = app.buttons["投稿の画面で仕上げる"].firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        XCTAssertTrue(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: next)], timeout: 15) == .completed, "下書きが終わらない")
        shot("draft")
        next.tap()
        XCTAssertTrue(app.navigationBars["新しい投稿"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS '吸音パネル'")).firstMatch.waitForExistence(timeout: 3), "下書きが投稿画面に入っていない")
        shot("compose")
    }

    func testDraftGoesToTheChatBox() throws {
        let app = launch("talk")
        let chat = app.buttons["beagle-talk-chat"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 10))
        chat.tap()
        let put = app.buttons["チャットの入力欄に入れる"].firstMatch
        XCTAssertTrue(put.waitForExistence(timeout: 5))
        XCTAssertTrue(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: put)], timeout: 15) == .completed)
        put.tap()
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS '吸音パネル'")).firstMatch.waitForExistence(timeout: 5), "チャットの入力欄に入っていない")
        shot("chat")
    }

    private func ask(_ app: XCUIApplication, _ text: String) {
        let box = app.textViews.allElementsBoundByIndex.first { $0.isHittable && $0.frame.minX < app.windows.firstMatch.frame.width / 2 }
        box!.tap()
        box!.typeText(text)
        app.buttons["ビーグルに送る"].firstMatch.tap()
    }

    /// 🐾 おまかせ: 計画を見せる → 言葉を外せる → OK → 結果と出どころ → 「これも調べる」。
    func testErrandPlanRunResult() throws {
        let app = launch("talk")
        let paw = app.buttons["beagle-talk-errand"].firstMatch
        XCTAssertTrue(paw.waitForExistence(timeout: 10))
        paw.tap()
        ask(app, "Quiet room")
        let go = app.buttons["この言葉で調べる"].firstMatch
        XCTAssertTrue(go.waitForExistence(timeout: 15), "計画を見せていない")
        XCTAssertTrue(app.textFields.matching(NSPredicate(format: "value == '吸音'")).firstMatch.exists)
        XCTAssertFalse(app.buttons["ビーグルに送る"].firstMatch.exists, "自分の番なのに入力欄が出ている")
        shot("plan")
        go.tap()
        XCTAssertTrue(app.buttons["止める"].firstMatch.waitForExistence(timeout: 5))
        shot("running")
        let more = app.buttons["beagle-errand-more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 40), "結果が出ない")
        XCTAssertTrue(app.staticTexts["たろう さんの投稿"].firstMatch.exists, "出どころがない")
        shot("result")
        more.tap()
        XCTAssertTrue(app.buttons["止める"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["beagle-talk-post"].firstMatch.waitForExistence(timeout: 40), "続きの調べものが終わらない")
        // 外に出す下書きでは、会員の投稿が入っていることを知らせる。
        app.buttons["beagle-talk-prompt"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '会員の投稿をもとに'")).firstMatch.waitForExistence(timeout: 5))
    }

    /// 途中で止めて、続ける・やめる。
    func testErrandPauseAndQuit() throws {
        let app = launch("talk")
        app.buttons["beagle-talk-errand"].firstMatch.waitForExistence(timeout: 10)
        app.buttons["beagle-talk-errand"].firstMatch.tap()
        ask(app, "Quiet room")
        let go = app.buttons["この言葉で調べる"].firstMatch
        XCTAssertTrue(go.waitForExistence(timeout: 15))
        go.tap()
        app.buttons["止める"].firstMatch.tap()
        let on = app.buttons["続ける"].firstMatch
        XCTAssertTrue(on.waitForExistence(timeout: 5))
        shot("paused")
        on.tap()
        XCTAssertTrue(app.buttons["止める"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["止める"].firstMatch.tap()
        XCTAssertTrue(app.buttons["やめる"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["やめる"].firstMatch.tap()
        XCTAssertTrue(app.buttons["ビーグルに送る"].firstMatch.waitForExistence(timeout: 5), "入力欄が戻らない")
        XCTAssertFalse(app.staticTexts["Quiet room"].firstMatch.exists, "やめた目標が残っている")
    }

    /// 答えを作り直してすぐ止めても、前の答えは残る。
    func testRetryStoppedAtOnceKeepsTheAnswer() throws {
        let app = launch("talk")
        let again = app.buttons["言い直して"].firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 10))
        again.tap()
        let stop = app.buttons["止める"].firstMatch
        if stop.waitForExistence(timeout: 2) { stop.tap() }
        XCTAssertTrue(again.waitForExistence(timeout: 20), "答えが無くなった")
    }

    func testSetup() throws {
        let app = launch("setup")
        XCTAssertTrue(app.buttons["beagle-talk-download"].firstMatch.waitForExistence(timeout: 10))
        shot("setup")
    }

    /// デモでない端末・シミュレータには出ない（対応していない）。
    func testNotOfferedWhereUnsupported() throws {
        let app = XCUIApplication()
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launch()
        let more = app.buttons["tab-more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 8))
        more.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS '将棋'")).firstMatch.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS 'ビーグルと話す'")).firstMatch.exists)
    }
}
