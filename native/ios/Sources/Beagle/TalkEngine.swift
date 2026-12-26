import Foundation
#if canImport(CoreAI) && !targetEnvironment(simulator)
import CoreAI
#endif

enum TalkEvent: Sendable {
    /// 渡した全体の大きさ、そのうち読み直さずに済んだ分、落とした古い発言の数。
    case prepared(total: Int, reused: Int, dropped: Int)
    case step(TalkStep)
    case text(String)
    case finished(tokens: [Int32], context: Int, hitLimit: Bool)
}

/// 答えを作るもの（本物 = Gemma、デモ = 決まった文）。同時に 1 つだけ頼むこと。
protocol TalkEngine: AnyObject, Sendable {
    var context: Int { get }
    func generate(_ r: TalkRequest, _ event: @escaping @Sendable (TalkEvent) -> Void) async throws
}

#if canImport(CoreAI) && !targetEnvironment(simulator)
/// Gemma 4 E2B を Apple の Core AI（Neural Engine を優先）で動かす。通信はしない。Google の実行部品も使わない。
///
/// 本体（gemma4e2b.aimodel）は、単語の埋め込みと履歴を渡すと、次の単語の点数と、履歴に足す分を返すだけ。
/// 埋め込みの表・位置の値・見てよい範囲・履歴の管理はここでする:
///  - 履歴は 2 種類。近く用（544 個の輪。直近 512 を見る）と、全体用（4096 個）
///  - 読むときは 128 個ずつ（prefill_128）、書くときは 1 個ずつ（decode）
@available(iOS 27.0, macOS 27.0, *)
final class GemmaEngine: TalkEngine, @unchecked Sendable { // 使うのは一度に 1 つの Task だけ（BeagleTalk が順に頼む）
    let context = 4096
    private static let chunk = 128, ring = 544, window = 512, dim = 1536, layers = 35, layerDim = 256, vocab = 262144
    private static let pleRecord = 4624
    /// 元のモデルが埋め込みに掛けている値（√1536）。
    private static let embedScale: Float = Float(1536).squareRoot()
    private static let stop: Set<Int32> = [1, 50, 106]

    private let tokenizer: GemmaTokenizer
    private let prefill: Net, decode: Net
    private let embed: Data, ple: Data
    private let ropeGlobal: [Float], ropeLocal: [Float]
    private var cache: [String: NDArray] = [:]
    /// 履歴に入っている単語。
    private var fed: [Int32] = []
    private var windowStart = 0
    private var logits = [Float](repeating: 0, count: vocab)
    private var computeSeconds = 0.0

    enum Failure: Error { case missing(String), tooLong }

    /// 1 つの関数と、使い回す入力の入れ物。
    private final class Net {
        let f: InferenceFunction
        var inputs: [String: NDArray] = [:]
        init(_ m: AIModel, _ name: String) throws {
            guard let f = try m.loadFunction(named: name) else { throw Failure.missing(name) }
            self.f = f
            for n in f.descriptor.inputNames where !n.hasPrefix("kv_cache") { inputs[n] = try Self.make(f, n) }
        }
        static func make(_ f: InferenceFunction, _ n: String) throws -> NDArray {
            guard case .ndArray(let d)? = f.descriptor.inputDescriptor(of: n) else { throw Failure.missing(n) }
            return NDArray(descriptor: d)
        }
    }

    static func load(_ files: GemmaModelStore) async throws -> GemmaEngine {
        let m = try await AIModel(contentsOf: files.folder.appendingPathComponent(GemmaModelStore.program),
                                  options: SpecializationOptions(preferredComputeUnitKind: .neuralEngine))
        return try GemmaEngine(m, files)
    }

