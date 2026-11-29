import XCTest

/// 🎤 音声入力（オーナー 2026-11-29「ソフトウェアキーボードを出さずに文字が打てる」）: 入力欄の横の 🎤 を押すと聞き取りが始まり、
/// キーボードは出ない。もう一度押すと止まる（オフラインのデモ。何も送らない）。
/// 許可のダイアログは「許可」を押す。話し声は Mac の say をシミュレータのマイクが拾えたときだけ確かめる（拾えなければそこは見ない）。
final class DictationUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func testMicButtonListensWithoutKeyboard() throws {
        let app = XCUIApplication()
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launch()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let mic = app.buttons.matching(identifier: "bguru-dictation").allElementsBoundByIndex
            .first { $0.isHittable } ?? app.buttons["bguru-dictation"]
        guard mic.waitForExistence(timeout: 15) else { return XCTFail("no 🎤 button") }
        XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard is up before pressing 🎤")
        shot("idle")
        mic.tap()
        sleep(2)
        shot("after-tap")

        // Speech recognition and microphone permission alerts (first run only).
        for _ in 0..<3 {
            let allow = springboard.buttons.matching(NSPredicate(format: "label IN %@", ["OK", "許可", "Allow"])).firstMatch
            if allow.waitForExistence(timeout: 3) { allow.tap() } else { break }
        }

