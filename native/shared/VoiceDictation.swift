import SwiftUI
import Speech
import AVFoundation

/// 🎤 音声入力（オーナー 2026-11-29「ソフトウェアキーボードを出さずに文字が打てる」「まずは OS 内蔵の機能で」）。
/// 入力欄の横の 🎤 を押すと、話した言葉がその欄の終わりに入っていく（入力欄にフォーカスしないのでキーボードは出ない）。
/// もう一度押す・送る・欄が空にされる・しばらく黙ると止まる。
///  - 認識は OS の SFSpeechRecognizer（日本語）。端末の中でできる端末なら端末の中だけ（音声は外に出ない）。
///  - 録音はしない。マイクの音は認識に渡すだけ。
///  - ボイスルーム・オフ会でマイクやスピーカーを使っている間は使わない（音声の設定を取り合わない）。
@MainActor @Observable
final class VoiceDictation {
    static let shared = VoiceDictation()

    init() {
        #if DEBUG
        // 開発用: 覚えた直しを消してから始める（UI テスト）。
        if ProcessInfo.processInfo.environment["BGURU_DEMO_FORGET"] != nil { DictationReview.forget() }
        #endif
    }

    /// 聞き取り中の欄（DictationButton ごとの id）。nil = 止まっている。
    private(set) var activeID: UUID?
    /// 始めている途中（許可を聞いている・マイクを開けている）。
    private(set) var starting: UUID?
    /// マイクの音の大きさ 0…1。
    private(set) var level: Float = 0
    /// 波形に出す最近の大きさ（古い順）。
    private(set) var levels: [Float] = Array(repeating: 0, count: VoiceDictation.bars)
    static let bars = 28
    /// 欄の下に出す一言（許可がない など）。
    var notice: (id: UUID, text: String)?
    /// 聞き終わって、聞き取った文を整えている欄（覚えた直し・端末の中の AI）。
    private(set) var polishing: UUID?

    /// ボイスルーム（"voice"）・オフ会（"offkai"）がマイク・音声を使っている間。どのスレッドからも書く。
    nonisolated(unsafe) static var roomsUsingAudio: Set<String> = []
    nonisolated static func setRoom(_ name: String, using: Bool) {
        DispatchQueue.main.async {
            if using { roomsUsingAudio.insert(name) } else { roomsUsingAudio.remove(name) }
            if using { MainActor.assumeIsolated { VoiceDictation.shared.stop() } }
        }
    }

    @ObservationIgnored private var engine: AVAudioEngine?
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private var silence: Task<Void, Never>?
    @ObservationIgnored private var lastApplied: String?
    @ObservationIgnored private var base = ""
    @ObservationIgnored private var applyText: (@MainActor (String) -> Void)?
    @ObservationIgnored private var readText: (@MainActor () -> String)?
    @ObservationIgnored private var sep = ""
    /// 入れ終わった直後の手直しを見張る（すぐ直し始めたら、直し終わりの差分を覚える）。
    private struct Watch {
        let id: UUID
        let final: String
        let segment: Range<Int>
        let at: Date
        var latest: String
        var edited = false
    }
    @ObservationIgnored private var watch: Watch?
    @ObservationIgnored private var watchCommit: Task<Void, Never>?
    /// 入れ終わってから、これより後に始めた手直しは学ばない（オーナーの例は 3 秒。読んで・欄を押して・消し始めるまでに
    /// 3 秒では足りないことが多いので 8 秒。覚えるのは聞き取った部分の中の短い置き換えだけ）。
    private let correctionWindow: TimeInterval = 8
    /// 手がこれだけ止まったら直し終わりとみなす。
    private let correctionIdle: Duration = .seconds(5)

    /// 黙ってこれだけ経つと止める（マイクを開けっぱなしにしない）。
    private let silenceLimit: Duration = .seconds(8)

    func isActive(_ id: UUID) -> Bool { activeID == id }

    /// 🎤 を押した: 止まっていれば始める、聞き取り中なら止める。
    func toggle(id: UUID, read: @escaping @MainActor () -> String, apply: @escaping @MainActor (String) -> Void) {
        if activeID == id || starting == id { finish(); return }
        stop()
        commitWatch()
        starting = id
        notice = nil
        readText = read
        Task { await start(id: id, base: read(), apply: apply) }
    }

