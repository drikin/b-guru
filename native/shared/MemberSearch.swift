import Foundation
import Observation

/// Looks members up by name as the user types (@ completion, a new DM, adding to a group).
/// The server never sends everyone (2026-12-07「全員の一覧を最初から出さない（補完は可）」):
/// GET /api/agent/members?q=…&limit=20, asked 150 ms after the last keystroke, the request
/// before it cancelled, answers kept a minute (MemberSearchLogic).
///
/// `members(for:api:)` is called from view bodies: it answers at once with what is known and
/// only schedules the request (nothing observed changes until the answer arrives).
/// Everyone met in an answer (and the chat's authors) is `known` — what a bare "@" offers,
/// and the names `MemberDirectory` draws as mentions where the server sent no `display`.
@MainActor
@Observable
final class MemberSearch {
    static let shared = MemberSearch()

    private var cache = MemberSearchLogic.Cache()
    /// Everyone met so far (answers, chat authors), by user id.
    private(set) var known: [String: MentionMember] = [:]
    /// Demo (offline) members: matched here, nothing is asked.
    var demo: [MentionMember]? {
        didSet { if let demo { remember(demo) } }
    }

    @ObservationIgnored private var token: String?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var taskKey: String?

    var knownList: [MentionMember] { known.values.sorted { $0.name < $1.name } }

    /// The members to offer while `query` is typed (filter and rank with `Mention.candidates`).
    /// Empty query → those already met (never the whole list).
    func members(for query: String, api: APIClient) -> [MentionMember] {
        let key = MemberSearchLogic.key(query)
        if let demo { return demo }
        reset(ifNot: api.token)
        guard !key.isEmpty else { return knownList }
        if let hit = cache.get(key) {
            if !hit.fresh { schedule(query, key: key, api: api) }
            return hit.list
        }
        schedule(query, key: key, api: api)
        return cache.interim(key) ?? knownList.filter { MemberSearchLogic.key($0.name).contains(key) }
    }

    /// The answer for `query` has not come yet.
    func isSearching(_ query: String) -> Bool {
        let key = MemberSearchLogic.key(query)
        return demo == nil && !key.isEmpty && cache.get(key) == nil
    }

    /// Remember these as members (an answer, the chat's authors, a group's members).
    func remember(_ list: [MentionMember]) {
        var next = known
        for m in list where !m.userId.isEmpty && !m.name.isEmpty && next[m.userId] != m { next[m.userId] = m }
        if next != known { known = next }
        MemberDirectory.shared.add(list)
    }

    /// Ask once now (not from a view body): e.g. the self-test.
    func search(_ query: String, api: APIClient) async throws -> [MentionMember] {
        let key = MemberSearchLogic.key(query)
        guard !key.isEmpty else { return [] }
        let list = try await api.searchMembers(query.trimmingCharacters(in: .whitespacesAndNewlines), limit: MemberSearchLogic.limit)
        cache.put(key, list)
        remember(list)
        return list
    }

    private func schedule(_ query: String, key: String, api: APIClient) {
        guard taskKey != key else { return }
        task?.cancel()
        taskKey = key
        task = Task { [weak self] in
            try? await Task.sleep(for: MemberSearchLogic.debounce)
            guard !Task.isCancelled else { return }
            let list = try? await api.searchMembers(query.trimmingCharacters(in: .whitespacesAndNewlines), limit: MemberSearchLogic.limit)
            guard let self, !Task.isCancelled else { return }
            if self.taskKey == key { self.taskKey = nil }
            guard let list else { return }
            self.cache.put(key, list)
            self.remember(list)
        }
    }

    /// Another sign-in: forget what the last one met.
    private func reset(ifNot token: String) {
        guard self.token != token else { return }
        let first = self.token == nil
        self.token = token
        guard !first else { return }
        task?.cancel()
        taskKey = nil
        // Not observed while a body runs: changed on the next turn.
        Task { @MainActor in
            self.cache = MemberSearchLogic.Cache()
            self.known = [:]
        }
    }
}
