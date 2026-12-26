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

    /// 🔎 は、送る前に言葉を見せる。「調べずに答える」なら外へ何も送らずに答える。
    func testSearchShowsTheWordFirst() throws {
        let app = launch("talk")
        let look = app.buttons["調べてから答える"].firstMatch
        XCTAssertTrue(look.waitForExistence(timeout: 10))
        look.tap()
        let box = app.textViews.allElementsBoundByIndex.first { $0.isHittable && $0.frame.minX < app.windows.firstMatch.frame.width / 2 }
        box!.tap()
        box!.typeText("Hello")
        app.buttons["ビーグルに送る"].firstMatch.tap()
        let word = app.textFields["beagle-talk-search-word"].firstMatch
        XCTAssertTrue(word.waitForExistence(timeout: 10), "調べる言葉を見せていない")
        XCTAssertEqual(word.value as? String, "吸音")
        shot("search")
        app.buttons["調べずに答える"].firstMatch.tap()
        XCTAssertTrue(gone(app.buttons["止める"].firstMatch, 20))
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '調べました'")).firstMatch.exists)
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