    /// 欄の文字が外から変わった: 聞き取り中なら止める（送って空になった・手で打った）。
    /// 入れ終わった直後なら、手直しとして見張る。
    func textChanged(id: UUID, to text: String) {
        if activeID == id {
            if text != (lastApplied ?? base) { stop() }
            return
        }
        guard var w = watch, w.id == id else { return }
        if !w.edited, text == w.final { return }
        if text.isEmpty { commitWatch(); return } // 送った（直前の文で覚える）
        if !w.edited, Date().timeIntervalSince(w.at) > correctionWindow { watch = nil; return }
        w.edited = true
        w.latest = text
        watch = w
        watchCommit?.cancel()
        let idle = correctionIdle
        watchCommit = Task { [weak self] in
            try? await Task.sleep(for: idle)
            guard !Task.isCancelled else { return }
            self?.commitWatch()
        }
    }

    /// ✓・黙った・認識が終わった: マイクを止めて、聞き取った部分を整える。
    func finish() {
        guard let id = activeID, let apply = applyText, let applied = lastApplied else { stop(); return }
        let prefix = base + sep
        let read = readText
        stop()
        guard applied.hasPrefix(prefix) else { return }
        let heard = String(applied.dropFirst(prefix.count))
        guard !heard.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        polishing = id
        Task {
            let fixed = await DictationReview.polish(heard)
            if polishing == id { polishing = nil }
            // 整えている間に本人が打っていたら、そちらを優先（上書きしない）。
            guard read?() == applied else { return }
            let final = prefix + fixed
            if fixed != heard {
                NSLog("[dictation] polished %d → %d chars", heard.count, fixed.count)
                apply(final)
            }
            watch = Watch(id: id, final: final, segment: prefix.count..<final.count, at: Date(), latest: final)
        }
    }

    private func commitWatch() {
        watchCommit?.cancel()
        watchCommit = nil
        guard let w = watch else { return }
        watch = nil
        guard w.edited, w.latest != w.final else { return }
        DictationReview.remember(DictationLogic.corrections(final: w.final, edited: w.latest, segment: w.segment))
    }

    /// ✕: 聞き取りをやめて、始める前の文に戻す。
    func cancel() {
        if polishing != nil { polishing = nil }
        if activeID != nil || starting != nil, let apply = applyText {
            let b = base
            stop()
            apply(b)
        } else { stop() }
    }

    func stop() {
        applyText = nil
        silence?.cancel()
        silence = nil
        task?.cancel()
        task = nil
        request?.endAudio()
        request = nil
        if let e = engine {
            e.inputNode.removeTap(onBus: 0)
            e.stop()
        }
        let wasRunning = engine != nil
        engine = nil
        activeID = nil
        starting = nil
        level = 0
        levels = Array(repeating: 0, count: Self.bars)
        lastApplied = nil
        #if os(iOS)
        if wasRunning { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        #else
        _ = wasRunning
        #endif
    }

    private func start(id: UUID, base: String, apply: @escaping @MainActor (String) -> Void, onDevice: Bool = true) async {
        func fail(_ text: String) {
            if starting == id { starting = nil }
            notice = (id, text)
        }
        guard Self.roomsUsingAudio.isEmpty else { return fail("ボイスルーム・オフ会の間は音声入力を使えません") }
        #if DEBUG
        // 開発用（シミュレータは音声認識が動かない）: BGURU_DEMO_DICTATION=<文> で聞き取ったふりをする。
        if let demo = ProcessInfo.processInfo.environment["BGURU_DEMO_DICTATION"] { return startDemo(id: id, base: base, words: demo, apply: apply) }
        #endif
        guard await Self.authorize() else { return fail("音声入力には、設定でマイクと音声認識を許可してください") }
        guard starting == id else { return } // 待っている間にやめた
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: "ja-JP")), rec.isAvailable else {
            return fail("いまは音声認識を使えません")
        }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.addsPunctuation = true
        req.taskHint = .dictation
        let usesOnDevice = onDevice && rec.supportsOnDeviceRecognition
        if usesOnDevice { req.requiresOnDeviceRecognition = true }
        // 本人が前に直した言葉を聞き取りやすく。
        req.contextualStrings = DictationReview.hints

