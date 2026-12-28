import XCTest

/// The newest replies under a post in the list (オーナー 2026-12-28).
final class LatestRepliesTests: XCTestCase {
    private func r(_ id: Int, _ t: String = "x") -> LatestReply { LatestReply(id: id, authorName: "a", authorAvatar: nil, text: t) }

    func testANewReplyPushesOutTheOldest() {
        XCTAssertEqual([r(1), r(2)].adding(r(3)).map(\.id), [2, 3])
        XCTAssertEqual([LatestReply]().adding(r(3)).map(\.id), [3])
        XCTAssertEqual([r(1), r(2)].adding(r(2, "again")).map(\.text), ["x", "again"])
    }

    func testExcerptLikeTheServers() {
        XCTAssertEqual(LatestReply.excerpt("いい\n\nですね  @[柳家 三之助] さん"), "いい ですね @柳家 三之助 さん")
        XCTAssertEqual(LatestReply.excerpt(String(repeating: "🐶", count: 300)).count, LatestReply.maxChars + 1)
        XCTAssertEqual(LatestReply.excerpt("**いい** `code` [リンク](https://x.example)"), "いい code リンク")
        XCTAssertEqual([r(1)].editing(id: 1, text: "").map(\.text), ["📷 写真"])
        XCTAssertEqual(LatestReply.excerpt(" ", images: 1), "📷 写真")
        XCTAssertEqual(LatestReply.excerpt("", video: true), "🎬 動画")
        XCTAssertEqual(LatestReply.excerpt("", audio: true), "🎵 音声")
    }

    func testEditChangesOnlyThatReply() {
        XCTAssertEqual([r(1), r(2)].editing(id: 2, text: "直した").map(\.text), ["x", "直した"])
    }
}
