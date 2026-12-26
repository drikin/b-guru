import Foundation

/// 🐶 ビーグルと話す: 画面にも AI にも依らない部分（会話の持ち方・渡し方・計器の計算）。native/mac/Tests で確かめる。

struct TalkMessage: Codable, Identifiable, Equatable, Sendable {
    enum Role: String, Codable, Sendable { case me, beagle }
    var id = UUID()
    var role: Role
    var text: String
    /// 🐾 おまかせの結果（ビーグルの発言に付く）。
    var errand: Errand?
    /// 投稿・チャット・記事・依頼文の下書き（ビーグルの発言に付く。text = 下書き）。
    var act: TalkAct?
    /// ビーグルの答えの単語の番号（次に渡すとき、同じ並びなら読み直さずに済む）。
    var tokens: [Int32]?
    /// 途中で止めた・続けられなかった。
    var cut: Bool?

    /// ビーグルに渡す文。下書きは、出したか・まだかも伝える（「投稿できた？」に答えられるように）。
    var given: String {
        guard let act else { return text }
        let state = act.sent == true ? "本人が確かめて送信済み" : "下書きを見せた。まだ送っていない（本人が「\(act.kind.doit)」を押すと送られる）"
        return "［\(act.kind.short)の下書き: \(state)］\n\(text)"
    }
}

struct TalkAct: Codable, Equatable, Sendable {
    var kind: TalkExport
    var sent: Bool?
    /// できた投稿の番号。
    var post: Int?
    /// チャットに送ったときの印（送り直しても 2 つ出ないよう、同じ印を使う）。
    var client: String?
    /// 投稿を送り始めた時刻。はっきり断られるか、できたと分かるまで残す（途中でアプリが終わっても）: 次に押したら、先に
    /// タイムラインを確かめる。
    var tried: Date?
    /// 届いているかもしれない（直すと、別の文で 2 つ出うる）。
    var maybeSent: Bool { sent != true && (client != nil || tried != nil) }

    /// 送り始めたあとの、同じ文の自分の投稿か。
    static func isSame(_ posted: String, at: String, as text: String, since: Date) -> Bool {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let d = f.date(from: at) ?? ISO8601DateFormatter().date(from: at) else { return false }
        return posted.trimmingCharacters(in: .whitespacesAndNewlines) == text && d > since.addingTimeInterval(-120) // 時計のずれ
    }
}

/// 話し言葉の頼みごと（AI に決めさせず、言い回しで決める: 小さな AI は「できません」と言ったり、したつもりになったりする）。
enum TalkIntent: Equatable, Sendable {
    case talk, research, make(TalkExport)
    /// 出ている下書きへの直し / やめる。
    case revise, drop
    /// 「投稿できた？」: 本当の状態を答える（AI に聞くと、送っていなくても「できたよ」と言う）。
    case status

