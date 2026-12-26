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
        // 話して頼む → 下書きのカード → 直す → 押すと投稿
        ask(app, "投稿して")
        let send = app.buttons["beagle-act-send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 20), "「投稿して」で下書きが出ない")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '会員みんなに見えます'")).firstMatch.exists, "誰が見るかを出していない")
        shot("draft")
        ask(app, "もっと短くして")
        let short = app.descendants(matching: .any).matching(NSPredicate(format: "value == '週末に吸音パネルを貼る。'")).firstMatch
        XCTAssertTrue(short.waitForExistence(timeout: 15), "直した下書きになっていない")
        XCTAssertEqual(app.buttons.matching(identifier: "beagle-act-send").count, 1, "前の下書きが残っている")
        XCTAssertFalse(app.staticTexts["投稿しました"].exists, "押す前に投稿している")
        ask(app, "チャットにも送って")
        XCTAssertTrue(app.buttons["チャットに送る"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["投稿する"].firstMatch.exists, "頼んでいないのに、投稿の下書きが消えた")
        app.buttons.matching(NSPredicate(format: "label == 'やめる'")).allElementsBoundByIndex.last!.tap()
        ask(app, "投稿できた？")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'まだだわん'")).firstMatch.waitForExistence(timeout: 5), "送っていないのに、そう答えていない")
        send.tap()
        XCTAssertTrue(app.staticTexts["投稿しました"].firstMatch.waitForExistence(timeout: 5))
        shot("posted")
    }

    /// 投稿画面で写真や部活を付ける道と、やめる道。
    func testDraftToComposerAndDrop() throws {
        let app = launch("talk")
        app.buttons["beagle-talk-post"].firstMatch.waitForExistence(timeout: 10)
        app.buttons["beagle-talk-post"].firstMatch.tap()
        let more = app.buttons["写真・部活を付ける"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 20))
        more.tap()
        XCTAssertTrue(app.navigationBars["新しい投稿"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS '吸音パネル'")).firstMatch.waitForExistence(timeout: 3), "下書きが投稿画面に入っていない")
        app.buttons["キャンセル"].firstMatch.tap()
        let drop = app.buttons["やめる"].firstMatch
        XCTAssertTrue(drop.waitForExistence(timeout: 5))
        drop.tap()
        XCTAssertTrue(gone(app.buttons["beagle-act-send"].firstMatch, 5))
    }

    func testDraftGoesToTheChat() throws {
        let app = launch("talk")
        let chat = app.buttons["beagle-talk-chat"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 10))
        chat.tap()
        let send = app.buttons["beagle-act-send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 20))
        send.tap()
        XCTAssertTrue(app.staticTexts["チャットに送りました"].firstMatch.waitForExistence(timeout: 5))
        shot("chat")
    }

    /// 💬 チャットで @ビーグル と呼ぶと、この端末のビーグルが答える。
    func testAnswersTheChatCall() throws {
        let app = XCUIApplication()
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launchEnvironment["BGURU_DEMO_BEAGLE"] = "talk"
        app.launch()
        let box = app.textViews.allElementsBoundByIndex.last { $0.isHittable }
        XCTAssertNotNil(box)
        box!.tap()
        box!.typeText("@ビーグル 17 x 23?")
        app.buttons["送信"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '端末のビーグルだわん'")).firstMatch.waitForExistence(timeout: 12), "端末のビーグルが答えていない")
        shot("chatcall")
    }

    /// チャットで呼んだ直後に、ビーグルのタブで送っても落ちず、両方に答えが出る（2026-12-26 のレビュー: 落ちる作りだった）。
    func testTalkWhileAnsweringTheChat() throws {
        let app = launch("talk")
        guard app.windows.firstMatch.frame.width > 700 else { throw XCTSkip("左右に並ぶ iPad だけ") }
        XCTAssertTrue(app.buttons["beagle-talk-meter"].firstMatch.waitForExistence(timeout: 10))
        let boxes = app.textViews.allElementsBoundByIndex.filter { $0.isHittable }.sorted { $0.frame.minX < $1.frame.minX }
        XCTAssertGreaterThanOrEqual(boxes.count, 2)
        boxes.first!.tap(); boxes.first!.typeText("Hello")
        boxes.last!.tap(); boxes.last!.typeText("@ビーグル slow")
        app.buttons["送信"].firstMatch.tap()
        app.buttons["ビーグルに送る"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '端末のビーグルだわん'")).firstMatch.waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'いい案だわん'")).firstMatch.waitForExistence(timeout: 20), "タブの答えが出ない")
        XCTAssertEqual(app.state, .runningForeground)
    }

    /// 新しい相談にしても、覚えていることが残る（見て直せる）。
    func testNotesAreKeptForTheNextTalk() throws {
        let app = launch("talk")
        let menu = app.buttons["ビーグルとの相談のメニュー"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        menu.tap()
        app.buttons["新しい相談を始める"].firstMatch.tap()
        app.alerts.buttons["始める"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["なんでも相談してわん"].firstMatch.waitForExistence(timeout: 5))
        sleep(3)
        menu.tap()
        app.buttons["ビーグルが覚えていること…"].firstMatch.tap()
        XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value CONTAINS '静かな部屋を作りたい'")).firstMatch.waitForExistence(timeout: 5), "覚えていない")
        shot("notes")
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
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '会員の投稿をもとに'")).firstMatch.waitForExistence(timeout: 25))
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
