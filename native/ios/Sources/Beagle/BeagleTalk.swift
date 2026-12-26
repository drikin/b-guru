import Foundation
import SwiftUI
import UIKit

/// 🐶 ビーグルと話す（オーナー 2026-12-26「ローカルの Neural Engine 経由でチャットできる機能を、新規のタブか何かで」「壁打ちして
/// 相談したことを、投稿・記事・チャット・調べ物・他の AI へのプロンプトに」）。AI は端末の中だけで動く（Gemma 4 E2B）。
/// 会話は端末に置き、サーバには送らない。外に出るのは、🔎 で調べる言葉と、本人が送ったものだけ。
@MainActor
@Observable
final class BeagleTalk {
    static let shared = BeagleTalk()

    enum Model: Equatable {
        case none, downloading(Int), preparing(Double), ready
        case failed(String)
    }
    enum Phase: Equatable { case idle, loading, searching, reading, writing }

    private(set) var model = Model.none
    private(set) var phase = Phase.idle
    private(set) var messages: [TalkMessage] = [] {
        didSet {
            if empty != messages.isEmpty { empty = messages.isEmpty }
            let u = messages.last?.role == .me
            if unanswered != u { unanswered = u }
        }
    }
    /// 📊 計器。
    private(set) var meter = TalkMeter()
    private(set) var contextUsed = 0
    private(set) var firstWord: Double?
    private(set) var loadSeconds: Double?
    private(set) var reused = 0
    private(set) var dropped = 0
    private(set) var memoryMB = 0
    private(set) var heat = ProcessInfo.ThermalState.nominal
    var notice: String?
    /// 書きかけ（タブを移っても残る）。
    var input = ""
    var searchOn = false
    /// 🔎 この言葉で調べてよいか聞いている（送る前に見せて、直せる）。
    var asking: TalkSearch?

    let contextMax = 4096
    let downloadBytes: Int

    @ObservationIgnored private let files: GemmaModelStore?
    @ObservationIgnored private var downloader: GemmaDownloader?
    @ObservationIgnored private var engine: (any TalkEngine)?
    @ObservationIgnored private var loading: Task<(any TalkEngine)?, Never>?
    private var running: Task<Void, Never>?
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var token = ""
    @ObservationIgnored private var decision: CheckedContinuation<TalkSearch?, Never>?
    /// 書き出すたびに変わる番号: 新しい会話にしたあと、前の答えが書き込まない。
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var onScreen = false

    // MARK: 使える端末か

    /// iOS 27（Core AI）と、メモリ 8GB 以上の iPhone / iPad。
    static let supported: Bool = {
        if demo != nil { return true }
        #if canImport(CoreAI) && !targetEnvironment(simulator)
        if #available(iOS 27.0, *) { return ProcessInfo.processInfo.physicalMemory > 7_000_000_000 }
        #endif
        return false
    }()

    /// Dev only: BGURU_DEMO_BEAGLE=talk（決まった答え）| setup（受け取る前）| download（本当に受け取る。シミュレータ）。
    nonisolated static let demo: String? = {
        #if DEBUG
        return ProcessInfo.processInfo.environment["BGURU_DEMO_BEAGLE"]
        #else
        return nil
        #endif
    }()

    private init() {
        guard let u = Bundle.main.url(forResource: "gemma-model", withExtension: "json"),
              let spec = try? JSONDecoder().decode(GemmaModelSpec.self, from: Data(contentsOf: u)) else { files = nil; downloadBytes = 0; return }
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("BeagleModel", isDirectory: true)
        files = GemmaModelStore(folder: folder, spec: spec)
        downloadBytes = spec.bytes
        guard Self.supported else { return }
        if Self.demo == "talk" {
            model = .ready
        } else if Self.demo == "setup" {
            model = .none // 受け取り済みのシミュレータでも、案内の画面
        } else if files!.isReady {
            model = .ready
        } else if wantsModel {
            model = .downloading(files!.doneBytes)
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { BeagleTalk.shared.unloadIfIdle() }
        }
    }

