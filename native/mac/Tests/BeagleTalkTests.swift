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

    func testSourcesAreGivenWithTheQuestion() throws {
        var m = TalkMessage(role: .me, text: "吸音って何？")
        XCTAssertEqual(m.given, "吸音って何？")
        m.sources = []
        XCTAssertEqual(m.given, "吸音って何？")
        m.sources = [TalkSource(title: "吸音", text: "音を吸う", url: "https://ja.wikipedia.org/wiki/x")]
        XCTAssertTrue(m.given.contains("■吸音\n音を吸う"))
        XCTAssertEqual(try JSONDecoder().decode(TalkMessage.self, from: JSONEncoder().encode(m)), m)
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