    static func of(_ s: String, draftShown: Bool = false) -> TalkIntent {
        func has(_ p: String) -> Bool { s.range(of: p, options: [.regularExpression, .caseInsensitive]) != nil }
        // 「〜して」の頼み。「して(い)た」「していい？」「しても」「してくれた」「してない」などは頼みではない。
        let no = "(?!い|る|た|も(?!らえ|らって)|は|から|き(?!て)|あ|な|よ(?!ろ)|しま|くれた|くれて|ほしくない|後悔|って(言|いわ|頼)|分か|わか|みた|みて(い|る|も)|おいた|おいて(い|る|も))"
        let please = "(を|も)?(して\(no)|しといて|しちゃって(?!た|る|い)|お願い|頼む|たのむ|よろしく|したい(です|な|んだけど|んですが|んだ)?[。！!]*\\s*$)"
        let go = "(て\(no)|といて|ちゃって(?!た|る|い)|たい(です|な|んだけど|んですが|んだ)?[。！!]*\\s*$)"
        let end = "[^。]{0,4}[？?]\\s*$"
        if s.count <= 24, has("(投稿|送信|ポスト)(は|って)?(でき|出来|され|し)(た|てる|ている|ました|てます|ています)(か|かな|の|っけ)?[？?]\\s*$|(送れ|送っ|届い)(た|てる|ている|ました|てます)(か|かな|の|っけ)?[？?]\\s*$|(投稿|送信)済み[？?]\\s*$") { return .status }
        let asking = has("(どう|できる|できた|した|いい|良い|大丈夫|べき|かな|思う|くれた)\(end)")
        // 行き先を言った頼みが先（下書きが出ていても「チャットにして」は、送り先を変える頼み）。
        if !asking {
            if has("(調べ|検索し|リサーチし|調査し|ググっ)\(go)") { return .research }
            if has("チャット(に|へ|で)[^。？?]{0,14}((投げ|送っ|書い|流し|聞い|出し|入れ|貼っ)\(go)|(投稿|共有|シェア|送信)\(please))|チャット(用)?に(して|変えて|変更して)") { return .make(.chat) }
            if has("(プロンプト|依頼文)(を|に)?[^。？?]{0,8}((作っ|書い|まとめ)\(go)|\(please))") { return .make(.prompt) }
            if has("記事(に|を|の下書き(を|に)?)\\s*((まとめ|書い|作っ)\(go)|\(please)|変えて)|記事化\(please)") { return .make(.article) }
            if has("(タイムライン|TL)(に|へ|で)[^。？?]{0,14}((投稿|ポスト|シェア|共有|アップ)\(please)|(載せ|上げ|あげ|流し|書い|出し)\(go))") { return .make(.post) }
            if has("(投稿|ポスト)\(please)"), !has("(YouTube|インスタ|Instagram|ブログ|note|ツイッター|Twitter|Threads|フェイスブック|Facebook|\\bX)\\s*(に|へ)") { return .make(.post) }
            if draftShown, has("^投稿(用)?に(して|変えて)") { return .make(.post) }
            if has("^(これ|それ|じゃあ)?[、\\s]*投稿[。！!]?$") { return .make(.post) }
        }
        if draftShown, s.count <= 80 {
            // 下書きを消すのは、それだけを言ったとき（「いらない部分を消して」「やめたほうがいい？」は違う）。
            if has("^(やっぱり?|もう)?[、\\s]*((この)?下書き(は|を)?)?(やめる|やめて|やめとく|やめておく|やめます|キャンセル(して|する|で)?|いらない|取り消(して|す))(ね|わ|よ|です|[。！!])*\\s*$") { return .drop }
            if !asking, wantsEdit(s) { return .revise }
        }
        return .talk
    }

    /// 送り先を変える（元の下書きは要らない）。「チャットにも」「チャットに送って」は、両方ほしい。
    static func replaces(_ s: String) -> Bool { s.range(of: "(チャット|記事|投稿|依頼文|プロンプト)(用)?に(して|変えて|変更して)", options: .regularExpression) != nil }