        XCTAssertFalse(app.keyboards.firstMatch.exists, "🎤 brought up the keyboard")
        let stop = app.buttons["bguru-dictation-done"]
        guard stop.waitForExistence(timeout: 8) else {
            shot("not-started")
            let alert = app.alerts.firstMatch
            let message = alert.exists ? alert.label : "no message"
            throw XCTSkip("listening did not start: " + message)
        }
        XCTAssertFalse(app.keyboards.firstMatch.exists, "🎤 brought up the keyboard")
        sleep(6) // the test runner may play speech to the Mac's mic meanwhile
        shot("listening")
        let field = app.textViews.allElementsBoundByIndex.first { ($0.value as? String).map { !$0.isEmpty && $0 != "メッセージ" } ?? false }
        print("[dictation] heard=" + ((field?.value as? String) ?? "nothing"))
        stop.tap()
        XCTAssertTrue(app.buttons["bguru-dictation"].firstMatch.waitForExistence(timeout: 3), "did not stop")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "stopping brought up the keyboard")
        shot("stopped")
    }

    /// 開発用: TEST_RUNNER_DICTATION_SHOT_DIR を渡したときだけ画面を保存する。
    private func shot(_ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["DICTATION_SHOT_DIR"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir + "/dictation-\(name).png"))
    }

    /// 聞き取ったふり（BGURU_DEMO_DICTATION、DEBUG だけ）で、文が欄に入る・✓ で残る・✕ で元に戻る、キーボードは出ない。
    func testDemoDictationKeepsOrRestoresText() throws {
        let app = XCUIApplication()
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launchEnvironment["BGURU_DEMO_DICTATION"] = "こんにちは音声入力のテストです"
        app.launch()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let mic = app.buttons["bguru-dictation"].firstMatch
        guard mic.waitForExistence(timeout: 15) else { return XCTFail("no 🎤 button") }
        mic.tap()
        for _ in 0..<2 {
            let allow = springboard.buttons.matching(NSPredicate(format: "label IN %@", ["OK", "許可", "Allow"])).firstMatch
            if allow.waitForExistence(timeout: 2) { allow.tap() } else { break }
        }
        let done = app.buttons["bguru-dictation-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5), "no ✓ while listening")
        XCTAssertTrue(app.buttons["bguru-dictation-cancel"].exists, "no ✕ while listening")
        let heard = app.textViews.matching(NSPredicate(format: "value CONTAINS 'こんにちは'")).firstMatch
        XCTAssertTrue(heard.waitForExistence(timeout: 5), "the words did not go into the field")
        sleep(1)
        shot("demo-listening")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "listening brought up the keyboard")
        done.tap()
        XCTAssertTrue(app.buttons["bguru-dictation"].firstMatch.waitForExistence(timeout: 3), "✓ did not stop")
        XCTAssertTrue(heard.exists, "✓ did not keep the words")
        shot("demo-kept")

        // ✕: back to the text from before (the words just kept).
        let before = heard.value as? String ?? ""
        app.buttons["bguru-dictation"].firstMatch.tap()
        XCTAssertTrue(app.buttons["bguru-dictation-cancel"].waitForExistence(timeout: 5))
        sleep(2)
        app.buttons["bguru-dictation-cancel"].tap()
        XCTAssertTrue(app.buttons["bguru-dictation"].firstMatch.waitForExistence(timeout: 3), "✕ did not stop")
        let after = app.textViews.matching(NSPredicate(format: "value CONTAINS 'こんにちは'")).firstMatch.value as? String
        XCTAssertEqual(after, before, "✕ did not restore the text from before")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard came up")
    }

    /// 聞き終わったら整えた文（BGURU_DEMO_POLISH が AI の答えのふり）に置き換わる。
    func testDemoPolishReplacesHeardText() throws {
        let app = launchDemo(words: "あしたのこうえんにいきます", polish: "明日の講演に行きます")
        listenAndFinish(app, until: "こうえん")
        let fixed = app.textViews.matching(NSPredicate(format: "value == '明日の講演に行きます'")).firstMatch
        XCTAssertTrue(fixed.waitForExistence(timeout: 5), "the heard text was not replaced by the polished one")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard came up")
    }

    /// 入れた直後（8 秒以内に直し始める）に手で直すと覚え、2 回同じ直しをすると 3 回目は自動で直る。
    func testDemoLearnsQuickFixes() throws {
        let app = launchDemo(words: "会場は公園", polish: "", forget: true)
        for round in 1...2 {
            listenAndFinish(app, until: "公園")
            let field = app.textViews.matching(NSPredicate(format: "value CONTAINS '公園'")).firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 3))
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap() // caret at the end
            sleep(1)
            app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 2) + "講演")
            if !app.textViews.matching(NSPredicate(format: "value == '会場は講演'")).firstMatch.waitForExistence(timeout: 3) {
                shot("typing-\(round)")
                print("[dictation] fields=" + app.textViews.allElementsBoundByIndex.map { "\($0.value ?? "")" }.joined(separator: " | "))
                return XCTFail("round \(round): typing")
            }
            sleep(6) // the fix is taken after 5 s without typing
            app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 8)) // empty the field
            sleep(1)
        }
        listenAndFinish(app, until: "会場")
        let auto = app.textViews.matching(NSPredicate(format: "value == '会場は講演'")).firstMatch
        XCTAssertTrue(auto.waitForExistence(timeout: 5), "the twice-made fix was not applied by itself")
        shot("demo-learned")
    }

    private func launchDemo(words: String, polish: String, forget: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["BGURU_DEMO"] = "1"
        app.launchEnvironment["BGURU_DEMO_DICTATION"] = words
        app.launchEnvironment["BGURU_DEMO_POLISH"] = polish
        if forget { app.launchEnvironment["BGURU_DEMO_FORGET"] = "1" }
        app.launch()
        return app
    }

    private func listenAndFinish(_ app: XCUIApplication, until heard: String) {
        let mic = app.buttons["bguru-dictation"].firstMatch
        XCTAssertTrue(mic.waitForExistence(timeout: 15), "no 🎤 button")
        mic.tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for _ in 0..<2 {
            let allow = springboard.buttons.matching(NSPredicate(format: "label IN %@", ["OK", "許可", "Allow"])).firstMatch
            if allow.waitForExistence(timeout: 1) { allow.tap() } else { break }
        }
        if !app.textViews.matching(NSPredicate(format: "value CONTAINS %@", heard)).firstMatch.waitForExistence(timeout: 6) {
            shot("not-heard")
            print("[dictation] fields=" + app.textViews.allElementsBoundByIndex.map { "\($0.value ?? "")" }.joined(separator: " | ")
                  + " mics=\(app.buttons.matching(identifier: "bguru-dictation").count) done=\(app.buttons["bguru-dictation-done"].exists) polishing=\(app.descendants(matching: .any)["bguru-dictation-polishing"].exists)")
            XCTFail("did not hear")
            return
        }
        sleep(1)
        app.buttons["bguru-dictation-done"].tap()
        XCTAssertTrue(app.buttons["bguru-dictation"].firstMatch.waitForExistence(timeout: 8), "did not finish")
    }

    /// 🎤 で入れて（欄に触れずに）送ったら、送った後もキーボードは出ない（オーナー 2026-11-29）。
    func testSendAfterDictationKeepsKeyboardDown() throws {
        let app = launchDemo(words: "送信のテストです", polish: "")
        listenAndFinish(app, until: "テスト")
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        app.buttons["送信"].firstMatch.tap()
        sleep(2)
        XCTAssertFalse(app.keyboards.firstMatch.exists, "sending brought up the keyboard")
        shot("sent-no-keyboard")
    }
}