    // MARK: モデルを受け取る

    private static let wantKey = "beagleModelWanted", cellularKey = "beagleModelCellular"
    /// 受け取りを頼んで、まだ終わっていない。
    private var wantsModel: Bool {
        get { UserDefaults.standard.bool(forKey: Self.wantKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.wantKey) }
    }
    var cellular: Bool {
        get { access(keyPath: \.cellular); return UserDefaults.standard.bool(forKey: Self.cellularKey) }
        set { withMutation(keyPath: \.cellular) { UserDefaults.standard.set(newValue, forKey: Self.cellularKey) } }
    }

    /// アプリが起動したとき: 受け取りの途中なら続ける（iOS が裏で受け取ったものを引き取る）。
    func resumeDownload() {
        guard Self.supported, wantsModel, case .downloading = model else { return }
        fetcher()?.start(cellular: cellular)
    }

    func download() {
        guard let files else { return }
        // 受け取る分と、組み立て中の分（約 1.2GB）と、iOS が Neural Engine 用に作る分。
        let need = files.missing.reduce(0) { $0 + files.spec.parts[$1].size } + 3_000_000_000
        let free = (try? files.folder.deletingLastPathComponent().resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage ?? .max
        guard free > Int64(need) else {
            model = .failed("空き容量が足りません（あと \(ByteCountFormatter.string(fromByteCount: Int64(need) - free, countStyle: .file)) 空けてください）")
            return
        }
        wantsModel = true
        model = .downloading(files.doneBytes)
        fetcher()?.start(cellular: cellular)
    }

    func pauseDownload() {
        wantsModel = false
        cellular = false // 次に受け取るときは、また Wi-Fi から
        downloader?.stop()
        model = .none
    }

    /// 途中まで受け取った分があるか。
    var partial: Bool { access(keyPath: \.partial); return (files?.doneBytes ?? 0) > 0 }

    func deleteModel() {
        stop()
        wantsModel = false
        cellular = false
        engine = nil
        loadSeconds = nil
        model = .none
        let old = worker
        guard let f = fetcher() else { return }
        Task {
            await old?.value
            f.remove { Task { @MainActor in BeagleTalk.shared.withMutation(keyPath: \.partial) {} } }
        }
    }

    private func fetcher() -> GemmaDownloader? {
        guard let files else { return nil }
        if let downloader { return downloader }
        let d = GemmaDownloader(store: files, background: true) { u in
            Task { @MainActor in BeagleTalk.shared.took(u) }
        }
        downloader = d
        return d
    }

    private func took(_ u: GemmaDownloader.Update) {
        switch u {
        case .progress(let n): if wantsModel { model = .downloading(n) }
        case .preparing(let p): if wantsModel { model = .preparing(p) }
        case .ready:
            guard wantsModel else { return }
            wantsModel = false
            cellular = false
            model = .ready
            if onScreen { warmUp() }
        case .failed(let m):
            wantsModel = false
            model = .failed(m)
        }
    }

    /// AppDelegate: 裏での受け取りが進んで、iOS がアプリを起こした。
    func backgroundEvents(_ id: String, done: @escaping @MainActor @Sendable () -> Void) {
        guard id == GemmaDownloader.sessionID, let f = fetcher() else { done(); return }
        f.whenBackgroundEventsFinish { Task { @MainActor in done() } }
        if wantsModel { f.start(cellular: cellular) }
    }

    // MARK: 会話

    /// 相談の置き場所: iCloud のバックアップに入れないフォルダ（「端末の中だけ」）。ファイルは人ごと、ログアウトで全部消す。
    private static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("BeagleTalk", isDirectory: true)
    private static func file(_ token: String) -> URL? {
        LocalCache.url("talk", token: token).map { folder.appendingPathComponent($0.lastPathComponent) }
    }

    /// ログインした人の会話を開く。
    func attach(token: String) {
        guard token != self.token else { return }
        clearAll()
        self.token = token
        messages = Self.file(token).flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode([TalkMessage].self, from: $0) } ?? []
    }

