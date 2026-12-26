import CryptoKit
import XCTest

/// 🐶 ビーグルと話す: 部品の受け取りと組み立て・単語分け・会話の収め方・計器。
final class BeagleTalkTests: XCTestCase {
    private var dir: URL!
    override func setUp() { dir = FileManager.default.temporaryDirectory.appendingPathComponent("beagle-\(UUID().uuidString)") }
    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    // MARK: 受け取りと組み立て（4 単語・2 層・1 層 2 バイトの小さな模型）

    private let shape = GemmaModelStore.Shape(vocab: 4, layers: 2, row: 2, record: 16)
    private let raw = Data(0..<16), scales = Data(100..<132)
    /// 単語 t の記録 = 層 0 の 2 バイト・層 1 の 2 バイト・倍率 4 バイト × 2・余り 4 バイト。
    private var built: Data {
        var d = Data()
        for t in 0..<4 {
            d += raw[(t * 2)..<(t * 2 + 2)] + raw[(8 + t * 2)..<(10 + t * 2)]
            d += scales[(t * 4)..<(t * 4 + 4)] + scales[(16 + t * 4)..<(20 + t * 4)] + Data(count: 4)
        }
        return d
    }
    private func sha(_ d: Data) -> String { GemmaModelStore.hex(SHA256.hash(data: d)) }

    private func spec(pleSha: String? = nil, version: String = "v1") throws -> (GemmaModelSpec, [Data]) {
        let blobs = [Data(raw[0..<8]), Data(raw[8..<16]), scales, Data("hash".utf8)]
        let at = [("ple.raw", 0), ("ple.raw", 8), ("ple.scales", 0), ("main.hash", 0)]
        let parts = zip(blobs, at).map { ["file": $1.0, "at": $1.1, "from": 0, "size": $0.count, "sha": sha($0)] as [String: Any] }
        let j: [String: Any] = ["version": version, "url": "https://example.com/m", "pleSha": pleSha ?? sha(built), "parts": parts]
        return (try JSONDecoder().decode(GemmaModelSpec.self, from: JSONSerialization.data(withJSONObject: j)), blobs)
    }
    private func temp(_ d: Data) throws -> URL {
        let u = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try d.write(to: u)
        addTeardownBlock { try? FileManager.default.removeItem(at: u) }
        return u
    }

    func testPartsArriveInAnyOrderAndSurviveARestart() throws {
        let (s, blobs) = try spec()
        let a = GemmaModelStore(folder: dir, spec: s, shape: shape)
        try a.prepare()
        try a.place(1, from: temp(blobs[1]))
        try a.place(3, from: temp(blobs[3]))
        XCTAssertThrowsError(try a.finish())
        // アプリを開き直した
        let b = GemmaModelStore(folder: dir, spec: s, shape: shape)
        XCTAssertEqual(b.missing, [0, 2])
        XCTAssertEqual(b.doneBytes, 12)
        try b.prepare() // 途中の分は消さない
        try b.place(2, from: temp(blobs[2]))
        try b.place(0, from: temp(blobs[0]))
        XCTAssertFalse(b.isReady)
        try b.finish()
        XCTAssertTrue(b.isReady)
        XCTAssertEqual(try Data(contentsOf: b.url("ple.bin")), built)
        XCTAssertEqual(try Data(contentsOf: b.url("main.hash")), Data("hash".utf8))
        XCTAssertTrue(b.url("main.hash").path.contains(GemmaModelStore.program))
        XCTAssertFalse(FileManager.default.fileExists(atPath: b.url("ple.raw").path), "組み立て前の分が残っている")
        XCTAssertTrue(GemmaModelStore(folder: dir, spec: s, shape: shape).isReady)
    }

    func testWrongBytesAreRefused() throws {
        let (s, blobs) = try spec()
        let a = GemmaModelStore(folder: dir, spec: s, shape: shape)
        try a.prepare()
        var bad = blobs[0]; bad[3] ^= 1
        XCTAssertThrowsError(try a.place(0, from: temp(bad))) { XCTAssertEqual($0 as? GemmaModelStore.Failure, .badPart(0)) }
        XCTAssertThrowsError(try a.place(0, from: temp(blobs[0].dropLast())))
        XCTAssertEqual(a.missing.count, 4)
        XCTAssertFalse(FileManager.default.fileExists(atPath: a.url("ple.raw").path), "確かめる前に書いている")
    }

