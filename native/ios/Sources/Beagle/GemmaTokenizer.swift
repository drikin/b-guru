import Foundation

/// Gemma の単語分け（SentencePiece の BPE）。配布されている単語表（.spiece）をそのまま読む。
/// 種類: 1 = ふつう、3 = 制御、4 = 特別（<|turn> など）、6 = 1 バイト。
final class GemmaTokenizer: @unchecked Sendable { // 作ったあとは読むだけ
    private var pieces: [String] = []
    private var kind: [UInt8] = []
    private var scores: [Float] = []
    private var ids: [String: Int32] = [:]
    private var byteIds = [Int32](repeating: 3, count: 256)
    private var specials: [Character: [(String, Int32)]] = [:] // 1 文字目 → 長い順

    enum Failure: Error { case broken }

    convenience init(contentsOf url: URL) throws { try self.init(spiece: Data(contentsOf: url)) }

    init(spiece data: Data) throws {
        ids.reserveCapacity(270_000)
        try data.withUnsafeBytes { raw in
            var r = Reader(b: raw)
            while !r.atEnd {
                let (field, wire) = try r.key()
                guard field == 1, wire == 2 else { try r.skip(wire); continue }
                let end = try r.length()
                var text = "", score: Float = 0, type: UInt8 = 1
                while r.i < end {
                    let (f, w) = try r.key()
                    switch (f, w) {
                    case (1, 2):
                        let e = try r.length()
                        text = String(decoding: raw[r.i..<e], as: UTF8.self); r.i = e
                    case (2, 5):
                        guard r.i + 4 <= raw.count else { throw Failure.broken }
                        score = raw.loadUnaligned(fromByteOffset: r.i, as: Float.self); r.i += 4
                    case (3, 0): type = UInt8(truncatingIfNeeded: try r.varint())
                    default: try r.skip(w)
                    }
                }
                guard r.i == end else { throw Failure.broken }
                add(text, score, type)
            }
        }
        guard !pieces.isEmpty else { throw Failure.broken }
        for k in specials.keys { specials[k]!.sort { $0.0.count > $1.0.count } }
    }

    private func add(_ p: String, _ score: Float, _ type: UInt8) {
        let id = Int32(pieces.count)
        pieces.append(p); scores.append(score); kind.append(type)
        if type == 6, let b = UInt8(p.dropFirst(3).dropLast(), radix: 16) { byteIds[Int(b)] = id; return }
        if type == 1 || type == 4 { ids[p] = id }
        if type == 4, let c = p.first { specials[c, default: []].append((p, id)) }
    }

    private struct Reader {
        let b: UnsafeRawBufferPointer
        var i = 0
        var atEnd: Bool { i >= b.count }
        mutating func varint() throws -> UInt64 {
            var r: UInt64 = 0, s: UInt64 = 0
            while true {
                guard i < b.count, s < 64 else { throw Failure.broken }
                let c = b[i]; i += 1
                r |= UInt64(c & 127) << s; s += 7
                if c < 128 { return r }
            }
        }
        mutating func key() throws -> (Int, Int) { let k = try varint(); return (Int(k >> 3), Int(k & 7)) }
        /// 長さを読んで、その終わりの位置を返す。
        mutating func length() throws -> Int {
            let n = try varint()
            guard n <= UInt64(b.count - i) else { throw Failure.broken }
            return i + Int(n)
        }
        mutating func skip(_ wire: Int) throws {
            switch wire {
            case 0: _ = try varint()
            case 1: i += 8
            case 2: i = try length()
            case 5: i += 4
            default: throw Failure.broken
            }
        }
    }

    var count: Int { pieces.count }

    /// 特別な文字列（<|turn> など）を先に切り出し、残りを BPE で分ける。`allowSpecial: false` = 人や資料の文（会話の区切りを
    /// 書かれても、ただの文字として読む）。
    func encode(_ text: String, allowSpecial: Bool = false) -> [Int32] {
        var out: [Int32] = [], run = ""
        var rest = Substring(text)
        while let c = rest.first {
            if let hit = specials[c]?.first(where: { (allowSpecial || !$0.0.hasPrefix("<")) && rest.hasPrefix($0.0) }) {
                bpe(run, into: &out); run = ""
                out.append(hit.1)
                rest = rest.dropFirst(hit.0.count)
            } else {
                run.append(c); rest = rest.dropFirst()
            }
        }
        bpe(run, into: &out)
        return out
    }

    /// いちばん点の高い隣どうし（同点は左）から順につなぐ。隣の点は覚えておき、つないだ所だけ見直す。
    private func bpe(_ s: String, into out: inout [Int32]) {
        if s.isEmpty { return }
        var sym = s.replacingOccurrences(of: " ", with: "▁").unicodeScalars.map { String($0) }
        func score(_ i: Int) -> Float {
            guard i >= 0, i + 1 < sym.count, let id = ids[sym[i] + sym[i + 1]], kind[Int(id)] == 1 else { return -.infinity }
            return scores[Int(id)]
        }
        var pair = sym.indices.map(score)
        while sym.count > 1 {
            var best = -Float.infinity, at = -1
            for i in 0..<(sym.count - 1) where pair[i] > best { best = pair[i]; at = i }
            if at < 0 { break }
            sym[at] += sym[at + 1]
            sym.remove(at: at + 1)
            pair.remove(at: at + 1)
            pair[at] = score(at)
            if at > 0 { pair[at - 1] = score(at - 1) }
        }
        for p in sym {
            if let id = ids[p] { out.append(id) } else { for b in p.utf8 { out.append(byteIds[Int(b)]) } }
        }
    }

    /// 出てきた順に渡すと、文字として完成した分だけ返す（絵文字などはバイトに分かれて来る）。
    struct Decoder {
        fileprivate let t: GemmaTokenizer
        private var pending: [UInt8] = []
        fileprivate init(_ t: GemmaTokenizer) { self.t = t }
        mutating func add(_ id: Int32) -> String {
            let i = Int(id)
            guard t.kind.indices.contains(i) else { return "" }
            if t.kind[i] == 6, let b = UInt8(t.pieces[i].dropFirst(3).dropLast(), radix: 16) {
                pending.append(b)
                if let s = String(bytes: pending, encoding: .utf8) { pending = []; return s }
                return ""
            }
            let head = pending.isEmpty ? "" : "\u{FFFD}"
            pending = []
            return head + (t.kind[i] == 3 ? "" : t.pieces[i].replacingOccurrences(of: "▁", with: " "))
        }
    }
    func decoder() -> Decoder { Decoder(self) }
}
