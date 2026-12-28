import XCTest

/// 🐶 読んでいない間のまとめ (オーナー 2026-12-28).
final class ChatCatchupTests: XCTestCase {
    func testOfferedOnlyWhenMuchWasUnread() {
        XCTAssertNil(ChatCatchup.offer(afterId: 4, markerId: 5, unread: 9, min: 10))
        XCTAssertEqual(ChatCatchup.offer(afterId: 4, markerId: 5, unread: 10, min: 10), ChatCatchup(afterId: 4, markerId: 5, state: .offer))
    }

    func testFailureTellsTheReasonOnlyWhenItHelps() {
        XCTAssertEqual(ChatCatchup.failure(status: 429, message: "今日のまとめはここまでです"), "今日のまとめはここまでです")
        XCTAssertEqual(ChatCatchup.failure(status: 502, message: "bad gateway"), ChatCatchup.failedText)
        XCTAssertEqual(ChatCatchup.failure(status: 429, message: ""), ChatCatchup.failedText)
        XCTAssertEqual(ChatCatchup.failure(status: nil, message: nil), ChatCatchup.failedText)
    }
}