        let engine = AVAudioEngine()
        do {
            #if os(iOS)
            let s = AVAudioSession.sharedInstance()
            try s.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try s.setActive(true, options: .notifyOthersOnDeactivation)
            #endif
            try Self.installTap(engine: engine, request: req) { [weak self] v in
                Task { @MainActor in
                    guard let self, self.activeID == id else { return }
                    self.level = v
                    self.levels.removeFirst()
                    self.levels.append(v)
                }
            }
            engine.prepare()
            try engine.start()
        } catch {
            engine.inputNode.removeTap(onBus: 0)
            #if os(iOS)
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            #endif
            return fail("マイクを使えませんでした")
        }
        self.engine = engine
        self.request = req
        self.base = base
        self.applyText = apply
        let sep = Self.separator(after: base)
        self.sep = sep
        starting = nil
        activeID = id
        armSilence(id: id)
        task = Self.recognize(rec, request: req) { [weak self] text, done, err in
            Task { @MainActor in
                guard let self, self.activeID == id else { return }
                if let err {
                    NSLog("[dictation] recognizer error: %@ (on device: %d)", err, usesOnDevice ? 1 : 0)
                    if self.lastApplied == nil {
                        if usesOnDevice {
                            // 端末の中の認識が使えない（日本語のモデルがまだない など）: OS の通常の認識でやり直す。
                            self.stop()
                            self.starting = id
                            Task { await self.start(id: id, base: base, apply: apply, onDevice: false) }
                            return
                        }
                        // 何も聞き取れないまま止まった: 黙って消えないよう一言出す。
                        self.notice = (id, "音声認識が止まりました（\(err)）")
                    }
                }
                if let text, !text.isEmpty {
                    let v = base + sep + text
                    if v != self.lastApplied {
                        self.lastApplied = v
                        apply(v)
                        self.armSilence(id: id)
                    }
                }
                if done { self.finish() }
            }
        }
    }

    /// 前の文の後ろに続ける。英数字どうしだけ空白を挟む。
    private static func separator(after base: String) -> String {
        guard let last = base.last, !last.isWhitespace else { return "" }
        return last.isASCII && (last.isLetter || last.isNumber) ? " " : ""
    }

    #if DEBUG
    private func startDemo(id: UUID, base: String, words: String, apply: @escaping @MainActor (String) -> Void) {
        self.base = base
        self.applyText = apply
        let sep = Self.separator(after: base)
        self.sep = sep
        starting = nil
        activeID = id
        let chars = Array(words)
        silence = Task { [weak self] in
            var i = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(90))
                guard let self, self.activeID == id else { return }
                let v = Float.random(in: 0.05...0.8)
                self.level = v
                self.levels.removeFirst()
                self.levels.append(v)
                if i < chars.count, i % 2 == 0 {
                    let t = base + sep + String(chars[0...min(chars.count - 1, i + 1)])
                    self.lastApplied = t
                    apply(t)
                }
                i += 2
            }
        }
    }
    #endif

    private func armSilence(id: UUID) {
        silence?.cancel()
        let limit = silenceLimit
        silence = Task { [weak self] in
            try? await Task.sleep(for: limit)
            guard !Task.isCancelled, let self, self.activeID == id else { return }
            self.finish()
        }
    }

    // MARK: off the main actor (the audio tap and the recognizer call back on their own threads)

    nonisolated private static func installTap(engine: AVAudioEngine, request: SFSpeechAudioBufferRecognitionRequest,
                                               level: @escaping @Sendable (Float) -> Void) throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw CocoaError(.featureUnsupported) }
        nonisolated(unsafe) let req = request
        var n = 0
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            req.append(buffer)
            n += 1
            guard n % 4 == 0, let ch = buffer.floatChannelData?[0] else { return }
            let count = Int(buffer.frameLength)
            guard count > 0 else { return }
            var sum: Float = 0
            for i in 0..<count { sum += ch[i] * ch[i] }
            let rms = (sum / Float(count)).squareRoot()
            level(min(1, rms * 12))
        }
    }

    nonisolated private static func recognize(_ rec: SFSpeechRecognizer, request: SFSpeechAudioBufferRecognitionRequest,
                                              onResult: @escaping @Sendable (String?, Bool, String?) -> Void) -> SFSpeechRecognitionTask {
        rec.recognitionTask(with: request) { result, error in
            let err = error.map { e -> String in let n = e as NSError; return "\(n.domain) \(n.code)" }
            onResult(result?.bestTranscription.formattedString, (result?.isFinal ?? false) || error != nil, err)
        }
    }

    nonisolated private static func authorize() async -> Bool {
        let speech: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { c in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
        }
        guard speech == .authorized else { return false }
        #if os(iOS)
        return await AVAudioApplication.requestRecordPermission()
        #else
        return await AVCaptureDevice.requestAccess(for: .audio)
        #endif
    }
}

/// 入力欄の横の音声入力（Claude のアプリと同じ形: ふだんはマイク、聞いている間は ✕・波形・✓ のカプセル）。
/// 押しても入力欄にはフォーカスしない（キーボードを出さない）。✕ は始める前の文に戻し、✓ は聞いた文を残す。
struct DictationButton: View {
    @Binding var text: String
    var size: CGFloat = 20
    var height: CGFloat = 36
    /// 聞いている間 true（チャットの入力欄はその間 写真などのボタンを隠してカプセルの場所を空ける）。
    var isOn: Binding<Bool>? = nil
    @State private var id = UUID()
    private var dictation: VoiceDictation { .shared }

