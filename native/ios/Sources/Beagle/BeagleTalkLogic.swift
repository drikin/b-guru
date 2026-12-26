import Foundation

/// 🐶 ビーグルと話す: 画面にも AI にも依らない部分（会話の持ち方・渡し方・計器の計算）。native/mac/Tests で確かめる。

struct TalkSource: Codable, Equatable, Sendable { let title: String, text: String, url: String }

struct TalkMessage: Codable, Identifiable, Equatable, Sendable {
    enum Role: String, Codable, Sendable { case me, beagle }
    var id = UUID()
    var role: Role
    var text: String
    /// 調べた言葉と、見つかった資料（自分の発言に付く）。
    var searched: String?
    var sources: [TalkSource]?
    /// ビーグルの答えの単語の番号（次に渡すとき、同じ並びなら読み直さずに済む）。
    var tokens: [Int32]?
    /// 途中で止めた・続けられなかった。
    var cut: Bool?

    /// ビーグルに渡す文。
    var given: String {
        guard let sources, !sources.isEmpty else { return text }
        let list = sources.map { "■\($0.title)\n\($0.text)" }.joined(separator: "\n")
        return "\(text)\n\n（調べた資料。ここに書いてあることだけを事実として使う）\n\(list)"
    }
}

/// ビーグルに渡すひとまとまり。
struct TalkRequest: Sendable {
    struct Turn: Sendable, Equatable { let mine: Bool, text: String, tokens: [Int32]? }
    var system: String
    var turns: [Turn]
    var maxTokens: Int
    var temperature: Float
    /// 会話の続きではない頼みごと（下書き・調べる言葉）: 会話の覚えている範囲を変えない。
    var aside = false
}

/// 🔎 送る前に見せる、調べる言葉。
struct TalkSearch: Equatable, Sendable {
    var word: String
    /// 天気（Open-Meteo）か、ことば（Wikipedia）か。
    let weather: Bool

    static func isWeather(_ q: String) -> Bool {
        q.range(of: "天気|気温|予報|降水", options: .regularExpression) != nil && q.range(of: "って(何|なに|なん)|とは", options: .regularExpression) == nil
    }
    /// 今日 = 0・明日 = 1・あさって = 2。
    static func day(_ q: String) -> Int {
        q.contains("あさって") || q.contains("明後日") ? 2 : q.contains("明日") || q.contains("あした") ? 1 : 0
    }
}

/// 相談の出口。
enum TalkExport: String, CaseIterable, Identifiable, Sendable {
    case post, chat, article, prompt
    var id: Self { self }

    var title: String {
        switch self {
        case .post: "タイムラインの投稿にする"
        case .chat: "チャットに投げる"
        case .article: "記事の下書きにする"
        case .prompt: "他の AI への依頼文にする"
        }
    }
    var short: String {
        switch self { case .post: "投稿"; case .chat: "チャット"; case .article: "記事"; case .prompt: "AI への依頼文" }
    }
    var icon: String {
        switch self { case .post: "square.and.pencil"; case .chat: "bubble.left"; case .article: "doc.text"; case .prompt: "sparkles" }
    }
    var maxTokens: Int { switch self { case .chat: 200; case .post: 450; case .article: 1000; case .prompt: 900 } }

    /// 会話の最後に足す頼みごと。
    var ask: String {
        let rule = "相談に出ていない事実・数字・体験は足さないでください。前置き・あいさつ・こちらへの質問は書かず、本文だけを出してください。"
        switch self {
        case .post:
            return "ここまでの相談を、仲間が読むタイムラインの投稿 1 つにまとめてください。相談した本人が書いた文として、自然な話し言葉で 120〜250 字。見出しやハッシュタグは付けません。\(rule)"
        case .chat:
            return "ここまでの相談を、仲間のチャットに投げる一言にしてください。相談した本人の言葉として 1〜2 文、100 字まで。意見を聞きたいことがあれば、その問いかけで終えます。\(rule)"
        case .article:
            return "ここまでの相談を、記事の下書きにしてください。相談した本人が書いた文として、1 行目に「# 題名」、続けて短い書き出し、「## 見出し」を 2〜4 個、最後にまとめ。全部で 600〜1000 字。\(rule)"
        case .prompt:
            return "ここまでの相談を、別の AI にそのまま渡せる依頼文にしてください。相手はこの会話を知りません。「## 背景」「## 決まっていること」「## 迷っていること」「## 頼みたいこと」「## 答え方の希望」の順に、箇条書きで具体的に。相談に出ていない項目は「未定」と書きます。\(rule)"
        }
    }
}

enum TalkPrompts {
    static func system(today: Date, timeZone: TimeZone = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ja_JP"); f.timeZone = timeZone; f.dateFormat = "yyyy年M月d日（E）"
        return """
        あなたは「ビーグル」。B-guru という集まりのマスコットの犬で、相談相手です。親しみのある日本語の話し言葉で答えます。\
        相手が本当に困っていることや、やりたいことをつかみ、考えを 1〜3 個に絞って具体的に返します。\
        話を進めるのに要るときだけ、最後に 1 つ聞き返します。ふだんは 300 字まで。\
        知らないことや最近のことは、作らずに「わからない」と言います。今日は \(f.string(from: today))。
        """
    }

