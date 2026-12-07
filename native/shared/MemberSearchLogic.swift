import Foundation

/// A member that can be @mentioned (GET /api/agent/members — no email).
struct MentionMember: Codable, Identifiable, Hashable, Sendable {
    var userId: String
    var name: String
    var avatar: String?
    var id: String { userId }
}

/// The pure part of looking members up by name (2026-12-07: the member total is private —
/// 「全員の一覧を最初から出さない（補完は可）」— so the server answers `?q=` with the few that match,
/// never the whole list). `MemberSearch` asks; this keeps the answers.
enum MemberSearchLogic {
    /// Wait this long after the last keystroke before asking.
    static let debounce: Duration = .milliseconds(150)
    /// How many the server is asked for.
    static let limit = 20
    /// Answers are kept this long, and this many queries.
    static let ttl: TimeInterval = 60
    static let maxEntries = 50

    /// The server's `memberSearchKey`: NFKC (full/half width alike), lower-cased, no whitespace (full-width too).
    static func key(_ s: String) -> String {
        s.precomposedStringWithCompatibilityMapping.lowercased().filter { !$0.isWhitespace && $0 != "\u{3000}" }
    }

    /// Members without repeats (by user id), first seen first.
    static func merged(_ lists: [MentionMember]...) -> [MentionMember] {
        var seen = Set<String>(), out: [MentionMember] = []
        for list in lists { for m in list where seen.insert(m.userId).inserted { out.append(m) } }
        return out
    }

    /// The recent answers, by key, oldest dropped first.
    struct Cache {
        private var entries: [String: (at: Date, list: [MentionMember])] = [:]
        private var order: [String] = []

        /// The answer for `key` (nil when never asked; `fresh` false when older than `ttl`).
        func get(_ key: String, now: Date = Date()) -> (list: [MentionMember], fresh: Bool)? {
            guard let e = entries[key] else { return nil }
            return (e.list, now.timeIntervalSince(e.at) < MemberSearchLogic.ttl)
        }

        mutating func put(_ key: String, _ list: [MentionMember], now: Date = Date()) {
            entries[key] = (now, list)
            order.removeAll { $0 == key }
            order.append(key)
            while order.count > MemberSearchLogic.maxEntries { entries[order.removeFirst()] = nil }
        }

        /// While `key` is on its way: the answer for the longest shorter key typed before it ("taku" → "tak"),
        /// narrowed to the names that still match — so the list does not empty and fill again on each key.
        func interim(_ key: String) -> [MentionMember]? {
            var k = key
            while !k.isEmpty {
                k.removeLast()
                if let e = entries[k] { return e.list.filter { MemberSearchLogic.key($0.name).contains(key) } }
            }
            return nil
        }

        var count: Int { entries.count }
    }
}
