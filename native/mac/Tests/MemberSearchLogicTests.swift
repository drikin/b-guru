import XCTest

/// 会員の検索（2026-12-07「全員の一覧を最初から出さない（補完は可）」）: 照合の形はサーバ（memberSearchKey）と同じ、
/// 答えは 60 秒・50 件まで覚える、答えを待つ間は前に打った短い名前の答えを絞って出す。
final class MemberSearchLogicTests: XCTestCase {
    private func m(_ id: String, _ name: String) -> MentionMember { MentionMember(userId: id, name: name, avatar: nil) }

    func testKeyIgnoresCaseSpaceAndWidth() {
        XCTAssertEqual(MemberSearchLogic.key("柳家　三之助"), "柳家三之助")
        XCTAssertEqual(MemberSearchLogic.key(" Ｔａｒｏ "), "taro")
        XCTAssertEqual(MemberSearchLogic.key("ｶﾀｶﾅ"), "カタカナ")
        XCTAssertEqual(MemberSearchLogic.key("NORIO TAKAHASHI"), "noriotakahashi")
    }

    func testMergedKeepsFirstWithoutRepeats() {
        let out = MemberSearchLogic.merged([m("a", "A"), m("b", "B")], [m("b", "B2"), m("c", "C")])
        XCTAssertEqual(out.map(\.userId), ["a", "b", "c"])
        XCTAssertEqual(out[1].name, "B")
    }

    func testCacheFreshThenStale() {
        var c = MemberSearchLogic.Cache()
        let t0 = Date(timeIntervalSince1970: 1000)
        c.put("ta", [m("1", "takuto")], now: t0)
        XCTAssertEqual(c.get("ta", now: t0.addingTimeInterval(10))?.fresh, true)
        XCTAssertEqual(c.get("ta", now: t0.addingTimeInterval(61))?.fresh, false)
        XCTAssertNil(c.get("tb"))
    }

    func testCacheDropsOldestBeyondLimit() {
        var c = MemberSearchLogic.Cache()
        for i in 0..<(MemberSearchLogic.maxEntries + 5) { c.put("q\(i)", []) }
        XCTAssertEqual(c.count, MemberSearchLogic.maxEntries)
        XCTAssertNil(c.get("q0"))
        XCTAssertNotNil(c.get("q\(MemberSearchLogic.maxEntries + 4)"))
    }

    func testInterimNarrowsTheShorterAnswer() {
        var c = MemberSearchLogic.Cache()
        c.put("ta", [m("1", "takuto"), m("2", "NORIO TAKAHASHI"), m("3", "taro")])
        XCTAssertEqual(c.interim("taku")?.map(\.userId), ["1"])
        XCTAssertEqual(c.interim("taka")?.map(\.userId), ["2"])
        XCTAssertNil(c.interim("x"))
    }
}
