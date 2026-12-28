import Foundation

/// 🐶 チャットの「読んでいない間のまとめ」 (オーナー 2026-12-28, POST /api/agent/chat/catchup): offered at the
/// 「ここから未読」 line when many messages were unread on opening. Pressing it shows a few lines about what was
/// said; only the member who pressed sees them, nothing is written to the chat.
struct ChatCatchup: Equatable, Sendable {
    enum State: Equatable, Sendable { case offer, loading, done(String), failed(String) }

    /// Everything after this message is unread (the read cursor when the chat came on screen).
    var afterId: Int
    /// The message the 「ここから未読」 line stands above: the card shows only while that line is there.
    var markerId: Int
    var state: State = .offer

    static let defaultMin = 10
    static let failedText = "まとめを作れませんでした。もう一度試してください"

    /// What to offer when the chat opens at `markerId`: nothing for a few messages (reading them is quicker).
    static func offer(afterId: Int, markerId: Int, unread: Int, min: Int) -> ChatCatchup? {
        unread >= min ? ChatCatchup(afterId: afterId, markerId: markerId) : nil
    }

    /// The server's reason when it gave one a member can read (今日の分は終わり, 作っている途中…), else the plain line.
    static func failure(status: Int?, message: String?) -> String {
        if status == 429 || status == 409, let message, !message.isEmpty { return message }
        return failedText
    }
}