    private init(_ m: AIModel, _ files: GemmaModelStore) throws {
        tokenizer = try GemmaTokenizer(contentsOf: files.url("tokenizer.spiece"))
        prefill = try Net(m, "prefill_128")
        decode = try Net(m, "decode")
        embed = try Data(contentsOf: files.url("embed.bin"), options: .alwaysMapped)
        ple = try Data(contentsOf: files.url("ple.bin"), options: .alwaysMapped)
        let rope = try Data(contentsOf: files.url("rope.bin"))
        guard tokenizer.count == Self.vocab, embed.count == Self.vocab * (Self.dim / 4 + 4), ple.count == Self.vocab * Self.pleRecord,
              rope.count == 1536 else { throw Failure.missing("表の大きさ") }
        let all = rope.withUnsafeBytes { p in (0..<384).map { p.loadUnaligned(fromByteOffset: $0 * 4, as: Float.self) } }
        ropeGlobal = Array(all[..<256]); ropeLocal = Array(all[256...])
        for n in decode.f.descriptor.inputNames where n.hasPrefix("kv_cache") { cache[n] = try Net.make(decode.f, n) }
    }

    // MARK: 頼まれたことに答える

    func generate(_ r: TalkRequest, _ event: @escaping @Sendable (TalkEvent) -> Void) async throws {
        let enc = tokenizer
        let head: [Int32] = [2] + enc.encode("<|turn>system\n", allowSpecial: true) + enc.encode(r.system) + enc.encode("<turn|>\n", allowSpecial: true)
        let user = enc.encode("<|turn>user\n", allowSpecial: true), model = enc.encode("<|turn>model\n", allowSpecial: true)
        let close = enc.encode("<turn|>\n", allowSpecial: true)
        let turns = r.turns.map { ($0.mine ? user : model) + (Self.usable($0.tokens) ?? enc.encode($0.text)) + close }
        let limit = context - r.maxTokens - 1
        let from = TalkWindow.start(sizes: turns.map(\.count), fixed: head.count + model.count, limit: limit,
                                     from: r.aside ? 0 : windowStart, room: !r.aside)
        if !r.aside { windowStart = from }
        let prompt = head + turns[from...].flatMap { $0 } + model
        guard prompt.count <= limit else { throw Failure.tooLong }
        let reused = TalkWindow.reuse(fed: fed, next: prompt)
        if reused == 0 { fed = [] }
        event(.prepared(total: prompt.count, reused: reused, dropped: from))

        // 読む。最後の 1 個は decode で読み、次の単語の点数を得る。
        var i = reused
        while i < prompt.count {
            try Task.checkCancellation()
            let left = prompt.count - i
            let n = left > 1 ? min(Self.chunk, left - 1) : 1
            try await timed(.read, n, event) { try await self.step(left > 1 ? self.prefill : self.decode, prompt[i..<(i + n)], left > 1 ? Self.chunk : 1) }
            i += n
        }
        // 書く。止める印が出るか上限まで。
        var out: [Int32] = [], words = enc.decoder(), ended = false
        while out.count < r.maxTokens {
            try Task.checkCancellation()
            var t: Int32 = 0
            try await timed(.write, 1, event) {
                t = self.pick(r.temperature)
                if Self.stop.contains(t) { ended = true; return }
                try await self.step(self.decode, [t][...], 1)
            }
            if ended { break }
            out.append(t)
            let s = words.add(t)
            if !s.isEmpty { event(.text(s)) }
        }
        event(.finished(tokens: out, context: fed.count, hitLimit: !ended))
    }

    /// 保存しておいた番号が表の中に収まっているか（壊れたファイルで表の外を読まない）。
    private static func usable(_ t: [Int32]?) -> [Int32]? {
        guard let t, !t.isEmpty, t.allSatisfy({ $0 >= 0 && $0 < Int32(vocab) }) else { return nil }
        return t
    }

    private func timed(_ kind: TalkStep.Kind, _ n: Int, _ event: (TalkEvent) -> Void, _ body: () async throws -> Void) async rethrows {
        let t = ContinuousClock.now
        computeSeconds = 0
        try await body()
        event(.step(TalkStep(kind: kind, tokens: n, wall: (ContinuousClock.now - t).seconds, compute: computeSeconds)))
    }