    func testBadResultIsNotReady() throws {
        let (s, blobs) = try spec(pleSha: String(repeating: "0", count: 64))
        let a = GemmaModelStore(folder: dir, spec: s, shape: shape)
        try a.prepare()
        for i in blobs.indices { try a.place(i, from: temp(blobs[i])) }
        XCTAssertThrowsError(try a.finish()) { XCTAssertEqual($0 as? GemmaModelStore.Failure, .badResult) }
        XCTAssertFalse(a.isReady)
    }

    func testAnotherVersionStartsOver() throws {
        let (s, blobs) = try spec()
        let a = GemmaModelStore(folder: dir, spec: s, shape: shape)
        try a.prepare()
        try a.place(0, from: temp(blobs[0]))
        let b = GemmaModelStore(folder: dir, spec: try spec(version: "v2").0, shape: shape)
        XCTAssertEqual(b.missing.count, 4)
        try b.prepare()
        XCTAssertFalse(FileManager.default.fileExists(atPath: b.url("ple.raw").path))
    }

    // MARK: 受け取り（偽の配布元）

    private func download(_ s: GemmaModelSpec, _ go: (GemmaDownloader) -> Void) -> (GemmaModelStore, last: String) {
        let store = GemmaModelStore(folder: dir, spec: s, shape: shape)
        let end = expectation(description: "終わり")
        let last = Last()
        let d = GemmaDownloader(store: store, background: false, protocols: [FakeSource.self]) { u in
            switch u {
            case .ready: last.text = "ready"; end.fulfill()
            case .failed(let m): last.text = m; end.fulfill()
            default: break
            }
        }
        go(d)
        wait(for: [end], timeout: 20)
        return (store, last.text)
    }
    private final class Last: @unchecked Sendable { var text = "" }

    /// 元のファイル 1 本の中に部品を並べた一覧。
    private func remote() throws -> GemmaModelSpec {
        let (_, blobs) = try spec()
        var file = Data([9, 9, 9]), parts: [[String: Any]] = []
        for (b, at) in zip(blobs, [("ple.raw", 0), ("ple.raw", 8), ("ple.scales", 0), ("main.hash", 0)]) {
            parts.append(["file": at.0, "at": at.1, "from": file.count, "size": b.count, "sha": sha(b)])
            file += b
        }
        FakeSource.reset(file)
        return try JSONDecoder().decode(GemmaModelSpec.self, from: JSONSerialization.data(withJSONObject: ["version": "v1", "url": "https://example.com/m", "pleSha": sha(built), "parts": parts]))
    }

    func testStartedTwiceAsksForEachPartOnce() throws {
        let (store, last) = download(try remote()) { $0.start(cellular: true); $0.start(cellular: true) }
        XCTAssertEqual(last, "ready")
        XCTAssertTrue(store.isReady)
        XCTAssertEqual(FakeSource.count, 4, "同じ部分を二重に頼んでいる")
    }

    func testPauseThenStartFinishes() throws {
        let (store, last) = download(try remote()) { $0.start(cellular: false); $0.stop(); $0.start(cellular: false) }
        XCTAssertEqual(last, "ready")
        XCTAssertTrue(store.isReady)
    }

    func testBusySourceIsAskedAgain() throws {
        let s = try remote()
        FakeSource.answer(first: 2, with: 503)
        XCTAssertEqual(download(s) { $0.start(cellular: true) }.last, "ready")
        XCTAssertEqual(FakeSource.count, 6)
    }

    func testWholeFileInsteadOfAPartIsRefusedAtOnce() throws {
        let s = try remote()
        FakeSource.answer(first: 99, with: 200)
        let (store, last) = download(s) { $0.start(cellular: true) }
        XCTAssertNotEqual(last, "ready")
        XCTAssertFalse(store.isReady)
        XCTAssertLessThanOrEqual(FakeSource.count, 4, "やり直して通信を使っている")
    }

    /// 実際の一覧: すき間も重なりもなく、大きさが合う。
    func testRealPartList() throws {
        let u = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../ios/Resources/gemma-model.json")
        let s = try JSONDecoder().decode(GemmaModelSpec.self, from: Data(contentsOf: u))
        var sizes: [String: Int] = [:]
        for (file, parts) in Dictionary(grouping: s.parts, by: \.file) {
            var at = 0
            for p in parts.sorted(by: { $0.at < $1.at }) { XCTAssertEqual(p.at, at, file); at += p.size }
            sizes[file] = at
        }
        XCTAssertEqual(sizes["ple.raw"], 262144 * 35 * 128)
        XCTAssertEqual(sizes["ple.scales"], 262144 * 35 * 4)
        XCTAssertEqual(sizes["embed.bin"], 262144 * (384 + 4))
        XCTAssertEqual(sizes["rope.bin"], 1536)
        XCTAssertTrue(s.parts.allSatisfy { $0.sha.count == 64 })
        XCTAssertTrue(s.url.absoluteString.range(of: "^https://huggingface.co/litert-community/.*/resolve/[0-9a-f]{40}/", options: .regularExpression) != nil, "版が固定されていない")
    }