    func signedOut() {
        clearAll()
        token = ""
        try? FileManager.default.removeItem(at: Self.folder)
    }

    private func clearAll() {
        stop()
        generation += 1
        messages = []
        input = ""
        searchOn = false
        notice = nil
        meter = TalkMeter()
        contextUsed = 0; dropped = 0; reused = 0; firstWord = nil
    }

    func newTalk() {
        clearAll()
        save()
    }

    private func save() {
        guard let u = Self.file(token), let d = try? JSONEncoder().encode(messages) else { return }
        var f = Self.folder, v = URLResourceValues()
        v.isExcludedFromBackup = true
        try? FileManager.default.createDirectory(at: f, withIntermediateDirectories: true)
        try? f.setResourceValues(v)
        try? d.write(to: u, options: .atomic)
    }

    var busy: Bool { running != nil }
    /// 会話がまだない / 最後の質問に答えていない（1 文字ごとに変わらないので、読む画面は描き直されない）。
    private(set) var empty = true
    private(set) var unanswered = false

    /// タブが見えた: モデルを読み込んでおく。
    func shown(_ on: Bool) {
        onScreen = on
        if on { warmUp() }
    }

    /// アプリが裏に回った: 計算を止める（途中まで書いた分は残る）。
    func background() { if phase != .loading, asking == nil { stop() } } // 準備中・言葉の確認中は、戻ってから続ける

    private func warmUp() {
        guard model == .ready, engine == nil, loading == nil else { return }
        failedOnce = false
        Task { await load() }
    }

