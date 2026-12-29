import XCTest

/// ⚑ 通報・⃠ ブロックの画面を使わない部分（SafetyLogic.swift・GDMLogic.hiding）。
final class SafetyLogicTests: XCTestCase {
    private struct Row: AuthoredRow, Equatable {
        var rowId: Int
        var rowAuthorId: String?
        var quotedId: Int? = nil
        var quote = ""
        mutating func dropQuote() { quote = "" }
    }

    func testOnlyOtherMembersStoredMessagesCanBeReported() {
        XCTAssertTrue(SafetyLogic.canReport(id: 1, mine: false, authorId: "a"))
        XCTAssertTrue(SafetyLogic.canReport(id: 1, mine: false, kind: "text", authorId: "a"))
        XCTAssertFalse(SafetyLogic.canReport(id: 1, mine: true, authorId: "me"))
        XCTAssertFalse(SafetyLogic.canReport(id: -1, mine: false, authorId: "a"))
        XCTAssertFalse(SafetyLogic.canReport(id: 1, mine: false, sent: false, authorId: "a"))
        XCTAssertFalse(SafetyLogic.canReport(id: 1, mine: false, beagle: true, authorId: "g"))
        XCTAssertFalse(SafetyLogic.canReport(id: 1, mine: false, authorId: nil))
        XCTAssertFalse(SafetyLogic.canReport(id: 1, mine: false, authorId: ""))
        for kind in ["system", "notice", "shogi", "beagle_ai", "いつか増える種類"] {
            XCTAssertFalse(SafetyLogic.canReport(id: 1, mine: false, kind: kind, authorId: "a"), kind)
        }
    }

    func testBlockingDropsTheAuthorAndQuotesOfThem() {
        let rows = [Row(rowId: 1, rowAuthorId: "bad"), Row(rowId: 2, rowAuthorId: "ok", quotedId: 1, quote: "悪口"),
                    Row(rowId: 3, rowAuthorId: "ok", quotedId: 2, quote: "ふつう"), Row(rowId: 4, rowAuthorId: nil), Row(rowId: 5, rowAuthorId: "bad", quotedId: 3, quote: "x")]
        XCTAssertEqual(SafetyLogic.removing(rows, author: "bad"),
                       [Row(rowId: 2, rowAuthorId: "ok", quotedId: 1), Row(rowId: 3, rowAuthorId: "ok", quotedId: 2, quote: "ふつう"), Row(rowId: 4, rowAuthorId: nil)])
        XCTAssertEqual(SafetyLogic.removing(rows, author: "nobody"), rows)
    }

    func testBlockPathOnlyOnOurServer() {
        XCTAssertEqual(SafetyLogic.blockPath("/api/agent/users/:id/block", userId: "Ab_1"), "/api/agent/users/Ab_1/block")
        XCTAssertNil(SafetyLogic.blockPath("/api/agent/users/:id/block", userId: "a/../b"))
        XCTAssertNil(SafetyLogic.blockPath(nil, userId: "a"))
        XCTAssertNil(SafetyLogic.blockPath("https://example.com/:id", userId: "a"))
        XCTAssertNil(SafetyLogic.blockPath("/api/agent/block", userId: "a"))
        XCTAssertNil(SafetyLogic.blockPath("/api/agent/users/:id/block", userId: ""))
    }

    func testDetailIsCutAtTheServersLength() {
        XCTAssertEqual(SafetyLogic.clampedDetail("短い"), "短い")
        XCTAssertEqual(SafetyLogic.clampedDetail(String(repeating: "あ", count: 600)).count, 500)
        let emoji = SafetyLogic.clampedDetail(String(repeating: "👍", count: 300)) // UTF-16 では 2 つずつ
        XCTAssertEqual(emoji, String(repeating: "👍", count: 250))
    }

    func testExcerptAndShortName() {
        XCTAssertEqual(SafetyLogic.excerpt("  こんにちは\n", images: 2), "こんにちは")
        XCTAssertEqual(SafetyLogic.excerpt("", images: 1), "📷 写真")
        XCTAssertEqual(SafetyLogic.excerpt("", video: true), "🎬 動画")
        XCTAssertEqual(SafetyLogic.excerpt("", audio: true), "🎵 音声")
        XCTAssertEqual(SafetyLogic.excerpt(""), "")
        XCTAssertEqual(SafetyLogic.shortName("mazzo"), "mazzo")
        XCTAssertEqual(SafetyLogic.shortName("ポンコツ散財王ドリキンさん"), "ポンコツ散財王ドリキンさ…")
    }

    func testBlockedMembersGroupMessagesBecomeOneLine() {
        func m(_ id: Int, _ from: String, mine: Bool = false) -> GDMMessage {
            GDMMessage(id: id, groupId: 1, kind: "text", fromId: from, fromName: from, body: "本文 \(id)", images: ["/api/media/dm-1.jpg"],
                       createdAt: "2026-12-28T00:00:00Z", isAuthor: mine)
        }
        let out = GDMLogic.hiding([m(1, "bad"), m(2, "ok"), m(3, "me", mine: true)], author: "bad")
        XCTAssertTrue(out[0].isSystem)
        XCTAssertEqual(out[0].body, "ブロック中の人の発言です")
        XCTAssertTrue(out[0].images.isEmpty && out[0].fromName == nil && out[0].id == 1)
        XCTAssertEqual(out[1...], [m(2, "ok"), m(3, "me", mine: true)])
    }

    func testServerAnswersOfABlock() throws {
        let dec = JSONDecoder()
        dec.keyDecodingStrategy = .convertFromSnakeCase
        let thread = #"{"peer":{"user_id":"bad","name":"x","avatar":null},"messages":[],"unread_count":0,"last_read_id":0,"can_send":false,"blocked":true}"#
        XCTAssertEqual(try dec.decode(DMThreadResponse.self, from: Data(thread.utf8)).blocked, true)
        let old = #"{"peer":{"user_id":"a"},"messages":[],"can_send":true}"#
        XCTAssertNil(try dec.decode(DMThreadResponse.self, from: Data(old.utf8)).blocked)
        let hidden = #"{"id":9,"group_id":1,"kind":"system","from_id":null,"body":"ブロック中の人の発言です","created_at":"2026-12-28T00:00:00Z","is_author":false,"hidden":true}"#
        let msg = try dec.decode(GDMMessage.self, from: Data(hidden.utf8))
        XCTAssertTrue(msg.isSystem)
        XCTAssertFalse(SafetyLogic.canReport(id: msg.id, mine: msg.isAuthor, sent: msg.isStored, kind: msg.kind, authorId: msg.fromId))
    }
}