    // MARK: 単語分け

    private func tokenizer() throws -> GemmaTokenizer {
        func piece(_ s: String, _ score: Float, _ type: UInt8) -> Data {
            var body = Data([10, UInt8(s.utf8.count)]) + Data(s.utf8) + Data([21])
            withUnsafeBytes(of: score.bitPattern.littleEndian) { body += Data($0) }
            body += Data([24, type])
            return Data([10, UInt8(body.count)]) + body
        }
        var d = Data()
        for (s, p, t) in [("<unk>", 0, 2), ("<|turn>", 0, 4), ("a", -5, 1), ("b", -5, 1), ("ab", -2, 1), ("ba", -1, 1), ("▁", -3, 1), ("<0xE3>", 0, 6), ("<0x81>", 0, 6), ("<0x82>", 0, 6)] as [(String, Float, UInt8)] { d += piece(s, p, t) }
        return try GemmaTokenizer(spiece: d)
    }

    func testTokenizer() throws {
        let t = try tokenizer()
        XCTAssertEqual(t.encode("ab"), [4])
        XCTAssertEqual(t.encode("aba"), [2, 5], "点の高い組から")
        XCTAssertEqual(t.encode("a b"), [2, 6, 3])
        XCTAssertEqual(t.encode("<|turn>a", allowSpecial: true), [1, 2])
        XCTAssertFalse(t.encode("<|turn>a").contains(1), "人の文の中の区切りを、区切りとして読んでいる")
        // 知らない文字はバイトで。戻すと同じ文字。
        XCTAssertEqual(t.encode("あ"), [7, 8, 9])
        var d = t.decoder()
        XCTAssertEqual([7, 8, 9].map { d.add($0) }, ["", "", "あ"])
        XCTAssertEqual(d.add(6), " ")
        XCTAssertEqual(d.add(9999), "")
        XCTAssertThrowsError(try GemmaTokenizer(spiece: Data([10, 200, 1])))
        XCTAssertThrowsError(try GemmaTokenizer(spiece: Data()))
    }

    // MARK: 会話の収め方

    func testWindow() {
        XCTAssertEqual(TalkWindow.start(sizes: [100, 100], fixed: 50, limit: 1000, from: 0), 0)
        // あふれたら 6 割まで落とす。次はそのまま続けられる。
        let s = Array(repeating: 100, count: 12)
        let a = TalkWindow.start(sizes: s, fixed: 50, limit: 1000, from: 0)
        XCTAssertEqual(a, 7)
        XCTAssertEqual(TalkWindow.start(sizes: s + [100], fixed: 50, limit: 1000, from: a), a)
        // 最後の 1 つは必ず残す。始まりが会話より先（新しい会話）でも落ちない。
        XCTAssertEqual(TalkWindow.start(sizes: [100, 5000], fixed: 50, limit: 1000, from: 0), 1)
        XCTAssertEqual(TalkWindow.start(sizes: [10], fixed: 5, limit: 1000, from: 9), 0)
        XCTAssertEqual(TalkWindow.start(sizes: [], fixed: 5, limit: 1000, from: 9), 0)
    }

    func testDraftsKeepAsMuchAsFits() {
        // 会話は余裕を空けて落とすが、下書きは入るだけ入れる。
        let s = Array(repeating: 100, count: 12)
        XCTAssertEqual(TalkWindow.start(sizes: s, fixed: 50, limit: 1000, from: 0, room: false), 3)
    }

    func testReuse() {
        XCTAssertEqual(TalkWindow.reuse(fed: [1, 2], next: [1, 2, 3]), 2)
        XCTAssertEqual(TalkWindow.reuse(fed: [1, 2], next: [1, 2]), 0, "1 つは読まないと次が出ない")
        XCTAssertEqual(TalkWindow.reuse(fed: [1, 9], next: [1, 2, 3]), 0)
        XCTAssertEqual(TalkWindow.reuse(fed: [], next: [1]), 0)
    }

    // MARK: 文