    private func load() async {
        guard engine == nil, loading == nil else { return }
        if phase == .idle { phase = .loading }
        let t = ContinuousClock.now
        let files = files
        let job = Task.detached(priority: .userInitiated) { () -> (any TalkEngine)? in
            #if DEBUG
            if BeagleTalk.demo == "talk" { return DemoTalkEngine() }
            #endif
            #if canImport(CoreAI) && !targetEnvironment(simulator)
            if #available(iOS 27.0, *), let files {
                do { return try await GemmaEngine.load(files) } catch { NSLog("[beagle-talk] load failed: %@", String(describing: error)) }
            }
            #endif
            return nil
        }
        loading = job
        // 最初の 1 回は数分かかることがある: その間に画面が消えて止まらないように。
        UIApplication.shared.isIdleTimerDisabled = true
        let e = await job.value
        UIApplication.shared.isIdleTimerDisabled = false
        loading = nil
        if model == .ready { engine = e }
        failedOnce = e == nil
        if e == nil { notice = "ビーグルを起こせませんでした。アプリを開き直してみてください" } else { loadSeconds = (ContinuousClock.now - t).seconds }
        if phase == .loading, running == nil { phase = .idle }
        measure()
    }

    /// 起きるのを待つ（最初の 1 回は数分のことも）。待っている間も「止める」が効く。裏にいる間は始めない。
    private func wake() async -> (any TalkEngine)? {
        failedOnce = false // 前にだめだったときも、もう一度起こしてみる
        while !Task.isCancelled {
            if let engine, UIApplication.shared.applicationState != .background { return engine }
            if engine == nil {
                phase = .loading
                if loading == nil {
                    if failedOnce { failedOnce = false; return nil }
                    warmUp()
                }
            }
            try? await Task.sleep(for: .milliseconds(150))
        }
        return nil
    }
    /// 起こせなかった（wake が 1 度だけ見る）。
    @ObservationIgnored private var failedOnce = false

    private func unloadIfIdle() {
        guard running == nil, worker == nil else { return }
        engine = nil
        loadSeconds = nil
    }

    func send() {
        let q = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !busy, model == .ready else { return }
        guard q.count <= 3000 else { notice = "一度に渡せるのは 3,000 字までです（いま \(q.count) 字）"; return }
        input = ""
        let look = searchOn
        searchOn = false
        messages.append(TalkMessage(role: .me, text: q))
        save()
        run { [self] in
            if look { await lookUp(q) }
            guard !Task.isCancelled else { return }
            await answer()
        }
    }

    /// 最後の答えを作り直す。
    func retry() {
        guard !busy, model == .ready, let last = messages.last else { return }
        let old = last.role == .beagle ? messages.removeLast() : nil
        guard messages.last?.role == .me else { if let old { messages.append(old) }; return }
        let gen = generation
        run { [self] in
            await answer()
            // 何も書けずに終わった（すぐ止めた・裏に回った）: 前の答えに戻す。
            if let old, gen == generation, messages.last?.role == .me { messages.append(old); save() }
        }
    }

    func stop() {
        running?.cancel()
        decide(nil)
    }

    /// 🔎 の確認への返事（nil = 調べずに答える）。
    func decide(_ s: TalkSearch?) {
        asking = nil
        decision?.resume(returning: s)
        decision = nil
    }

    private func run(_ body: @escaping @MainActor () async -> Void) {
        notice = nil
        running = Task {
            await body()
            running = nil
            phase = .idle
            measure()
        }
    }

    private var turns: [TalkRequest.Turn] { messages.map { .init(mine: $0.role == .me, text: $0.given, tokens: $0.tokens) } }

    private func answer() async {
        let gen = generation
        let m = TalkMessage(role: .beagle, text: "")
        let r = TalkRequest(system: TalkPrompts.system(today: .now), turns: turns, maxTokens: 700, temperature: 0.7)
        messages.append(m)
        let got = await generate(r) { [self] s in
            guard gen == generation, let i = messages.lastIndex(where: { $0.id == m.id }) else { return }
            messages[i].text = s
        }
        guard gen == generation, let i = messages.lastIndex(where: { $0.id == m.id }) else { return }
        if messages[i].text.isEmpty { messages.remove(at: i) } else {
            messages[i].text = messages[i].text.trimmingCharacters(in: .whitespacesAndNewlines)
            messages[i].tokens = got.tokens
            messages[i].cut = got.complete ? nil : true
        }
        save()
    }

    /// 🔎 調べる言葉を決めて（端末の中）、本人に見せ、よければその言葉だけを Wikipedia / Open-Meteo に渡す。
    private func lookUp(_ q: String) async {
        let gen = generation
        phase = .searching
        let weather = TalkSearch.isWeather(q)
        var t = turns
        if !t.isEmpty { t[t.count - 1] = .init(mine: true, text: q + "\n\n" + (weather ? TalkPrompts.searchPlace : TalkPrompts.searchWord), tokens: nil) }
        var said = ""
        _ = await generate(TalkRequest(system: TalkPrompts.system(today: .now), turns: t, maxTokens: 24, temperature: 0, aside: true)) { said = $0 }
        guard !Task.isCancelled, gen == generation, engine != nil else { return }
        phase = .searching
        let first = TalkSearch(word: TalkPrompts.cleanWord(said) ?? "", weather: weather)
        let go = await withCheckedContinuation { c in
            decision = c
            asking = first
        }
        guard !Task.isCancelled, gen == generation, let go else { return }
        let word = String(go.word.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
        guard !word.isEmpty else { return }
        var found: [TalkSource] = []
        if weather {
            let s = await BeagleLookup.weather(place: word, day: TalkSearch.day(q))
            if s.hasSuffix("（Open-Meteo）") { found = [TalkSource(title: "天気", text: s, url: "https://open-meteo.com/")] }
        } else {
            found = await BeagleResearch.search(word)
        }
        guard gen == generation, let i = messages.indices.last, messages[i].role == .me else { return }
        messages[i].searched = word
        messages[i].sources = found
        if found.isEmpty { notice = "「\(word)」は見つかりませんでした。知っている範囲で答えます" }
        save()
    }

    /// 相談を、投稿・チャット・記事・依頼文の下書きにする。画面（TalkExportSheet）が文を受け取る。
    func draft(_ kind: TalkExport, _ show: @escaping @MainActor (String) -> Void, finished: @escaping @MainActor (_ complete: Bool, _ dropped: Int) -> Void) {
        guard !busy, model == .ready, !messages.isEmpty else { finished(false, 0); return }
        let r = TalkRequest(system: TalkPrompts.system(today: .now), turns: turns + [.init(mine: true, text: kind.ask, tokens: nil)],
                            maxTokens: kind.maxTokens, temperature: 0.4, aside: true)
        run { [self] in
            var last = ""
            // 新しい文が出るまでは、前の下書きを残す。
            let got = await generate(r) { last = $0; if !last.isEmpty { show(last) } }
            if !last.isEmpty { show(TalkPrompts.cleanDraft(last)) }
            finished(got.complete, got.dropped)
        }
    }

    /// AI に頼み、できた所までの文を渡す（多くて 1 秒に 15 回ほど）。
    private func generate(_ r: TalkRequest, _ show: @escaping @MainActor (String) -> Void) async -> (tokens: [Int32]?, complete: Bool, dropped: Int) {
        // 止めた前の計算が終わるのを待つ（履歴は 1 つ）。
        await worker?.value
        guard let engine = await wake() else { return (nil, false, 0) }
        phase = .reading
        meter.begin()
        firstWord = nil
        let began = ContinuousClock.now
        let (events, feed) = AsyncStream<TalkEvent>.makeStream()
        let failure = FailureBox()
        let job = Task.detached(priority: .userInitiated) {
            do { try await engine.generate(r) { feed.yield($0) } } catch is CancellationError {} catch {
                failure.text = String(describing: error)
            }
            feed.finish()
        }
        worker = job
        var text = "", tokens: [Int32]?, complete = false, left = 0, used = contextUsed, live = meter
        var drawn = ContinuousClock.now
        func draw() {
            meter = live
            contextUsed = used
            show(text)
            drawn = .now
        }
        await withTaskCancellationHandler {
            for await e in events {
                switch e {
                case .prepared(let total, let again, let gone):
                    used = total; reused = again; left = gone
                    if !r.aside { dropped = gone }
                case .step(let s):
                    if s.kind == .write, phase != .writing {
                        phase = .writing
                        firstWord = (ContinuousClock.now - began).seconds
                    }
                    if s.kind == .write { used += 1 }
                    live.add(s)
                    if ContinuousClock.now - drawn > .milliseconds(66) { draw() }
                case .text(let s): text += s
                case .finished(let t, let all, let limited):
                    tokens = t; used = all; complete = !limited
                }
            }
        } onCancel: { job.cancel() }
        draw()
        await job.value
        worker = nil
        if let f = failure.text {
            NSLog("[beagle-talk] %@", f)
            notice = "途中で止まりました。もう一度試してください"
        }
        measure()
        return (tokens, complete, left)
    }

    private final class FailureBox: @unchecked Sendable { var text: String? } // 書くのは job、読むのは job が終わってから

    // MARK: 📊

    func measure() {
        var i = task_vm_info_data_t(), n = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let ok = withUnsafeMutablePointer(to: &i) { p in
            p.withMemoryRebound(to: integer_t.self, capacity: Int(n)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &n) }
        }
        if ok == KERN_SUCCESS { memoryMB = Int(i.phys_footprint / 1_000_000) }
        heat = ProcessInfo.processInfo.thermalState
    }

    #if DEBUG
    /// BGURU_DEMO_BEAGLE=talk: 見本の会話を入れる。
    func debugLoadDemo() {
        guard Self.demo == "talk", messages.isEmpty else { return }
        messages = [
            TalkMessage(role: .me, text: "収録部屋の反響が気になる。予算は 3 万円くらい。"),
            TalkMessage(role: .beagle, text: "まずは**正面の壁**と、モニターの裏が効きそうだわん。\n\n1. 吸音パネルを 6 枚\n2. 厚手のカーテン\n3. 机の上に布\n\nいちばん響くのはどのあたり？"),
        ]
    }
    #endif
}

