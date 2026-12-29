import XCTest

/// ⚑ 通報のシートと ⃠ ブロックの確認（オーナー 2026-12-28「案どおり作って」）。オフラインのデモ、何も送らない。
final class SafetyUITests: XCTestCase {
    private let kenta = "Tamper Kenta"

    override func setUp() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.appearance = .light
    }

    override func tearDown() { XCUIDevice.shared.appearance = .light }

    /// 明るい画面と暗い画面の両方を撮る。
    private func shot(_ name: String) {
        for (mode, suffix) in [(XCUIDevice.Appearance.light, "light"), (.dark, "dark")] {
            XCUIDevice.shared.appearance = mode
            sleep(1)
            let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            a.name = "\(name)-\(suffix)"; a.lifetime = .keepAlways
            add(a)
        }
        XCUIDevice.shared.appearance = .light
    }

    private func launch(_ env: [String: String], _ args: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += args
        app.launchEnvironment["BGURU_DEMO"] = "1"
        for (k, v) in env { app.launchEnvironment[k] = v }
        app.launch()
        return app
    }

    private func text(_ app: XCUIApplication, _ part: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    func testReportAPostThenBlockItsAuthor() {
        let app = launch(["BGURU_DEMO_TAB": "timeline", "BGURU_DEMO_LATEST_REPLIES": "2"])
        let post = text(app, "やり取りが活発になりにくい")
        XCTAssertTrue(post.waitForExistence(timeout: 15))
        post.press(forDuration: 1.2)
        let item = app.buttons["通報…"]
        XCTAssertTrue(item.waitForExistence(timeout: 5), "no 「通報…」 in another member's post menu")
        shot("post-menu")
        item.tap()

        let send = app.buttons["通報を送る"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["管理者だけが見ます。相手には知らせません。"].exists)
        XCTAssertFalse(send.isEnabled, "it can be sent without a reason")
        shot("report")
        app.buttons["report-reason-spam"].tap()
        XCTAssertTrue(app.buttons["report-reason-spam"].isSelected)
        XCTAssertTrue(send.isEnabled)
        shot("report-chosen")
        // キーボードが出ていても、くわしくと「通報を送る」が見える。
        let detail = app.descendants(matching: .any)["report-detail"].firstMatch
        detail.tap()
        detail.typeText("abc")
        shot("report-typing")
        XCTAssertTrue(detail.isHittable, "the box is under the keyboard")
        XCTAssertTrue(send.isHittable, "「通報を送る」 is under the keyboard")
        send.tap()

        XCTAssertTrue(app.staticTexts["通報を送りました"].waitForExistence(timeout: 5))
        shot("report-sent")
        app.buttons["\(kenta) をブロック…"].tap()
        XCTAssertTrue(app.staticTexts["\(kenta) をブロックしますか？"].waitForExistence(timeout: 5))
        XCTAssertTrue(text(app, "相手には知らせません（DM が送れない").exists)
        shot("block-confirm")
        app.buttons["ブロックする"].tap()
        XCTAssertTrue(post.waitForNonExistence(timeout: 5), "the blocked member's post stayed on the timeline")
        XCTAssertFalse(app.buttons["ブロックする"].exists)
    }

    func testBlockAndUnblockFromTheProfile() {
        let app = launch(["BGURU_DEMO_TAB": "timeline", "BGURU_DEMO_LATEST_REPLIES": "2"])
        let author = app.buttons["\(kenta) のプロフィール"].firstMatch
        let name = author.waitForExistence(timeout: 15) ? author : app.staticTexts[kenta].firstMatch
        name.tap()
        let block = app.buttons["profile-block"]
        XCTAssertTrue(block.waitForExistence(timeout: 8))
        shot("profile")
        // 通報はプロフィールのシートの上に出る。
        app.buttons["profile-report"].tap()
        XCTAssertTrue(app.buttons["通報を送る"].waitForExistence(timeout: 5))
        app.buttons["キャンセル"].tap()
        XCTAssertTrue(app.buttons["通報を送る"].waitForNonExistence(timeout: 5))

        block.tap()
        XCTAssertTrue(app.buttons["ブロックする"].waitForExistence(timeout: 5))
        app.buttons["ブロックする"].tap()
        let unblock = app.buttons["unblock"]
        XCTAssertTrue(unblock.waitForExistence(timeout: 5))
        XCTAssertEqual(unblock.label, "ブロック中（外す）")
        shot("profile-blocked")
        app.buttons["閉じる"].firstMatch.tap()

        // 「NG ワード・ミュート・ブロック」に並び、そこで外せる。
        let menu = app.buttons["一覧（ピン留め・ブックマーク・お気に入りの人）と表示の設定"]
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        menu.tap()
        app.buttons["NG ワード・ミュート・ブロック…"].tap()
        let off = app.buttons["\(kenta)さんのブロックを外す"]
        XCTAssertTrue(off.waitForExistence(timeout: 5))
        if !off.isHittable { app.swipeUp() }
        shot("muted-blocked")
        off.tap()
        XCTAssertTrue(off.waitForNonExistence(timeout: 5))
    }

    func testChatMenuOnlyOnOthersMessages() {
        let app = launch(["BGURU_DEMO_TAB": "chat", "BGURU_DEMO_SHOGI": "0"])
        let theirs = text(app, "iPhone 版いい感じ")
        XCTAssertTrue(theirs.waitForExistence(timeout: 15))
        theirs.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["通報…"].waitForExistence(timeout: 5))
        shot("chat-menu")
        app.buttons["通報…"].tap()
        XCTAssertTrue(app.buttons["通報を送る"].waitForExistence(timeout: 5))
        app.buttons["キャンセル"].tap()
        XCTAssertTrue(app.buttons["通報を送る"].waitForNonExistence(timeout: 5))
        text(app, "ありがとうございます！").press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["テキストをコピー"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["通報…"].exists, "my own message can be reported")
    }

    func testReportADMThenBlockAndUnblockThere() {
        let app = launch([:], ["-demoDMThread"])
        let theirs = text(app, "今夜の配信、見に行きます")
        XCTAssertTrue(theirs.waitForExistence(timeout: 15))
        theirs.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["通報…"].waitForExistence(timeout: 5))
        app.buttons["通報…"].tap()
        XCTAssertTrue(text(app, "この 1 通だけが管理者に見えます").waitForExistence(timeout: 5))
        shot("report-dm")
        app.buttons["report-reason-other"].tap()
        app.buttons["通報を送る"].tap()
        XCTAssertTrue(app.buttons["mazzo をブロック…"].waitForExistence(timeout: 5))
        app.buttons["mazzo をブロック…"].tap()
        app.buttons["ブロックする"].tap()
        let unblock = app.buttons["unblock"]
        XCTAssertTrue(unblock.waitForExistence(timeout: 5))
        XCTAssertFalse(theirs.exists)
        shot("dm-blocked")
        unblock.tap()
        XCTAssertTrue(theirs.waitForExistence(timeout: 5), "the conversation did not come back")
    }
}
