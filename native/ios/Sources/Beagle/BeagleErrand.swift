import Foundation
import SwiftUI

/// 🐾 おまかせの進行。目標 → 計画（端末の中）→ 本人が見て直して OK → 順に調べる → まとめ → 会話に残る。足りない分は、結果の
/// 下の「これも調べる」で続ける。会話の中の 1 枚のカードが、計画 → 進み具合 → 結果に育つ（Meta の Muse の考え方を参考に）。
/// 端末の外に出るのは、OK した言葉だけ。投稿・送信はしない（できたものから、いつもの出口へ）。
@MainActor
@Observable
final class BeagleErrand {
    static let shared = BeagleErrand()

    enum Stage: Equatable {
        case none, planning
        /// 計画を見せて、直してもらっている。
        case plan
        case looking, thinking, writing
        /// 止めた・裏に回った。続けられる。
        case paused
    }

    private(set) var stage = Stage.none
    /// 進めているおまかせ（計画の段階では言葉を直せる）。できあがったら会話に移して空にする。
    var now: Errand?
    @ObservationIgnored private var api: APIClient?
    @ObservationIgnored private var bodies: [String: String] = [:]
    /// 目標の発言、「これも調べる」なら書き直す答え。
    @ObservationIgnored private var asked: UUID?
    @ObservationIgnored private var reply: UUID?
    private var talk: BeagleTalk { .shared }

    func attach(api: APIClient) { self.api = api }

    /// 会話を空にした・ログアウトした。
    func reset() {
        stage = .none
        now = nil
        asked = nil; reply = nil
        bodies = [:]
    }

    var active: Bool { stage != .none }

    // MARK: 進める

    /// 1. 計画を立てる。
    /// `asked` = もう会話に入っている頼みごと（「それについて調べて」など）。
    func begin(_ goal: String, asked said: UUID? = nil) {
        let goal = String(goal.trimmingCharacters(in: .whitespacesAndNewlines).prefix(400))
        guard !goal.isEmpty, !active else { return }
        talk.whenFree { [self] in go(goal, said) }
    }

    private func go(_ goal: String, _ said: UUID?) {
        guard !active, !talk.busy else { return }
        let e = Errand(goal: goal)
        now = e
        reply = nil
        asked = said ?? talk.errandAsked(goal)
        plan(e.id)
    }

    private func plan(_ id: UUID) {
        stage = .planning
        talk.perform { [self] in
            guard let first = now?.goal else { return }
            // 会話の流れを踏まえて、目標を 1 文に直す（カードに出す）。
            guard let goal = await talk.standalone(first, before: asked) else { if now?.id == id { stage = .paused }; return }
            guard now?.id == id else { return }
            now?.goal = goal
            let said = await talk.ask(ErrandLogic.system, ErrandLogic.planAsk(goal), max: 100)
            guard now?.id == id else { return }
            guard let said else { stage = .paused; return }
            now?.steps = ErrandLogic.plan(goal, said: said)
            stage = .plan
        }
    }

    /// 2. OK が出た（続ける）: 残りを順に調べて、まとめる。
    func start() { talk.whenFree { [self] in begin() } }