/// Wikipedia（日本語）で言葉を引く。渡すのはその言葉だけ。
enum BeagleResearch {
    static func search(_ word: String) async -> [TalkSource] {
        var c = URLComponents(string: "https://ja.wikipedia.org/w/api.php")!
        c.queryItems = [.init(name: "action", value: "query"), .init(name: "format", value: "json"), .init(name: "formatversion", value: "2"),
                        .init(name: "generator", value: "search"), .init(name: "gsrsearch", value: word), .init(name: "gsrlimit", value: "3"),
                        .init(name: "prop", value: "extracts|info"), .init(name: "exintro", value: "1"), .init(name: "explaintext", value: "1"),
                        .init(name: "exlimit", value: "3"), .init(name: "exchars", value: "500"), .init(name: "inprop", value: "url")]
        guard let u = c.url, let j = try? await BeagleLookup.json(u) else { return [] }
        return parse(j)
    }

    static func parse(_ j: [String: Any]) -> [TalkSource] {
        let pages = ((j["query"] as? [String: Any])?["pages"] as? [[String: Any]]) ?? []
        return pages.sorted { ($0["index"] as? Int ?? 99) < ($1["index"] as? Int ?? 99) }.compactMap { p in
            guard let t = p["title"] as? String, let x = (p["extract"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !x.isEmpty,
                  let u = p["fullurl"] as? String, u.hasPrefix("https://ja.wikipedia.org/") else { return nil }
            return TalkSource(title: t, text: String(x.prefix(500)), url: u)
        }
    }
}

#if DEBUG
/// デモ（シミュレータ・UI テスト）: 決まった文を、本物に近い速さで返す。
final class DemoTalkEngine: TalkEngine, @unchecked Sendable {
    let context = 4096
    func generate(_ r: TalkRequest, _ event: @escaping @Sendable (TalkEvent) -> Void) async throws {
        let asked = r.turns.last?.text ?? ""
        let say: String
        if asked.contains(TalkPrompts.searchWord) { say = "吸音" }
        else if asked == TalkExport.article.ask { say = "# 収録部屋の反響を 3 万円で直す\n\n反響が気になっている。\n\n## やること\n\n- 吸音パネルを 6 枚\n- モニターの裏にも貼る\n\n## まとめ\n\nまず週末に試す。" }
        else if asked == TalkExport.prompt.ask { say = "## 背景\n- 収録部屋の反響\n\n## 頼みたいこと\n- パネルの配置案" }
        else if asked == TalkExport.post.ask { say = "収録部屋の反響が気になっていて、週末に吸音パネルを 6 枚貼ってみることにした。モニターの裏と正面の壁から。" }
        else if asked == TalkExport.chat.ask { say = "吸音パネル、どこに貼るのがいちばん効くと思う？" }
        else { say = "いい案だわん。まずは **正面の壁** から試して、手を叩いて響きを比べてみよう。" + String(repeating: "場所を変えて聞き比べるのがおすすめ。", count: 4) }
        event(.prepared(total: 420, reused: 0, dropped: 0))
        for _ in 0..<4 { try await Task.sleep(for: .milliseconds(40)); event(.step(TalkStep(kind: .read, tokens: 105, wall: 0.04, compute: 0.036))) }
        var n = 0
        for c in say {
            try await Task.sleep(for: .milliseconds(22))
            n += 1
            event(.step(TalkStep(kind: .write, tokens: 1, wall: 0.02 + Double(n % 7) * 0.001, compute: 0.018)))
            event(.text(String(c)))
        }
        event(.finished(tokens: [], context: 420 + n, hitLimit: false))
    }
}
#endif