    var body: some View {
        let on = dictation.isActive(id) || dictation.starting == id
        Group {
            if dictation.polishing == id {
                // 聞き終わって整えている間（覚えた直し・端末の中の AI）。
                ProgressView()
                    .controlSize(.small)
                    .frame(width: 30, height: height)
                    .help("聞き取った文を整えています")
                    .accessibilityLabel("聞き取った文を整えています")
                    .accessibilityIdentifier("bguru-dictation-polishing")
            } else if on {
                pill
                    .transition(.scale(scale: 0.6, anchor: .trailing).combined(with: .opacity))
            } else {
                Button {
                    withAnimation(.snappy(duration: 0.2)) { dictation.toggle(id: id, read: { text }) { v in text = v } }
                } label: {
                    Image(systemName: "mic")
                        .font(.system(size: size, weight: .regular))
                        .foregroundStyle(Color.dictationGray)
                        .frame(width: 30, height: height)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("音声入力")
                .accessibilityIdentifier("bguru-dictation")
                .help("音声入力（話した言葉をここに入れます）")
            }
        }
        .onChange(of: text) { _, v in dictation.textChanged(id: id, to: v) }
        .onChange(of: on) { _, v in if isOn?.wrappedValue != v { withAnimation(.snappy(duration: 0.2)) { isOn?.wrappedValue = v } } }
        .onDisappear { if dictation.isActive(id) || dictation.starting == id { dictation.stop() } }
        .alert(dictation.notice?.text ?? "", isPresented: Binding(
            get: { dictation.notice?.id == id },
            set: { if !$0, dictation.notice?.id == id { dictation.notice = nil } }
        )) {
            Button("OK", role: .cancel) {}
        }
    }

    private var pill: some View {
        let listening = dictation.isActive(id)
        let side = max(22, height - 10)
        return HStack(spacing: 6) {
            Button {
                withAnimation(.snappy(duration: 0.2)) { dictation.cancel() }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: side * 0.42, weight: .semibold))
                    .foregroundStyle(Color.dictationGray)
                    .frame(width: side, height: side)
                    .contentShape(Circle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("音声入力をやめる")
            .accessibilityIdentifier("bguru-dictation-cancel")

            DictationWaveform(levels: dictation.levels, active: listening)
                .frame(width: 48, height: side * 0.8)
                .accessibilityHidden(true)

            Button {
                withAnimation(.snappy(duration: 0.2)) { dictation.finish() }
            } label: {
                Image(systemName: "checkmark")
                    .font(.system(size: side * 0.42, weight: .bold))
                    .foregroundStyle(Color.dictationInk.opacity(1))
                    .colorInvert()
                    .frame(width: side, height: side)
                    .background(Circle().fill(Color.dictationInk))
                    .contentShape(Circle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("音声入力を止める")
            .accessibilityIdentifier("bguru-dictation-done")
        }
        .padding(.horizontal, 4)
        .frame(height: height)
        .background(Capsule().fill(Color.primary.opacity(0.07)))
    }
}

extension Color {
    /// マイク・✕ の灰色（アプリの緑の色味を付けない）。
    static var dictationGray: Color {
        #if os(iOS)
        Color(uiColor: .secondaryLabel)
        #else
        Color(nsColor: .secondaryLabelColor)
        #endif
    }
    /// ✓ の丸（明るい画面は黒・暗い画面は白）。
    static var dictationInk: Color {
        #if os(iOS)
        Color(uiColor: .label)
        #else
        Color(nsColor: .labelColor)
        #endif
    }
}

/// 聞いている間の波形（右から新しい音が流れてくる縦の棒）。始める前は点が並ぶ。
struct DictationWaveform: View {
    let levels: [Float]
    let active: Bool

    var body: some View {
        Canvas { ctx, size in
            let n = levels.count
            guard n > 0 else { return }
            let gap: CGFloat = 1.5
            let w = max(1, (size.width - gap * CGFloat(n - 1)) / CGFloat(n))
            for (i, v) in levels.enumerated() {
                let h = max(w, size.height * CGFloat(active ? min(1, v * 1.4) : 0))
                let x = CGFloat(i) * (w + gap)
                let r = CGRect(x: x, y: (size.height - h) / 2, width: w, height: h)
                ctx.fill(Path(roundedRect: r, cornerRadius: w / 2), with: .color(Color.dictationInk.opacity(active ? 0.8 : 0.3)))
            }
        }
        .animation(.linear(duration: 0.08), value: levels)
    }
}