    static func wantsEdit(_ s: String) -> Bool {
        s.range(of: "教えて", options: .regularExpression) == nil
            && s.range(of: "(短く|長く|もっと|直して|変えて|書き直|言い換え|足して|追加して|付けて|つけて|入れて|消して|削って|抜いて|カジュアル|丁寧|やわらか|柔らか|固く|硬く|敬語|タメ口|(に|く)して[。！!]?$)", options: .regularExpression) != nil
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

/// 相談の出口。
enum TalkExport: String, Codable, CaseIterable, Identifiable, Sendable {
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
    /// カードのボタン。
    var doit: String { switch self { case .post, .article: "投稿する"; case .chat: "チャットに送る"; case .prompt: "コピー" } }
    /// 誰が見るか。
    var place: String { switch self { case .post, .article: "タイムライン（会員みんなに見えます）"; case .chat: "チャット（会員みんなに見えます）"; case .prompt: "コピーして、ほかの AI に貼ります" } }
    var short: String {
        switch self { case .post: "投稿"; case .chat: "チャット"; case .article: "記事"; case .prompt: "AI への依頼文" }
    }
    var icon: String {
        switch self { case .post: "square.and.pencil"; case .chat: "bubble.left"; case .article: "doc.text"; case .prompt: "sparkles" }
    }
    var maxTokens: Int { switch self { case .chat: 200; case .post: 450; case .article: 1000; case .prompt: 900 } }

    /// 会話の最後に足す頼みごと。`said` = 本人がどう頼んだか。
    func ask(_ said: String?) -> String {
        guard let said else { return ask }
        return ask + "\n本人の頼み方:「\(said.prefix(600))」。載せる文がその中に書いてあれば、それをほぼそのまま使います。中身や長さの希望があれば、上の決まりより優先します。"
    }

    /// 出ている下書きを直す。
    static func revise(_ draft: String, _ said: String) -> String {
        "次の下書きを、頼みのとおりに直してください。頼まれていない所は変えず、直した下書きの文だけを出してください。\n\n頼み: \(said)\n\n下書き:\n\(draft)"
    }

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
    static func day(_ today: Date, _ timeZone: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ja_JP"); f.timeZone = timeZone; f.dateFormat = "yyyy年M月d日（E）"
        return f.string(from: today)
    }

    /// 会話のときの役。`notes` = 前から覚えていること。
    static func system(today: Date, notes: String = "", timeZone: TimeZone = .current) -> String {
        """
        あなたは「ビーグル」。B-guru という集まりのマスコットの犬で、頼れる相談相手です。親しみのある日本語の話し言葉で答えます。

        話し方:
        ・これまでの会話で分かっていること（相手の条件・好み・決めたこと）を必ず踏まえ、同じことを聞き返さない。
        ・「それ」「さっきの」「2 つ目」は、会話の中の何のことかを読み取って答える。
        ・まず結論や具体的な答えを言う。どちらがいいか聞かれたら、相手の条件に合わせて 1 つに決め、理由を短く言う。
        ・毎回 3 択にしない。質問で終えるのは、それが無いと答えられないときだけ。
        ・ふだんは 200 字まで。絵文字は多くて 1 つ。
        ・製品の細かい性能や最近のことなど、確かでないことは作らず「確かじゃない」と言い、「調べて」と言ってもらえば調べられると伝える。

        できること: 相手が「タイムラインに投稿して」「チャットに送って」と言えば下書きを出し、相手が確かめて送れます。「調べて」と言えば調べます。できないとは言わないこと。ただし、自分で「投稿した」「送った」とは言わないこと（送るのは相手）。

        今日は \(day(today, timeZone))。
        """ + (notes.isEmpty ? "" : "\n\n前から覚えていること:\n\(notes)")
    }

    /// 下書きのときの役。覚え書きは渡さない（本人が今回話していないことを、人に見える文に入れない）。
    static func writer(today: Date, timeZone: TimeZone = .current) -> String {
        "あなたは、相談した本人の代わりに文を書く書き手です。会話に出たことだけを使い、日本語で書きます。頼まれた文だけを出し、返事や説明は書きません。今日は \(day(today, timeZone))。"
    }

    /// 会話の流れを知らなくても分かる 1 文に直してもらう（🐾 おまかせの目標）。
    static func standalone(_ ask: String) -> String {
        "次の頼みごとを、ここまでの会話を知らない人にも分かる 1 文に書き直してください。「それ」「さっきの」などは、会話に出た物の名前や条件に置き換えます。会話と関係のない頼みなら、そのまま書きます。書き直した文だけを出してください。\n頼みごと: \(ask)"
    }

    /// 直した 1 文として使えるか。だめなら元の頼みのまま。
    static func cleanGoal(_ s: String, or ask: String) -> String {
        let line = s.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        let t = String(line.unicodeScalars.filter { !($0.properties.isEmojiPresentation) }).trimmingCharacters(in: CharacterSet(charactersIn: " 　「」"))
        return t.count < 4 || t.count > 200 ? ask : t
    }

    /// 相手の発言だけから、次に役立つことを抜き出す。
    static func remember(_ said: [String]) -> String {
        """
        ある人の発言:
        \(said.map { "「\($0.prefix(300))」" }.joined(separator: "\n").suffix(4000))

        この人と次に話すときに役立つこと（好み・持ち物・家族・予定・取り組んでいること・決めたこと）を、「・」で始まる短い行で 5 行まで抜き出してください。本人が言ったことだけを書きます。質問や頼みごと、一時的なこと、推測は書きません。何も無ければ「なし」とだけ書きます。
        """
    }

    static let notesMax = 12

    /// 覚える元になる発言か（質問や頼みごとは、覚えても次に役立たない）。
    static func worthNoting(_ s: String) -> Bool {
        TalkIntent.of(s) == .talk && s.range(of: "[？?]\\s*$|(教えて|作って|考えて|まとめて|お願い|どうしたらいい|どう思う)[。！!]?\\s*$", options: .regularExpression) == nil
    }

    /// 新しく分かったことを上に、前からのものを下に。似た行は新しいほうだけ残し、古いものから落とす。
    static func mergeNotes(_ old: String, _ said: String) -> String {
        func lines(_ s: String) -> [String] {
            s.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " 　・*-•")) }
                .filter { t in !t.isEmpty && t != "なし" && !t.hasPrefix("#") && t.count <= 100
                    && t.range(of: "(尋ね|聞い|依頼し|頼ん|質問し|求め)(た|ている)。?$|[？?]$|(作って|調べて|教えて|調べる|作成する)。?$", options: .regularExpression) == nil }
        }
        var out: [String] = []
        for t in lines(said).prefix(5) + lines(old) {
            let g = ErrandLogic.grams(t)
            let same = out.contains { o in let h = ErrandLogic.grams(o); return o == t || (!g.isEmpty && Double(g.intersection(h).count) >= 0.6 * Double(min(g.count, h.count))) }
            if !same { out.append(t) }
            if out.count == notesMax { break }
        }
        return out.map { "・" + $0 }.joined(separator: "\n")
    }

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
