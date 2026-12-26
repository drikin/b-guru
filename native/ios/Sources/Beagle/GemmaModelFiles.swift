import CryptoKit
import Foundation

/// 端末の中のビーグル（Gemma 4 E2B）のモデル。Google が公開しているファイル（Hugging Face・Apache 2.0）の、使う部分だけを
/// 端末がじかに受け取る（版を固定、部分ごとに SHA-256 で照合）。一覧は Resources/gemma-model.json。
struct GemmaModelSpec: Decodable, Sendable {
    struct Part: Decodable, Sendable, Equatable {
        /// 組み立て先のファイルと、その中の位置。
        let file: String, at: Int
        /// 元のファイルの中の位置と大きさ。
        let from: Int, size: Int
        let sha: String
    }
    let version: String
    let url: URL
    /// 組み立てた ple.bin の SHA-256。
    let pleSha: String
    let parts: [Part]

    var bytes: Int { parts.reduce(0) { $0 + $1.size } }
}

/// モデルの置き場所と組み立て。受け取った部分は、届いた順にファイルの決まった位置へ書き、書けた番号を帳面に残す（途中で
/// 止まっても、残りだけ受け取れる）。書くのはひとつの直列キューからだけ。
final class GemmaModelStore: @unchecked Sendable {
    enum Failure: Error, Equatable { case badPart(Int), badResult, incomplete }

    /// 単語ごとの、層の数・1 層のバイト数（int4 で 256 個）・1 単語分の大きさ。
    struct Shape: Sendable {
        var vocab = 262144, layers = 35, row = 128, record = 4624
    }

    let folder: URL
    let spec: GemmaModelSpec
    let shape: Shape
    /// 置き終えた部分の番号（画面からも読む）。
    var done: Set<Int> { lock.withLock { placed } }
    private var placed: Set<Int>
    private let lock = NSLock()

    init(folder: URL, spec: GemmaModelSpec, shape: Shape = Shape()) {
        self.folder = folder
        self.spec = spec
        self.shape = shape
        let saved = (try? Data(contentsOf: folder.appendingPathComponent("ledger.json"))).flatMap { try? JSONDecoder().decode(Ledger.self, from: $0) }
        placed = saved?.version == spec.version ? Set(saved!.done.filter { spec.parts.indices.contains($0) }) : []
    }

    private struct Ledger: Codable { let version: String, done: [Int] }

    /// Core AI の本体だけは 1 つのフォルダに入れる。
    static let program = "gemma4e2b.aimodel"
    func url(_ file: String) -> URL {
        ["main.mlirb", "main.hash", "metadata.json"].contains(file)
            ? folder.appendingPathComponent(Self.program).appendingPathComponent(file) : folder.appendingPathComponent(file)
    }

    /// 使える状態か（最後まで組み立てた印がある）。
    var isReady: Bool {
        (try? String(contentsOf: folder.appendingPathComponent("ready"), encoding: .utf8)) == spec.version
    }

    var missing: [Int] { spec.parts.indices.filter { !done.contains($0) } }
    var doneBytes: Int { done.reduce(0) { $0 + spec.parts[$1].size } }

    /// 版の違う残りがあれば捨て、iCloud のバックアップから外した置き場所を作る。
    func prepare() throws {
        let fm = FileManager.default
        if done.isEmpty, fm.fileExists(atPath: folder.path) { try fm.removeItem(at: folder) }
        try fm.createDirectory(at: folder.appendingPathComponent(Self.program), withIntermediateDirectories: true)
        var f = folder, v = URLResourceValues()
        v.isExcludedFromBackup = true
        try f.setResourceValues(v)
    }

    /// 届いた部分を確かめて、決まった位置に書く。
    func place(_ index: Int, from file: URL) throws {
        guard !done.contains(index) else { return }
        let p = spec.parts[index]
        let data = try Data(contentsOf: file, options: .alwaysMapped)
        guard data.count == p.size, Self.hex(SHA256.hash(data: data)) == p.sha else { throw Failure.badPart(index) }
        let to = url(p.file)
        if !FileManager.default.fileExists(atPath: to.path) { FileManager.default.createFile(atPath: to.path, contents: nil) }
        let h = try FileHandle(forWritingTo: to)
        defer { try? h.close() }
        try h.seek(toOffset: UInt64(p.at))
        try h.write(contentsOf: data)
        try h.synchronize()
        lock.withLock { _ = placed.insert(index) }
        try JSONEncoder().encode(Ledger(version: spec.version, done: done.sorted())).write(to: folder.appendingPathComponent("ledger.json"), options: .atomic)
    }

    /// 全部そろったあとの仕上げ: 層ごとに並んだ表を、単語ごとにまとめ直す（読むときに 35 か所を飛び回らない）。
    func finish(progress: (Double) -> Void = { _ in }) throws {
        guard missing.isEmpty else { throw Failure.incomplete }
        let raw = url("ple.raw"), scales = url("ple.scales"), out = url("ple.bin"), fm = FileManager.default
        if fm.fileExists(atPath: raw.path) {
            let q = try Data(contentsOf: raw, options: .alwaysMapped), s = try Data(contentsOf: scales, options: .alwaysMapped)
            let v = shape.vocab, n = shape.layers, row = shape.row, rec = shape.record
            guard q.count == v * n * row, s.count == v * n * 4 else { throw Failure.incomplete }
            fm.createFile(atPath: out.path, contents: nil)
            let h = try FileHandle(forWritingTo: out)
            defer { try? h.close() }
            var hash = SHA256()
            let block = 8192
            for a in stride(from: 0, to: v, by: block) {
                let b = min(v, a + block)
                var buf = Data(count: (b - a) * rec)
                buf.withUnsafeMutableBytes { d in q.withUnsafeBytes { q in s.withUnsafeBytes { s in
                    for l in 0..<n { for t in a..<b {
                        let to = d.baseAddress! + (t - a) * rec
                        memcpy(to + l * row, q.baseAddress! + (l * v + t) * row, row)
                        memcpy(to + n * row + l * 4, s.baseAddress! + (l * v + t) * 4, 4)
                    } }
                } } }
                hash.update(data: buf)
                try h.write(contentsOf: buf)
                progress(Double(b) / Double(v))
            }
            try h.synchronize()
            guard Self.hex(hash.finalize()) == spec.pleSha else { throw Failure.badResult }
        }
        // 印を先に書く: このあと止まっても、使える状態として始まる。
        try spec.version.write(to: folder.appendingPathComponent("ready"), atomically: true, encoding: .utf8)
        try? fm.removeItem(at: raw)
        try? fm.removeItem(at: scales)
    }

    func delete() {
        try? FileManager.default.removeItem(at: folder)
        lock.withLock { placed = [] }
    }

    static func hex(_ d: some Sequence<UInt8>) -> String { d.map { String(format: "%02x", $0) }.joined() }
}