    private func begin() {
        guard stage == .plan || stage == .paused, let e = now, !talk.busy else { return }
        guard !e.steps.isEmpty || !e.facts.isEmpty else { return plan(e.id) } // 計画の途中で止めていた
        now?.steps = e.steps.compactMap { s in
            var s = s
            s.word = String(s.word.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
            return s.word.isEmpty ? nil : s
        }
        go(e.id)
    }

    /// ここまでで、まとめる。
    func wrapUp() {
        guard stage == .paused, let e = now, !talk.busy else { return }
        now?.steps.removeAll { $0.state == .waiting }
        go(e.id)
    }

    /// 結果の下の「これも調べる」。
    func more(_ step: ErrandStep, in message: TalkMessage) {
        guard !active, !talk.busy, var e = message.errand else { return }
        e.id = UUID()
        e.next = nil
        e.steps.append(step)
        now = e
        asked = nil
        reply = message.id
        go(e.id)
    }

    func pause() { talk.stop() }

    /// やめる: 目標の発言ごと片付ける（「これも調べる」なら、前の結果はそのまま）。
    func quit() {
        guard !talk.busy else { return }
        if let asked { talk.errandDropped(asked) }
        reset()
    }

    private func go(_ id: UUID) {
        stage = .looking
        talk.perform { [self] in
            while let i = now?.steps.firstIndex(where: { $0.state == .waiting }), now?.id == id, !Task.isCancelled { await take(i, id) }
            var written = false
            if now?.id == id, !Task.isCancelled { written = await write(id) }
            guard now?.id == id, let e = now else { return }
            // 止めた・AI が動かなかった: 書きかけは出さず、続けられる形で待つ（前の結果も、会話に残ったまま）。
            guard written else {
                for i in e.steps.indices where e.steps[i].state == .running { now?.steps[i].state = .waiting }
                now?.result = ""
                stage = .paused
                return
            }
            talk.errandDone(e, after: asked, replacing: reply)
            reset()
        }
    }

    private func take(_ i: Int, _ id: UUID) async {
        guard let e = now else { return }
        stage = .looking
        now?.steps[i].state = .running
        let step = e.steps[i]
        let found = await look(step, e.goal)
        guard now?.id == id, !Task.isCancelled else { return }
        var got = 0
        if let found { stage = .thinking
            for s in found {
                // 同じ資料は 1 度だけ。
                guard now?.facts.contains(where: { $0.title == s.title && $0.post == s.post }) == false else { got += 1; continue }
                if step.tool == .weather {
                    now?.facts.append(ErrandFact(title: s.title, text: s.text, url: s.url)); got += 1
                    continue
                }
                let said = await talk.ask(ErrandLogic.system, ErrandLogic.factAsk(e.goal, s), max: 160)
                guard now?.id == id, !Task.isCancelled else { return }
                if let said, let f = ErrandLogic.fact(said) { now?.facts.append(ErrandFact(title: s.title, text: f, url: s.url, post: s.post)); got += 1 }
            }
        }
        now?.steps[i].state = found == nil ? .failed : got > 0 ? .found : .nothing
    }

    /// まとめを書けたか。
    private func write(_ id: UUID) async -> Bool {
        guard let e = now else { return false }
        guard !e.facts.isEmpty else {
            now?.result = e.steps.contains { $0.state == .failed } ? "通信できなくて、調べられなかったわん。電波を確かめて、もう一度試してみて。"
                : "役に立つ資料は見つからなかったわん。言葉を変えて、もう一度試してみて。"
            return true
        }
        stage = .writing
        let got = await talk.ask(ErrandLogic.system, ErrandLogic.resultAsk(e.goal, e.facts), max: 900) { [self] s in
            if now?.id == id { now?.result = s }
        }
        guard now?.id == id, let got else { return false }
        now?.result = TalkPrompts.cleanDraft(got)
        // まだ足りないものを 1 つ（調べるかどうかは、結果の下のボタンで本人が決める）。
        guard e.steps.count < ErrandLogic.maxSteps,
              let said = await talk.ask(ErrandLogic.system, ErrandLogic.moreAsk(e.goal, e.facts, e.steps), max: 30), now?.id == id else { return true } // ここで止めても、まとめは残す
        now?.next = ErrandLogic.next(e.goal, said: said, done: e.steps)
        return true
    }

    // MARK: 道具（渡すのは言葉だけ）

    /// nil = 通信できなかった。
    private func look(_ s: ErrandStep, _ goal: String) async -> [ErrandSource]? {
        #if DEBUG
        if BeagleTalk.demo == "talk" {
            try? await Task.sleep(for: .milliseconds(700))
            return s.tool == .timeline ? [ErrandSource(title: "たろう さんの投稿", text: "吸音パネルを 6 枚貼ったら反響が減った", post: 1)]
                : [ErrandSource(title: s.word, text: "\(s.word)の説明", url: "https://ja.wikipedia.org/wiki/x")]
        }
        #endif
        switch s.tool {
        case .weather:
            let t = await BeagleLookup.weather(place: s.word, day: ErrandLogic.day(goal))
            if t.contains("通信できない") { return nil }
            return t.hasSuffix("（Open-Meteo）") ? [ErrandSource(title: "天気（\(s.word)）", text: t, url: "https://open-meteo.com/")] : []
        case .timeline:
            guard let api else { return nil }
            var all: [ErrandSource] = [], ok = false
            for w in ErrandLogic.searchWords(s.word) {
                guard let posts = try? await api.searchPosts(w) else { continue }
                ok = true
                all += posts.map { p in
                    let link = p.urlPreview?.title.map { "（リンク: \($0)）" } ?? ""
                    return ErrandSource(title: "\(p.authorName ?? "だれか") さんの投稿", text: p.text + link, post: p.parentId ?? p.id)
                }
            }
            return ok ? ErrandLogic.best(all, goal: goal, word: s.word) : nil
        case .wikipedia:
            guard let titles = await BeagleResearch.titles(s.word) else { return nil }
            var out: [ErrandSource] = [], read = titles.isEmpty
            for t in titles.filter({ $0 == s.word }) + titles.filter({ $0 != s.word }) {
                guard !Task.isCancelled else { return nil }
                if bodies[t] == nil { bodies[t] = await BeagleResearch.article(t) }
                read = read || bodies[t] != nil
                guard let b = bodies[t], let x = ErrandLogic.excerpt(title: t, body: b, word: s.word, goal: goal) else { continue }
                let path = t.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ""
                out.append(ErrandSource(title: t, text: x, url: "https://ja.wikipedia.org/wiki/\(path)"))
                if out.count == (t == s.word ? 1 : 2) { break }
            }
            return read ? out : nil
        }
    }
}

extension BeagleResearch {
    private static func query(_ items: [URLQueryItem]) async -> [String: Any]? {
        var c = URLComponents(string: "https://ja.wikipedia.org/w/api.php")!
        c.queryItems = [.init(name: "action", value: "query"), .init(name: "format", value: "json"), .init(name: "formatversion", value: "2")] + items
        guard let u = c.url, let j = try? await BeagleLookup.json(u) else { return nil }
        return j["query"] as? [String: Any]
    }

    /// 言葉に合う記事の題名（nil = 通信できなかった）。
    static func titles(_ word: String) async -> [String]? {
        guard let q = await query([.init(name: "list", value: "search"), .init(name: "srsearch", value: word), .init(name: "srlimit", value: "5")]) else { return nil }
        return ((q["search"] as? [[String: Any]]) ?? []).compactMap { $0["title"] as? String }
    }

    /// 記事の本文（文字だけ）。
    static func article(_ title: String) async -> String? {
        let q = await query([.init(name: "prop", value: "extracts"), .init(name: "explaintext", value: "1"), .init(name: "titles", value: title), .init(name: "redirects", value: "1")])
        return ((q?["pages"] as? [[String: Any]])?.first?["extract"] as? String).map { String($0.prefix(60_000)) }
    }
}