    private func step(_ net: Net, _ tokens: ArraySlice<Int32>, _ width: Int) async throws {
        let n = tokens.count, T = fed.count
        fillEmbeddings(net, tokens)
        fillPositions(net, n, T)
        fillMasks(net, n, T, width)
        var inputs = net.inputs
        for (k, v) in cache { inputs[k] = v }
        let t = ContinuousClock.now
        var out = try await net.f.run(inputs: inputs)
        computeSeconds += (ContinuousClock.now - t).seconds
        inputs = [:] // 参照を手放してから履歴に書く（写しを作らせない）
        for (name, along) in [("k_0", 2), ("v_0", 3), ("k_1", 2), ("v_1", 3)] {
            guard let s = out.remove("kv_slice_" + name)?.ndArray else { throw Failure.missing("kv_slice_" + name) }
            store(s, in: "kv_cache_" + name, axis: along, count: n, at: T, ring: name.hasSuffix("0"))
        }
        if width == 1, let l = out.remove("logits")?.ndArray { copyLogits(l) }
        fed += tokens
    }

    // MARK: 入力を作る

    private func put(_ net: Net, _ name: String, _ body: (Writer) -> Void) {
        guard var a = net.inputs.removeValue(forKey: name) else { return } // 取り出して書く（辞書に残すと写しができる）
        let half = a.scalarType == .float16, st = a.strides
        let v = a.mutableRawView()
        v.withUnsafeMutableBytes { p, _, _ in body(Writer(base: p, strides: st, half: half)) }
        net.inputs[name] = a
    }
    private struct Writer {
        let base: UnsafeMutableRawPointer, strides: [Int], half: Bool
        @inline(__always) func set(_ at: Int, _ v: Float) {
            #if arch(arm64)
            if half { base.assumingMemoryBound(to: Float16.self)[at] = Float16(v); return }
            #endif
            base.assumingMemoryBound(to: Float.self)[at] = v
        }
    }

    private func fillEmbeddings(_ net: Net, _ tokens: ArraySlice<Int32>) {
        let scaleAt = Self.vocab * Self.dim / 4
        embed.withUnsafeBytes { raw in
            put(net, "embeddings") { w in
                for (row, t) in tokens.enumerated() {
                    let src = raw.baseAddress! + Int(t) * Self.dim / 4
                    let s = raw.loadUnaligned(fromByteOffset: scaleAt + Int(t) * 4, as: Float.self) * Self.embedScale
                    for j in 0..<Self.dim {
                        let b = src.load(fromByteOffset: j >> 2, as: UInt8.self) >> UInt8((j & 3) * 2) & 3
                        w.set(row * w.strides[1] + j * w.strides[2], Float(Int8(bitPattern: b << 6) >> 6) * s)
                    }
                }
            }
        }
        ple.withUnsafeBytes { raw in
            put(net, "per_layer_embeddings") { w in
                for (row, t) in tokens.enumerated() {
                    let rec = Int(t) * Self.pleRecord
                    for l in 0..<Self.layers {
                        let s = raw.loadUnaligned(fromByteOffset: rec + 4480 + l * 4, as: Float.self)
                        let src = raw.baseAddress! + rec + l * 128
                        let to = row * w.strides[1] + l * w.strides[2]
                        for j in 0..<Self.layerDim {
                            let b = src.load(fromByteOffset: j >> 1, as: UInt8.self) >> UInt8((j & 1) * 4) & 15
                            w.set(to + j * w.strides[3], Float(Int8(bitPattern: b << 4) >> 4) * s)
                        }
                    }
                }
            }
        }
    }

    private func fillPositions(_ net: Net, _ n: Int, _ T: Int) {
        for (suffix, freq) in [("", ropeGlobal), ("_local", ropeLocal)] {
            let h = freq.count
            put(net, "pos_emb\(suffix)_cos") { w in
                for r in 0..<n { for j in 0..<h {
                    let c = cosf(Float(T + r) * freq[j]), o = r * w.strides[1]
                    w.set(o + j * w.strides[3], c); w.set(o + (j + h) * w.strides[3], c)
                } }
            }
            put(net, "pos_emb\(suffix)_sin") { w in
                for r in 0..<n { for j in 0..<h {
                    let s = sinf(Float(T + r) * freq[j]), o = r * w.strides[1]
                    w.set(o + j * w.strides[3], -s); w.set(o + (j + h) * w.strides[3], s)
                } }
            }
        }
    }

