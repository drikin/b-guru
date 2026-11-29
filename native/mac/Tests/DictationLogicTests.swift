import XCTest

/// 🎤 音声入力の見直しと学習（DictationLogic）。
final class DictationLogicTests: XCTestCase {
    func testHunksFindEachChangedPlace() {
        let h = DictationLogic.hunks(from: "明日の公園に行く", to: "明日の講演に行く")
        XCTAssertEqual(h.map { [$0.old, $0.new] }, [["公園", "講演"]])
        XCTAssertEqual(h.first?.start, 3)
        let two = DictationLogic.hunks(from: "機能はマックを買った", to: "昨日はMacを買った")
        XCTAssertEqual(two.map { [$0.old, $0.new] }, [["機能", "昨日"], ["マック", "Mac"]])
    }

    func testCorrectionsOnlyInsideTheHeardPart() {
        // 「メモ：」は前からあった文（聞き取った部分ではない）。
        let final = "メモ：明日の公園に行く"
        let edited = "メモ書き：明日の講演に行く"
        let c = DictationLogic.corrections(final: final, edited: edited, segment: 3..<final.count)
        XCTAssertEqual(c.map { [$0.wrong, $0.right] }, [["公園", "講演"]])
    }

    func testOneCharacterFixIsKeptWithItsNeighbour() {
        let c = DictationLogic.corrections(final: "今日は回議です", edited: "今日は会議です", segment: 0..<7)
        XCTAssertEqual(c.map { [$0.wrong, $0.right] }, [["回議", "会議"]])
    }

    func testAddingOrDeletingOrRewritingIsNotACorrection() {
        XCTAssertTrue(DictationLogic.corrections(final: "了解です", edited: "了解です！よろしく", segment: 0..<4).isEmpty)
        XCTAssertTrue(DictationLogic.corrections(final: "えー了解です", edited: "了解です", segment: 0..<6).isEmpty)
        let long = String(repeating: "あ", count: 30)
        XCTAssertTrue(DictationLogic.corrections(final: long, edited: String(repeating: "い", count: 30), segment: 0..<30).isEmpty)
    }

    func testRememberCountsForgetsReversalsAndAutoReplacesAfterTwice() {
        var l = DictationLogic.remember("公園", "講演", into: [])
        XCTAssertEqual(DictationLogic.applyKnown("公園の話", list: l), "公園の話", "once is not enough to replace by itself")
        l = DictationLogic.remember("公園", "講演", into: l)
        XCTAssertEqual(l.first?.count, 2)
        XCTAssertEqual(DictationLogic.applyKnown("公園の話", list: l), "講演の話")
        XCTAssertEqual(DictationLogic.hints(l), ["講演"])
        XCTAssertTrue(DictationLogic.examples(l).contains("「公園」→「講演」"))
        l = DictationLogic.remember("講演", "公園", into: l)
        XCTAssertEqual(l.map(\.wrong), ["講演"], "fixing it back forgets the first one")
    }

    func testPunctuationOnlyFixesAreNotAutoReplaced() {
        var l = DictationLogic.remember("す。", "す、", into: [])
        l = DictationLogic.remember("す。", "す、", into: l)
        XCTAssertEqual(DictationLogic.applyKnown("です。", list: l), "です。")
    }

    func testReviewIsUsedOnlyWhenItIsAFix() {
        let o = "明日の公園でマックブックの話をします"
        XCTAssertEqual(DictationLogic.acceptReview(original: o, reviewed: "明日の講演でMacBookの話をします"), "明日の講演でMacBookの話をします")
        XCTAssertEqual(DictationLogic.acceptReview(original: o, reviewed: "修正後：「明日の講演でマックブックの話をします」"), "明日の講演でマックブックの話をします")
        XCTAssertNil(DictationLogic.acceptReview(original: o, reviewed: o), "unchanged")
        XCTAssertNil(DictationLogic.acceptReview(original: o, reviewed: "講演の話です"), "too short: a summary")
        XCTAssertNil(DictationLogic.acceptReview(original: o, reviewed: "申し訳ありませんが、その内容についてはお手伝いできません。別の話題にしましょう"), "a refusal")
        XCTAssertNil(DictationLogic.acceptReview(original: "了解", reviewed: "承知いたしました"), "rewritten")
        // かなを漢字に直す・同音の取り違えを直すのは、文字は大きく変わっても読みが同じなので直し。
        XCTAssertEqual(DictationLogic.acceptReview(original: "あしたのこうえんにいきます", reviewed: "明日の講演に行きます"), "明日の講演に行きます")
        XCTAssertEqual(DictationLogic.acceptReview(original: "機能は会議で私的された件", reviewed: "昨日は会議で指摘された件"), "昨日は会議で指摘された件")
        // 読みまで変わる書き換えは直しではない。
        XCTAssertNil(DictationLogic.acceptReview(original: "あしたのこうえんにいきます", reviewed: "明後日の会議に出ます"))
    }
}
