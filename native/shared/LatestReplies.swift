import Foundation

/// A reply as the timeline list shows it under its post: who, and the start of the text
/// (`include=latest_replies`, オーナー 2026-12-28; src/lib/latest-replies.ts).
struct LatestReply: Codable, Identifiable, Equatable, Sendable {
    var id: Int
    var authorName: String?
    var authorAvatar: String?
    var text: String

    /// How many the list shows (the server sends as many).
    static let shown = 2
    static let maxChars = 120

    /// Close to the server's `replyExcerpt`, for what was just written here (the next refresh brings the server's).
    static func excerpt(_ text: String, images: Int = 0, video: Bool = false, audio: Bool = false) -> String {
        let t = text.replacingOccurrences(of: #"@\[([^\]\n]+)\](?!\()"#, with: "@$1", options: .regularExpression)
            // The marks most used (the server takes them all away).
            .replacingOccurrences(of: #"\*\*([^*]+)\*\*"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"`([^`]+)`"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"\[([^\]]+)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if !t.isEmpty { return t.count > maxChars ? String(t.prefix(maxChars)) + "…" : t }
        return images > 0 ? "📷 写真" : video ? "🎬 動画" : audio ? "🎵 音声" : ""
    }
}

extension [LatestReply] {
    /// A reply just sent: the newest, the oldest shown goes.
    func adding(_ r: LatestReply) -> [LatestReply] {
        Array((filter { $0.id != r.id } + [r]).suffix(LatestReply.shown))
    }

    func editing(id: Int, text: String) -> [LatestReply] {
        map { r in
            guard r.id == id else { return r }
            var q = r
            // Emptied: it has a photo or another attachment (a reply with nothing cannot be saved).
            q.text = LatestReply.excerpt(text, images: 1)
            return q
        }
    }
}