    private func fillMasks(_ net: Net, _ n: Int, _ T: Int, _ width: Int) {
        let no: Float = -100, context = context
        put(net, "mask_global") { w in
            for r in 0..<width {
                let o = r * w.strides[2]
                for c in 0..<context { w.set(o + c * w.strides[3], r < n && c < T ? 0 : no) }
                for c in 0..<width { w.set(o + (context + c) * w.strides[3], r < n && c <= r ? 0 : no) }
            }
        }
        put(net, "mask_local") { w in
            for s in 0..<Self.ring {
                // 輪のこの場所に入っている単語の位置
                let p = (T - 1) - (((T - 1 - s) % Self.ring) + Self.ring) % Self.ring
                for r in 0..<width { w.set(r * w.strides[2] + s * w.strides[3], r < n && p >= 0 && p > T + r - Self.window ? 0 : no) }
            }
            for r in 0..<width { for c in 0..<width { w.set(r * w.strides[2] + (Self.ring + c) * w.strides[3], r < n && c <= r ? 0 : no) } }
        }
    }

    // MARK: 履歴

    /// 返ってきた分（16 ビットのまま）を履歴に写す。axis = 単語の並ぶ軸。
    private func store(_ slice: NDArray, in name: String, axis: Int, count: Int, at T: Int, ring: Bool) {
        guard var kept = cache.removeValue(forKey: name) else { return }
        let strides = kept.strides
        slice.rawBytes { src, ss, shape in
            let v = kept.mutableRawView()
            v.withUnsafeMutableBytes { dst, _, _ in
                let d = dst.assumingMemoryBound(to: UInt16.self), s = src.assumingMemoryBound(to: UInt16.self)
                let other = axis == 2 ? 3 : 2
                for l in 0..<shape[0] {
                    for t in 0..<count {
                        let to = l * strides[0] + (ring ? (T + t) % Self.ring : T + t) * strides[axis]
                        let from = l * ss[0] + t * ss[axis]
                        if strides[other] == 1 && ss[other] == 1 {
                            memcpy(d + to, s + from, shape[other] * 2)
                        } else {
                            let a = strides[other], b = ss[other]
                            for j in 0..<shape[other] { d[to + j * a] = s[from + j * b] }
                        }
                    }
                }
            }
        }
        cache[name] = kept
    }

    // MARK: 次の単語を選ぶ

    private func copyLogits(_ a: NDArray) {
        let half = a.scalarType == .float16
        a.rawBytes { p, s, _ in
            #if arch(arm64)
            if half { let q = p.assumingMemoryBound(to: Float16.self); for i in 0..<Self.vocab { logits[i] = Float(q[i * s[2]]) }; return }
            #endif
            let q = p.assumingMemoryBound(to: Float.self); for i in 0..<Self.vocab { logits[i] = q[i * s[2]] }
        }
    }

    private func pick(_ temperature: Float, k: Int = 64, p: Float = 0.95) -> Int32 {
        var best = 0
        for i in 1..<Self.vocab where logits[i] > logits[best] { best = i }
        if temperature <= 0 { return Int32(best) }
        let floor = logits[best] - 12 * temperature // これより下は出る見込みが無い
        let top = logits.indices.filter { logits[$0] > floor }.sorted { logits[$0] > logits[$1] }.prefix(k)
        let w = top.map { expf((logits[$0] - logits[best]) / temperature) }
        let sum = w.reduce(0, +)
        var keep = 0, acc: Float = 0
        while keep < w.count && acc < p * sum { acc += w[keep]; keep += 1 }
        guard acc > 0 else { return Int32(best) }
        var r = Float.random(in: 0..<acc)
        for i in 0..<keep { r -= w[i]; if r < 0 { return Int32(top[top.startIndex + i]) } }
        return Int32(best)
    }
}

@available(iOS 27.0, macOS 27.0, *)
private extension NDArray {
    /// 中身を読む（歩幅は要素の数）。
    func rawBytes(_ body: (UnsafeRawPointer, [Int], [Int]) -> Void) {
        let st = strides, sh = shape
        var me = self
        let v = me.mutableRawView()
        v.withUnsafeMutableBytes { p, _, _ in body(UnsafeRawPointer(p), st, sh) }
    }
}
#endif

extension Duration {
    var seconds: Double { Double(components.seconds) + Double(components.attoseconds) / 1e18 }
}