    /// 調べる言葉を決めてもらう頼みごと。
    static let searchPlace = "天気を調べる地名（市や町や都道府県の名前）を 1 つだけ書いてください。地名のほかは書きません。"
    static let searchWord = "この質問に答えるために百科事典で引く言葉を 1 つだけ選び、その言葉だけを書いてください。説明や記号は要りません。"

    /// 返ってきた「調べる言葉」を、1 行・記号なし・30 字までにする。使えなければ nil。
    static func cleanWord(_ s: String) -> String? {
        let line = s.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        let w = line.trimmingCharacters(in: CharacterSet.whitespaces.union(.punctuationCharacters).union(.symbols))
        return w.isEmpty || w.count > 30 ? nil : w
    }

    /// 下書きの前後に付きがちな ``` を外す。
    static func cleanDraft(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.hasPrefix("```"), let n = t.firstIndex(where: \.isNewline) {
            t = String(t[n...]).trimmingCharacters(in: .whitespacesAndNewlines)
            if t.hasSuffix("```") { t = String(t.dropLast(3)).trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        // 「--- のあとに、こちらへの質問」が付くことがある（2026-12-26 の試し）。
        if let r = t.range(of: "\n---", options: .backwards), t[r.upperBound...].contains(where: { "？?".contains($0) }), t[r.upperBound...].count < 200 {
            t = String(t[..<r.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return t
    }
}

/// 読める長さ（4,096 個）に会話を収める: 古いやりとりから落とす。落とすときは半分近くまでまとめて落とす（毎回 1 つずつ
/// 落とすと、そのたびに全部読み直しになる）。
enum TalkWindow {
    /// `sizes`: 1 つずつの大きさ（古い順）。`from`: 前回の始まり。返り値 = 今回の始まり（必ず最後の 1 つは入る）。
    /// `room`: 次のために余裕を空ける（会話）。false = 入るだけ入れる（下書き）。
    static func start(sizes: [Int], fixed: Int, limit: Int, from: Int, room: Bool = true) -> Int {
        guard !sizes.isEmpty else { return 0 }
        var a = min(max(0, from), sizes.count - 1)
        func total(_ a: Int) -> Int { fixed + sizes[a...].reduce(0, +) }
        guard total(a) > limit else { return a }
        while a < sizes.count - 1, total(a) > (room ? limit * 6 / 10 : limit) { a += 1 }
        return a
    }

    /// 前に読んだ並びの続きとして読めるなら、読まなくてよい個数。違う並びなら 0（最初から）。
    static func reuse(fed: [Int32], next: [Int32]) -> Int {
        fed.count < next.count && next.starts(with: fed) ? fed.count : 0
    }
}

/// AI の 1 歩ごとの記録（読む・書く）。
struct TalkStep: Sendable {
    enum Kind: Sendable { case read, write }
    let kind: Kind
    let tokens: Int
    /// この 1 歩にかかった時間と、そのうち計算を頼んで待っていた時間（秒）。
    let wall: Double, compute: Double
}

/// 📊 計器: 速さ・計算していた割合。
struct TalkMeter: Equatable, Sendable {
    private struct Mark: Equatable, Sendable { let end: Double, tokens: Int, wall: Double, compute: Double }
    private var marks: [Mark] = []
    private var clock = 0.0
    private(set) var readTokens = 0, readSeconds = 0.0
    private(set) var writeTokens = 0, writeSeconds = 0.0
    /// 書く速さの推移（0.25 秒ごと、直近 60 個）。
    private(set) var history: [Double] = []
    private var binTokens = 0, binWall = 0.0

    var readRate: Double { readSeconds > 0 ? Double(readTokens) / readSeconds : 0 }
    var writeRate: Double { writeSeconds > 0 ? Double(writeTokens) / writeSeconds : 0 }

    /// 直近 1 秒ほどのうち、計算していた割合（0〜1）。
    var busy: Double {
        let wall = marks.reduce(0) { $0 + $1.wall }
        return wall > 0 ? min(1, marks.reduce(0) { $0 + $1.compute } / wall) : 0
    }

    /// 新しい答えの始まり（推移は続ける）。
    mutating func begin() {
        marks = []; clock = 0
        readTokens = 0; readSeconds = 0; writeTokens = 0; writeSeconds = 0
        binTokens = 0; binWall = 0
    }

    mutating func add(_ s: TalkStep) {
        clock += s.wall
        marks.append(Mark(end: clock, tokens: s.tokens, wall: s.wall, compute: s.compute))
        marks.removeAll { $0.end < clock - 1 }
        switch s.kind {
        case .read: readTokens += s.tokens; readSeconds += s.wall
        case .write:
            writeTokens += s.tokens; writeSeconds += s.wall
            binTokens += s.tokens; binWall += s.wall
            if binWall >= 0.25 {
                history.append(Double(binTokens) / binWall)
                if history.count > 60 { history.removeFirst(history.count - 60) }
                binTokens = 0; binWall = 0
            }
        }
    }
}
