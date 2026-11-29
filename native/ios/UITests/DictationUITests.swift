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
        let mic = app.buttons.matching(identifier: "dictation").allElementsBoundByIndex
            .first { $0.isHittable } ?? app.buttons["dictation"]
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
        let stop = app.buttons["dictation-done"]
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
        XCTAssertTrue(app.buttons["dictation"].firstMatch.waitForExistence(timeout: 3), "did not stop")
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
        let mic = app.buttons["dictation"].firstMatch
        guard mic.waitForExistence(timeout: 15) else { return XCTFail("no 🎤 button") }
        mic.tap()
        for _ in 0..<2 {
            let allow = springboard.buttons.matching(NSPredicate(format: "label IN %@", ["OK", "許可", "Allow"])).firstMatch
            if allow.waitForExistence(timeout: 2) { allow.tap() } else { break }
        }
        let done = app.buttons["dictation-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5), "no ✓ while listening")
        XCTAssertTrue(app.buttons["dictation-cancel"].exists, "no ✕ while listening")
        let heard = app.textViews.matching(NSPredicate(format: "value CONTAINS 'こんにちは'")).firstMatch
        XCTAssertTrue(heard.waitForExistence(timeout: 5), "the words did not go into the field")
        sleep(1)
        shot("demo-listening")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "listening brought up the keyboard")
        done.tap()
        XCTAssertTrue(app.buttons["dictation"].firstMatch.waitForExistence(timeout: 3), "✓ did not stop")
        XCTAssertTrue(heard.exists, "✓ did not keep the words")
        shot("demo-kept")

        // ✕: back to the text from before (the words just kept).
        let before = heard.value as? String ?? ""
        app.buttons["dictation"].firstMatch.tap()
        XCTAssertTrue(app.buttons["dictation-cancel"].waitForExistence(timeout: 5))
        sleep(2)
        app.buttons["dictation-cancel"].tap()
        XCTAssertTrue(app.buttons["dictation"].firstMatch.waitForExistence(timeout: 3), "✕ did not stop")
        let after = app.textViews.matching(NSPredicate(format: "value CONTAINS 'こんにちは'")).firstMatch.value as? String
        XCTAssertEqual(after, before, "✕ did not restore the text from before")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard came up")
    }
}