    func testCleaning() {
        XCTAssertEqual(TalkPrompts.cleanWord("「ヘルムホルツ共鳴」\n説明"), "ヘルムホルツ共鳴")
        XCTAssertNil(TalkPrompts.cleanWord("。\n"))
        XCTAssertNil(TalkPrompts.cleanWord(String(repeating: "あ", count: 31)))
        XCTAssertEqual(TalkPrompts.cleanDraft("```markdown\n# 題\n本文\n```"), "# 題\n本文")
        XCTAssertEqual(TalkPrompts.cleanDraft("本文\n\n---\n\n**質問**\nどこが気になる？"), "本文")
        XCTAssertEqual(TalkPrompts.cleanDraft("上\n\n---\n\n下"), "上\n\n---\n\n下", "本文の区切り線を消している")
    }

    // MARK: 話し言葉の頼みごと

    func testIntent() {
        func t(_ s: String, _ want: TalkIntent, draft: Bool = false, line: UInt = #line) { XCTAssertEqual(TalkIntent.of(s, draftShown: draft), want, s, line: line) }
        for s in ["タイムラインに投稿して", "それ、投稿したいんだけど。タイムラインに投稿して。", "投稿しておいて", "TLに上げて", "タイムラインに載せて", "今日は寒いって投稿して", "これを投稿してください", "投稿お願い", "投稿したい", "投稿してくれる？", "タイムラインに書いて", "投稿をお願いします", "投稿しちゃって", "投稿してもらえますか？", "タイムラインにシェアして", "YouTube の話を投稿して", "投稿頼む", "これ投稿", "タイムラインにアップして"] { t(s, .make(.post)) }
        for s in ["チャットに送って", "チャットに投稿して", "みんなに聞きたいからチャットに投げて", "チャットで聞いて", "チャットで共有して", "チャットに貼って", "チャットにも送って"] { t(s, .make(.chat)) }
        for s in ["記事にして", "これを記事にまとめて", "記事を書いて"] { t(s, .make(.article)) }
        for s in ["ChatGPT に渡すプロンプトを作って", "依頼文にして"] { t(s, .make(.prompt)) }
        for s in ["それについて調べて", "明日の天気を調べて", "調べてみて", "ちょっと調べておいて", "GR IV を検索して", "調べてくれる？"] { t(s, .research) }
        // 頼みではない
        for s in ["投稿できた？", "もう投稿した？", "投稿されてる？", "送れた？", "投稿できたかな？", "投稿できましたか？", "投稿しましたか？", "投稿済み？"] { t(s, .status); t(s, .status, draft: true) }
        for s in ["投稿していい？", "これ投稿しても大丈夫かな？", "昨日タイムラインに投稿したんだけど反応がない", "投稿しているうちに慣れた", "自分で調べてみたけど分からない", "もう調べてある", "YouTube に投稿したいけどネタがない", "チャットに送ったら怒られた", "記事を読んだ", "タイムラインを見てる", "どっちがいいと思う？", "京都に行くんだ", "投稿してくれてありがとう", "投稿してくれた？", "投稿してないよ", "投稿してよかった", "投稿したいけど怖い", "調べてないけど", "彼が調べてくれた", "この記事を短くして", "チャットに送っても大丈夫？", "投稿してほしくない", "投稿して後悔した", "投稿してって言われた", "調べて分かったんだけど"] { t(s, .talk) }
        // 下書きが出ているとき
        for s in ["もっと短くして", "カジュアルにして", "最後の一文を消して", "予算の話も入れて", "敬語で書き直して"] { t(s, .revise, draft: true) }
        for s in ["やっぱりやめる", "やめて", "キャンセルして", "いらない。"] { t(s, .drop, draft: true) }
        for s in ["やめたほうがいいかな？", "いらない部分を消して", "キャンセル料の話を入れて", "取り消し線を付けて"] { XCTAssertNotEqual(TalkIntent.of(s, draftShown: true), .drop, s) }
        for s in ["チャットにして", "短くしてチャットに送って"] { t(s, .make(.chat), draft: true) }
        t("記事にして", .make(.article), draft: true)
        t("この記事を短くして", .revise, draft: true)
        for s in ["もっと教えて", "丁寧に教えてくれてありがとう"] { t(s, .talk, draft: true) }
        // 「〜にして」だけが元の下書きを置き換える。「〜にも」「〜に送って」は両方残す。
        for s in ["チャットにして", "記事に変えて"] { XCTAssertTrue(TalkIntent.replaces(s), s) }
        for s in ["チャットにも送って", "チャットに送って", "プロンプトも作って", "記事にもして"] { XCTAssertFalse(TalkIntent.replaces(s), s) }
        t("投稿して", .make(.post), draft: true)
        t("これでいいかな？", .talk, draft: true)
        t("GR IV の弱点も調べて", .research, draft: true)
        t("もっと短くして", .talk)
    }

    func testDraftStateIsTold() {
        var m = TalkMessage(role: .beagle, text: "本文", act: TalkAct(kind: .post))
        XCTAssertTrue(m.given.contains("まだ送っていない"))
        XCTAssertTrue(m.given.contains("本文"))
        m.act?.sent = true
        XCTAssertTrue(m.given.contains("送信済み"))
        XCTAssertEqual(TalkMessage(role: .me, text: "a").given, "a")
        XCTAssertTrue(TalkExport.post.ask("短めに投稿して").contains("短めに投稿して"))
        XCTAssertEqual(TalkExport.post.ask(nil), TalkExport.post.ask)
    }

    func testSamePostOnlyAfterItWasSent() {
        let t = Date(timeIntervalSince1970: 1_798_000_000), f = ISO8601DateFormatter()
        func at(_ d: TimeInterval) -> String { f.string(from: t.addingTimeInterval(d)) }
        XCTAssertTrue(TalkAct.isSame(" おはよう\n", at: at(3), as: "おはよう", since: t))
        XCTAssertFalse(TalkAct.isSame("おはよう", at: at(-86_400), as: "おはよう", since: t), "昨日の同じ文を、今の投稿とみなしている")
        XCTAssertFalse(TalkAct.isSame("おはよう！", at: at(3), as: "おはよう", since: t))
        XCTAssertFalse(TalkAct.isSame("おはよう", at: "壊れた日付", as: "おはよう", since: t))
        XCTAssertTrue(TalkAct.isSame("おはよう", at: "2026-12-22T06:26:43.123Z", as: "おはよう", since: Date(timeIntervalSince1970: 1_797_920_000)))
        XCTAssertTrue(TalkAct(kind: .post, tried: t).maybeSent)
        XCTAssertFalse(TalkAct(kind: .post, sent: true, tried: t).maybeSent)
    }

    func testNotes() {
        XCTAssertEqual(TalkPrompts.mergeNotes("", "・娘と京都に行く\n- なし\n# 見出し\n・雨の日の過ごし方を尋ねた"), "・娘と京都に行く")
        let m = TalkPrompts.mergeNotes("・来週、娘と京都に行く\n・猫を飼っている", "・娘と京都に行くのは再来週")
        XCTAssertEqual(m.split(separator: "\n").count, 2, "似た行が 2 つ残っている: \(m)")
        XCTAssertTrue(m.hasPrefix("・娘と京都に行くのは再来週"))
        let many = (0..<40).map { "・\(["赤", "青", "緑", "白", "黒"][$0 % 5])\(String(repeating: "あいうえおかきくけこ".dropFirst($0 % 10).first!, count: 3))\($0)番" }.joined(separator: "\n")
        XCTAssertLessThanOrEqual(TalkPrompts.mergeNotes(many, "・新しいこと").split(separator: "\n").count, TalkPrompts.notesMax)
        XCTAssertTrue(TalkPrompts.mergeNotes(many, "・新しいこと").hasPrefix("・新しいこと"))
        XCTAssertFalse(TalkPrompts.writer(today: .now).contains("覚えて"))
        XCTAssertTrue(TalkPrompts.system(today: .now, notes: "・猫").contains("前から覚えていること:\n・猫"))
    }

    func testWhatIsWorthNoting() {
        for s in ["来週、娘と京都に行くんだ。", "GR IV にする。"] { XCTAssertTrue(TalkPrompts.worthNoting(s), s) }
        for s in ["雨の日はどうしたらいい？", "2 日目の予定を作って。", "投稿して", "それについて調べて"] { XCTAssertFalse(TalkPrompts.worthNoting(s), s) }
        XCTAssertEqual(TalkPrompts.mergeNotes("", "・雨の日はどうしたらいい？\n・2日目の予定を作って\n・明日の天気を調べる"), "")
    }

    func testGoal() {
        XCTAssertEqual(TalkPrompts.cleanGoal("「RX100 VII と GR IV を比べてください。」🔍\n補足", or: "x"), "RX100 VII と GR IV を比べてください。")
        XCTAssertEqual(TalkPrompts.cleanGoal("", or: "元の頼み"), "元の頼み")
        XCTAssertEqual(TalkPrompts.cleanGoal(String(repeating: "あ", count: 300), or: "元の頼み"), "元の頼み")
    }

    // MARK: 💬 チャットの @ビーグル

    /// サーバと同じ例文の表で、同じ判定になる。
    func testRemindersStayWithTheServer() throws {
        struct Examples: Decodable { let reminder: [String], other: [String] }
        let u = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/lib/__tests__/fixtures/beagle-reminder-examples.json")
        let e = try JSONDecoder().decode(Examples.self, from: Data(contentsOf: u))
        XCTAssertGreaterThan(e.reminder.count, 10)
        for s in e.reminder { XCTAssertTrue(ChatCall.needsServer(s), s) }
        for s in e.other { XCTAssertFalse(ChatCall.needsServer(s), s) }
        for s in ["昨日の M-1 誰が優勝した？", "GR IV っていくら？", "今日のニュース教えて", "iPhone の発売日は？"] { XCTAssertTrue(ChatCall.needsServer(s), s) }
        XCTAssertTrue(ChatCall.needsServer("訳して: " + String(repeating: "long text ", count: 60)))
    }

    func testChatPrompt() {
        let r = (0..<30).map { ChatCall.Line(name: "人\($0)", text: String(repeating: "あ", count: 400), mine: $0 == 29) }
        let p = ChatCall.prompt("それ何？", asker: "たろう", recent: r, posts: r, facts: String(repeating: "い", count: 5000))
        XCTAssertLessThan(p.count, 6500, "読める長さを超える")
        XCTAssertTrue(p.contains("ビーグル（あなた）"))
        XCTAssertFalse(p.contains("人10: "), "古いやりとりまで入れている")
        let sum = ChatCall.prompt("ここまでをまとめて", asker: "た", recent: r, posts: r, facts: nil)
        XCTAssertTrue(sum.contains("人0: ") && sum.count < 5000, "まとめに、やりとり全部が入っていない")
        XCTAssertTrue(p.hasSuffix("【たろうさんからビーグルへ】\nそれ何？"))
        XCTAssertEqual(ChatCall.prompt("", asker: "た", recent: [], posts: [], facts: nil), "【たさんからビーグルへ】\nビーグル！")
    }

    func testChatAnswerIsCleaned() {
        XCTAssertEqual(ChatCall.clean("ビーグル（あなた）: **391** だわん。 @たろう https://example.com/x", complete: true), "391 だわん。 たろう")
        XCTAssertNil(ChatCall.clean("一つめ。二つめの途中", complete: false), "途中までの答えで、サーバの答えをふさいでいる")
        XCTAssertNil(ChatCall.clean("途中だけ", complete: false))
        XCTAssertEqual(ChatCall.clean("じろうさん、GR IV がおすすめわん。", complete: true), "GR IV がおすすめわん。")
        XCTAssertEqual(ChatCall.clean("たろうさん、じろうさんが来るわん。", complete: true), "たろうさん、じろうさんが来るわん。", "1 人目の名前が消えた")
        XCTAssertEqual(ChatCall.clean("ごろうさんから、オフ会は何人来るか聞かれたわん。\n4人くらいわん。", complete: true), "4人くらいわん。")
        XCTAssertEqual(ChatCall.clean("調べた結果、actor は仕組みわん。\n（出どころ：公式ドキュメント）", complete: true, looked: false), "actor は仕組みわん。")
        XCTAssertEqual(ChatCall.clean("音が出る現象わん（出どころ：Wikipedia）", complete: true), "音が出る現象わん（出どころ：Wikipedia）")
        XCTAssertEqual(ChatCall.clean("たろうさんが18時と言っていたわん。", complete: true), "たろうさんが18時と言っていたわん。")
        XCTAssertNil(ChatCall.clean("  ", complete: true))
        XCTAssertNil(ChatCall.clean(String(repeating: "長い文。", count: 300), complete: true))
        XCTAssertTrue(ChatCall.system(today: Date(timeIntervalSince1970: 1_798_000_000), timeZone: TimeZone(identifier: "Asia/Tokyo")!).contains("2026年12月23日"))
    }

    // MARK: 🐾 おまかせ

    func testKeys() {
        XCTAssertEqual(ErrandLogic.keys("ビーグルという犬種の歴史と、飼うときに気をつけること"), ["ビーグル", "犬種"])
        XCTAssertEqual(ErrandLogic.keys("35mm のレンズでスナップを撮るコツ"), ["レンズ", "スナップ"], "単位を調べる言葉にしている")
        XCTAssertEqual(ErrandLogic.keys("Neural Engine って何？"), ["Neural Engine"])
        XCTAssertEqual(ErrandLogic.keys("B-guru で話題のカメラ"), ["カメラ"])
        XCTAssertEqual(ErrandLogic.keys("おすすめの方法"), [])
    }

    func testPlanReading() {
        let p = ErrandLogic.parse("了解です\n1. 百科事典｜自転車\n・B-guru | 通勤\n百科事典｜自転車\n天気｜東京\nネット｜何か\n百科事典｜言葉\nB-guru｜「言葉」か「百科」")
        XCTAssertEqual(p.map(\.tool), [.wikipedia, .timeline, .weather])
        XCTAssertEqual(p.map(\.word), ["自転車", "通勤", "東京"])
        XCTAssertEqual(ErrandLogic.parse("十分"), [])
        XCTAssertEqual(ErrandLogic.parse("1. 百科事典｜iPhone 17\n2. B-guru｜4K\n百科事典｜M5").map(\.word), ["iPhone 17", "4K", "M5"], "言葉の数字が消えている")
        // 肝心な言葉と、B-guru の中は必ず調べる。AI が形を外しても、計画は空にならない。
        let q = ErrandLogic.plan("ビーグルの歴史をまとめて", said: "百科事典｜犬種")
        XCTAssertEqual(q.map { "\($0.tool.said)｜\($0.word)" }, ["百科事典｜ビーグル", "百科事典｜犬種", "B-guru｜ビーグル"])
        XCTAssertEqual(ErrandLogic.plan("ビーグルの歴史をまとめて", said: "わかりました！").count, 2)
        XCTAssertLessThanOrEqual(ErrandLogic.plan("ビーグル", said: "百科事典｜あ\n百科事典｜い\n百科事典｜う\n百科事典｜え").count, 5)
    }

    func testWeatherPlanAndNext() {
        let w = ErrandLogic.plan("明日の東京は撮影に向いてる？", said: "百科事典｜東京\nB-guru｜東京の撮影情報\n天気｜東京の天気")
        XCTAssertEqual(w.map { "\($0.tool.said)｜\($0.word)" }, ["B-guru｜東京の撮影情報", "天気｜東京"])
        let done = [ErrandStep(tool: .wikipedia, word: "録音部屋")]
        XCTAssertEqual(ErrandLogic.next("録音部屋の反響を減らす", said: "十分", done: done)?.word, "反響")
        XCTAssertEqual(ErrandLogic.next("録音部屋の反響を減らす", said: "B-guru｜吸音パネル", done: done)?.word, "吸音パネル")
        XCTAssertNil(ErrandLogic.next("ビーグルって何？", said: "十分", done: [ErrandStep(tool: .wikipedia, word: "ビーグル")]))
    }

    func testUnrelatedArticlesAreLeftOut() {
        let body = "渋谷は東京の街である。駅を中心に栄えている場所として知られる。\n== 歴史 ==\n江戸時代から続く。ビーグルという犬種の歴史とは関係がないが長い話が続く。\n== 脚注 ==\nビーグルの歴史"
        XCTAssertNil(ErrandLogic.excerpt(title: "集会", body: "仏教の経典にも合議で決めることが書かれている、という説明。", word: "オフ会", goal: "渋谷でオフ会を開く"))
        let x = ErrandLogic.excerpt(title: "渋谷", body: body, word: "渋谷", goal: "ビーグルという犬種の歴史")
        XCTAssertTrue(x!.contains("〔歴史〕"))
        XCTAssertFalse(x!.contains("脚注"))
        XCTAssertNil(ErrandLogic.excerpt(title: "空", body: "", word: "空", goal: "空"))
        XCTAssertLessThanOrEqual(ErrandLogic.excerpt(title: "長", body: String(repeating: "長い文章です。\n", count: 900), word: "長", goal: "長い文章")!.count, 1800)
    }

    func testPostsAreRankedAndNotRepeated() {
        func p(_ id: Int, _ t: String) -> ErrandSource { ErrandSource(title: "人", text: t, post: id) }
        let r = ErrandLogic.best([p(1, "天気の話"), p(2, "吸音パネルで反響が減った"), p(2, "吸音パネルで反響が減った"), p(3, String(repeating: "吸音", count: 600))], goal: "反響を減らす吸音", word: "吸音")
        XCTAssertEqual(r.first?.post, 2)
        XCTAssertEqual(r.filter { $0.post == 2 }.count, 1)
        XCTAssertTrue(r.allSatisfy { $0.text.count <= 500 })
        XCTAssertEqual(ErrandLogic.searchWords("カメラ 新製品"), ["カメラ", "新製品"])
        XCTAssertEqual(ErrandLogic.searchWords("猫"), ["猫"])
        XCTAssertEqual(ErrandLogic.searchWords("猫の注意点"), ["猫"])
        XCTAssertEqual(ErrandLogic.searchWords("iPhone 17"), ["iPhone 17"])
        XCTAssertEqual(ErrandLogic.keys("iPhone 17 のカメラの特徴"), ["iPhone 17", "カメラ"])
        XCTAssertNotNil(ErrandLogic.excerpt(title: "ネコ", body: "ネコ（猫）は、狭義には食肉目ネコ科の動物で、家畜として飼われている。", word: "猫", goal: "猫を飼うときに気をつけること"))
    }

    func testFactReading() {
        for s in ["なし", "・なし", "- なし", "**なし**", "「なし」", ""] { XCTAssertNil(ErrandLogic.fact(s), s) }
        XCTAssertEqual(ErrandLogic.fact("・直接日光に当てない。\n・なし\n* 目標に役立つ事実はありません。"), "・直接日光に当てない。")
        XCTAssertNil(ErrandLogic.fact("* 目標に直接役立つ事実が資料にはありません。"))
        XCTAssertEqual(ErrandLogic.fact(" ・反響が減った\n"), "・反響が減った")
        XCTAssertEqual(["今日の天気", "明日の天気", "あさっては？"].map(ErrandLogic.day), [0, 1, 2])
    }

    func testErrandIsKeptWithTheTalk() throws {
        let e = Errand(goal: "g", steps: [ErrandStep(tool: .timeline, word: "w", state: .found)], facts: [ErrandFact(title: "t", text: "x", post: 3)], result: "r")
        XCTAssertTrue(e.usesPosts)
        let m = TalkMessage(role: .beagle, text: "r", errand: e)
        let back = try JSONDecoder().decode(TalkMessage.self, from: JSONEncoder().encode(m))
        XCTAssertEqual(back.errand?.facts, e.facts)
        // 0.3.24 の相談（おまかせの無い形・🔎 の跡つき）も読める。
        let old = #"{"id":"5F3C2B0E-7C0B-4E55-9C6B-0C1B7D6B9A11","role":"me","text":"a","searched":"x","sources":[{"title":"t","text":"u","url":"https://ja.wikipedia.org/wiki/x"}]}"#
        XCTAssertEqual(try JSONDecoder().decode(TalkMessage.self, from: Data(old.utf8)).text, "a")
    }

    // MARK: 計器

    func testMeter() {
        var m = TalkMeter()
        XCTAssertEqual(m.busy, 0)
        m.begin()
        m.add(TalkStep(kind: .read, tokens: 128, wall: 0.1, compute: 0.05))
        XCTAssertEqual(m.readRate, 1280, accuracy: 0.1)
        XCTAssertEqual(m.busy, 0.5, accuracy: 0.001)
        for _ in 0..<200 { m.add(TalkStep(kind: .write, tokens: 1, wall: 0.02, compute: 0.018)) }
        XCTAssertEqual(m.writeRate, 50, accuracy: 0.1)
        XCTAssertEqual(m.busy, 0.9, accuracy: 0.001, "直近 1 秒だけを見る")
        XCTAssertEqual(m.history.count, 15)
        XCTAssertEqual(m.history.last!, 50, accuracy: 0.1)
        for _ in 0..<2000 { m.add(TalkStep(kind: .write, tokens: 1, wall: 0.02, compute: 0.018)) }
        XCTAssertEqual(m.history.count, 60)
        m.begin()
        XCTAssertEqual(m.writeTokens, 0)
        XCTAssertEqual(m.history.count, 60, "推移は続ける")
    }
}

/// Range で部分を返す偽の配布元。
private final class FakeSource: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var file = Data(), asked = 0, odd = 0, code = 206
    static var count: Int { lock.withLock { asked } }
    static func reset(_ d: Data) { lock.withLock { file = d; asked = 0; odd = 0; code = 206 } }
    static func answer(first n: Int, with c: Int) { lock.withLock { odd = n; code = c } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let (status, whole) = Self.lock.withLock { () -> (Int, Data) in
            Self.asked += 1
            if Self.odd > 0 { Self.odd -= 1; return (Self.code, Self.file) }
            return (206, Self.file)
        }
        let r = (request.value(forHTTPHeaderField: "Range") ?? "").dropFirst(6).split(separator: "-").compactMap { Int($0) }
        let body = status == 206 && r.count == 2 ? whole.subdata(in: r[0]..<(r[1] + 1)) : status == 200 ? whole : Data()
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
}
