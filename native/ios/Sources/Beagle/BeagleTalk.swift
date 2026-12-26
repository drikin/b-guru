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
    enum Phase: Equatable { case idle, loading, reading, writing }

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
    /// 覚え書き: 相談をまたいで覚えていること（本人が見て直せる。送り先は端末の中の AI だけ）。
    var notes = ""
    /// 投稿・送信の途中（二度押しで 2 つ出さない）。
    private(set) var delivering: UUID?
    /// 🐾 送ると「おまかせ」になる。
    var errandOn = false

    let contextMax = 4096
    let downloadBytes: Int

    @ObservationIgnored private let files: GemmaModelStore?
    @ObservationIgnored private var downloader: GemmaDownloader?
    @ObservationIgnored private var engine: (any TalkEngine)?
    @ObservationIgnored private var loading: Task<(any TalkEngine)?, Never>?
    private var running: Task<Void, Never>?
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var token = ""
    @ObservationIgnored private weak var chat: ChatStore?
    @ObservationIgnored private weak var timeline: TimelineStore?
    /// 会話のここまでは、もう覚え書きにした。
    @ObservationIgnored private var learned = 0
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
        UserDefaults.standard.removeObject(forKey: Self.warmKey)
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

    // MARK: 💬 チャットの @ビーグル

    /// 準備が済んでいるモデルの版。
    private static let warmKey = "beagleModelWarm"
    /// チャットの質問に答えている間（タブの表示は「書いている途中」にしない）。
    private(set) var answeringChat = false
    private static let chatKey = "beagleTalkAnswersChat"
    /// チャットで自分が @ビーグル と呼んだとき、この端末のビーグルが答えるか（既定は入）。
    var answersChat: Bool {
        get { access(keyPath: \.answersChat); return UserDefaults.standard.object(forKey: Self.chatKey) as? Bool ?? true }
        set { withMutation(keyPath: \.answersChat) { UserDefaults.standard.set(newValue, forKey: Self.chatKey) } }
    }

    /// 自分の @ビーグル への答え。nil = いまは答えない（モデルがない・使っている最中・間に合わない・サーバの仕事）→ サーバのビーグルへ。
    func answerChat(_ q: String, asker: String, recent: [ChatCall.Line], posts: [ChatCall.Line]) async -> String? {
        guard Self.supported, answersChat, model == .ready, !ChatCall.needsServer(q), UIApplication.shared.applicationState != .background else { return nil }
        // 最初の 1 回の準備（数分）は、タブを開いたときにする。チャットの 1 言では始めない。
        guard engine != nil || UserDefaults.standard.string(forKey: Self.warmKey) == files?.spec.version || Self.demo == "talk" else { return nil }
        if learning { running?.cancel(); await running?.value }
        guard !busy else { return nil }
        let kept = notice
        var out: String?
        answeringChat = true
        run { [self] in
            // ここで下ろす: 待っている人（whenFree）が動き出すときには、もう空いている（外で下ろすと、空くのを待つ側が
            // 先に動いて送信と順番待ちを往復し続け、アプリが落ちた: 2026-12-26 のレビュー）。
            defer { answeringChat = false }
            // 天気と「〇〇って何」は、先に調べて渡す（遅ければ、なしで答える）。
            let facts = Self.demo == "talk" ? nil : await Self.within(.seconds(3)) { await BeagleLookup.facts(for: q) }
            guard !Task.isCancelled else { return }
            var said = ""
            let r = TalkRequest(system: ChatCall.system(today: .now), turns: [.init(mine: true, text: ChatCall.prompt(q, asker: asker, recent: recent, posts: posts, facts: facts), tokens: nil)],
                                maxTokens: 400, temperature: 0.3, aside: true)
            let got = await generate(r) { said = $0 }
            guard !Task.isCancelled, got.tokens != nil else { return }
            out = ChatCall.clean(said, complete: got.complete, looked: facts != nil)
        }
        let mine = running
        let limit = Task { try? await Task.sleep(for: ChatCall.deadline); if !Task.isCancelled { mine?.cancel() } }
        await mine?.value
        limit.cancel()
        if notice == nil || notice == Self.halfway { notice = kept } // タブの案内は、チャットの答えで消したり増やしたりしない
        return out
    }

    private nonisolated static func within(_ d: Duration, _ work: @escaping @Sendable () async -> String?) async -> String? {
        await withTaskGroup(of: String?.self) { g in
            g.addTask { await work() }
            g.addTask { try? await Task.sleep(for: d); return nil }
            let first = await g.next() ?? nil
            g.cancelAll()
            return first
        }
    }

    // MARK: 会話

    /// 相談の置き場所: iCloud のバックアップに入れないフォルダ（「端末の中だけ」）。ファイルは人ごと、ログアウトで全部消す。
    private static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("BeagleTalk", isDirectory: true)
    static func file(_ token: String, _ name: String = "talk") -> URL? {
        LocalCache.url(name, token: token).map { folder.appendingPathComponent($0.lastPathComponent) }
    }

    /// ログインした人の会話を開く。
    func attach(token: String, chat: ChatStore, timeline: TimelineStore) {
        self.chat = chat
        chat.localBeagle = { q, asker, recent, posts in
            await BeagleTalk.shared.answerChat(q, asker: asker, recent: recent.map { .init(name: $0.name, text: $0.text, mine: $0.beagle) },
                                               posts: posts.map { .init(name: $0.name, text: $0.text) })
        }
        self.timeline = timeline
        guard token != self.token else { return }
        clearAll()
        unlearned = []
        self.token = token
        messages = Self.file(token).flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode([TalkMessage].self, from: $0) } ?? []
        notes = Self.file(token, "notes").flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(String.self, from: $0) } ?? ""
        // 0.3.26 までに話したことがある = 準備は済んでいる。
        if model == .ready, !messages.isEmpty || !notes.isEmpty, UserDefaults.standard.string(forKey: Self.warmKey) == nil {
            UserDefaults.standard.set(files?.spec.version, forKey: Self.warmKey)
        }
    }

    func signedOut() {
        clearAll()
        notes = ""
        unlearned = []
        token = ""
        try? FileManager.default.removeItem(at: Self.folder)
    }

    private func clearAll() {
        stop()
        generation += 1
        messages = []
        input = ""
        errandOn = false
        BeagleErrand.shared.reset()
        notice = nil
        meter = TalkMeter()
        learned = 0
        contextUsed = 0; dropped = 0; reused = 0; firstWord = nil
    }

    func newTalk() {
        unlearned = Array((unlearned + mine(from: learned)).suffix(30))
        clearAll()
        save()
        // 前の相談から、覚えておくことを抜き出す（答えを待たせないよう、画面は先に新しくする）。
        if !unlearned.isEmpty { Task { await running?.value; if !busy { run { [self] in await learn() } } } }
    }

    // MARK: 覚え書き

    private static let notesKey = "beagleTalkNotes"
    /// 相談から覚えるか（既定は入）。
    var remembers: Bool {
        get { access(keyPath: \.remembers); return UserDefaults.standard.object(forKey: Self.notesKey) as? Bool ?? true }
        set {
            withMutation(keyPath: \.remembers) { UserDefaults.standard.set(newValue, forKey: Self.notesKey) }
            unlearned = []
            learned = messages.count // 切っていた間の発言は、入れ直しても覚えない
        }
    }

    /// 本人の発言（おまかせの目標や、下書きの頼みごとも含む）。
    private func mine(from i: Int) -> [String] { messages.dropFirst(i).filter { $0.role == .me && TalkPrompts.worthNoting($0.text) }.map(\.text) }

    /// まだ覚え書きにしていない、前の相談の発言（途中で止めても、次の機会に使う）。
    @ObservationIgnored private var unlearned: [String] = []
    /// 覚え書きを作っている間（人が何か送ったら、すぐ譲る）。
    private(set) var learning = false

    private func learn() async {
        guard remembers else { unlearned = []; return }
        guard model == .ready, !unlearned.isEmpty, !Task.isCancelled else { return }
        let owner = token, said = unlearned
        learning = true
        defer { learning = false }
        guard let got = await ask("あなたは覚え書き係です。指示された形だけで書きます。", TalkPrompts.remember(said), max: 220), owner == token else { return }
        unlearned = []
        keepNotes(TalkPrompts.mergeNotes(notes, got))
    }

    /// 覚え書きを作っていたら止め、チャットに答えていたら待って、空いたらすぐ `go`。
    func whenFree(_ go: @escaping @MainActor () -> Void) {
        guard learning || answeringChat, let running else { return go() }
        if learning { running.cancel() } // チャットの答えは数秒なので、終わるのを待つ
        Task {
            await running.value
            guard !learning, !answeringChat else { return } // 念のため: 空いていないなら、押し直してもらう
            go()
        }
    }

    /// 本人が見て直した・忘れさせた: ここまでの発言から、また覚え直さない。
    func rewriteNotes(_ s: String) {
        unlearned = []
        learned = messages.count
        keepNotes(s)
    }

    private func keepNotes(_ s: String) {
        notes = String(s.prefix(1200))
        Self.write(notes, token, "notes")
    }

    private func save() {
        Self.write(messages, token)
    }

    static func write<T: Encodable>(_ value: T, _ token: String, _ name: String = "talk") {
        guard let u = file(token, name), let d = try? JSONEncoder().encode(value) else { return }
        var f = folder, v = URLResourceValues()
        v.isExcludedFromBackup = true
        try? FileManager.default.createDirectory(at: f, withIntermediateDirectories: true)
        try? f.setResourceValues(v)
        try? d.write(to: u, options: .atomic)
    }

    var busy: Bool { running != nil }
    /// 会話がまだない / 最後の質問に答えていない（1 文字ごとに変わらないので、読む画面は描き直されない）。
    private(set) var empty = true
    private(set) var unanswered = false
    /// 最後がおまかせの結果か下書き / 会話に、会員の投稿をもとにした結果がある。
    var lastIsCard: Bool { messages.last?.errand != nil || messages.last?.act != nil }
    var usesPosts: Bool { messages.contains { $0.errand?.usesPosts == true } }

    /// タブが見えた: モデルを読み込んでおく。
    func shown(_ on: Bool) {
        onScreen = on
        if on { warmUp() }
    }

    /// アプリが裏に回った: 計算を止める（途中まで書いた分は残る）。
    func background() { save(); if phase != .loading { stop() } } // 準備中の質問は、戻ってから答える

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
        if e == nil { notice = "ビーグルを起こせませんでした。アプリを開き直してみてください" } else {
            loadSeconds = (ContinuousClock.now - t).seconds
            UserDefaults.standard.set(files?.spec.version, forKey: Self.warmKey)
        }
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
        guard !q.isEmpty, model == .ready else { return }
        if learning || answeringChat { return whenFree { [self] in send() } }
        guard !busy else { return }
        guard delivering == nil else { notice = "送っている途中です。少し待ってください"; return }
        guard q.count <= 3000 else { notice = "一度に渡せるのは 3,000 字までです（いま \(q.count) 字）"; return }
        if errandOn, q.count > 400 { notice = "おまかせの目標は 400 字までです（いま \(q.count) 字）"; return }
        input = ""
        if errandOn {
            errandOn = false
            return BeagleErrand.shared.begin(q)
        }
        let open = messages.last { $0.act != nil && $0.act?.sent != true }.flatMap { m in messages.suffix(3).contains { $0.id == m.id } ? m : nil }
        messages.append(TalkMessage(role: .me, text: q))
        save()
        switch TalkIntent.of(q, draftShown: open != nil) {
        case .talk: run { [self] in await answer() }
        case .research: BeagleErrand.shared.begin(q, asked: messages.last!.id)
        case .make(let kind):
            // もう出ている下書きへの「投稿して」: 送るのは、本人がボタンを押したとき。
            if let open, open.act?.kind == kind, TalkIntent.wantsEdit(q), open.act?.maybeSent != true {
                run { [self] in await revise(open, q) }
            } else if let open, open.act?.kind == kind {
                say("上の下書きのボタンを押すと送るわん。直したいところがあれば言ってね。")
            } else { run { [self] in await make(kind, q, instead: TalkIntent.replaces(q) && open?.act?.maybeSent != true ? open : nil) } }
        case .revise:
            if open!.act!.maybeSent { say("その下書きは、もう届いているかもしれないわん。先に「もう一度送る」で確かめてね。") } else { run { [self] in await revise(open!, q) } }
        case .drop: drop(open!.id)
        case .status:
            guard let act = messages.last(where: { $0.act != nil })?.act else { return run { [self] in await answer() } }
            if act.maybeSent { return say("届いたか、まだ分からないわん。「もう一度送る」を押すと、先に確かめるよ。") }
            say(act.sent == true ? "うん、\(act.kind == .chat ? "チャットに送って" : "投稿して")あるわん。" : act.kind == .prompt ? "依頼文は、コピーして使ってね。" : "まだだわん。下書きの「\(act.kind.doit)」を押すと送るよ。")
        }
    }

    /// 最後の答えを作り直す。
    func retry() {
        guard !busy, model == .ready, let last = messages.last, last.errand == nil, last.act == nil else { return }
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

    // MARK: 🐾 おまかせから（BeagleErrand）。AI は 1 つなので、会話と同じ順番待ちに入る。

    func perform(_ body: @escaping @MainActor () async -> Void) {
        guard !busy else { return }
        run(body)
    }

    /// 会話とは別の、1 回だけの頼みごと。nil = 止めた・できなかった。
    func ask(_ system: String, _ text: String, max: Int, _ show: @escaping @MainActor (String) -> Void = { _ in }) async -> String? {
        var said = ""
        let r = TalkRequest(system: system, turns: [.init(mine: true, text: text, tokens: nil)], maxTokens: max, temperature: 0, aside: true)
        let got = await generate(r) { said = $0; show($0) }
        return got.tokens == nil || Task.isCancelled ? nil : said
    }

    /// 目標を、自分の発言として会話に入れる。
    func errandAsked(_ goal: String) -> UUID {
        let m = TalkMessage(role: .me, text: goal)
        messages.append(m)
        save()
        return m.id
    }
    /// できあがり: 目標のすぐ後ろに置く。「これも調べる」なら、前の結果を書き直す。
    func errandDone(_ e: Errand, after asked: UUID?, replacing old: UUID?) {
        if let i = messages.firstIndex(where: { $0.id == old }) {
            messages[i].text = e.result
            messages[i].errand = e
            messages[i].tokens = nil
        } else {
            let at = messages.firstIndex { $0.id == asked }.map { $0 + 1 } ?? messages.count
            messages.insert(TalkMessage(role: .beagle, text: e.result, errand: e), at: at)
        }
        save()
    }
    func errandDropped(_ asked: UUID) {
        messages.removeAll { $0.id == asked }
        save()
    }

    private var turns: [TalkRequest.Turn] { messages.map { .init(mine: $0.role == .me, text: $0.given, tokens: $0.tokens) } }

    private func answer() async {
        let gen = generation
        let m = TalkMessage(role: .beagle, text: "")
        let r = TalkRequest(system: TalkPrompts.system(today: .now, notes: remembers ? notes : ""), turns: turns, maxTokens: 700, temperature: 0.7)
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
        // 長くなって手前を落とした: 落ちた分から、覚えておくことを抜き出す。
        if got.dropped > learned {
            unlearned += messages[learned..<min(got.dropped, messages.count)].filter { $0.role == .me && TalkPrompts.worthNoting($0.text) }.map(\.text)
            learned = got.dropped
        }
        if !unlearned.isEmpty { await learn() }
    }

    // MARK: 下書きを作って、送る（会話の中のカード）

    /// カードを片付ける（送ったものは残す）。
    private func remove(_ id: UUID) {
        guard let i = messages.firstIndex(where: { $0.id == id }), messages[i].act?.sent != true else { return }
        messages.remove(at: i)
        if i < learned { learned -= 1 }
    }

    private func say(_ text: String) {
        messages.append(TalkMessage(role: .beagle, text: text))
        save()
    }

    /// ボタンから: ここまでの相談を下書きにする。
    func make(_ kind: TalkExport) {
        guard !busy, delivering == nil, model == .ready, !messages.isEmpty else { return }
        run { [self] in await make(kind, nil, instead: nil) }
    }

    /// `said` = 話して頼んだときの言葉（会話の最後にもう入っている）。
    private func make(_ kind: TalkExport, _ said: String?, instead old: TalkMessage?) async {
        var t = turns
        if said != nil { t.removeLast() }
        t.append(.init(mine: true, text: kind.ask(said), tokens: nil))
        await draft(TalkMessage(role: .beagle, text: "", act: TalkAct(kind: kind)), t, kind.maxTokens, instead: old)
    }

    private func revise(_ old: TalkMessage, _ said: String) async {
        guard let act = old.act else { return }
        await draft(TalkMessage(role: .beagle, text: "", act: TalkAct(kind: act.kind)), turns.dropLast() + [.init(mine: true, text: TalkExport.revise(old.text, said), tokens: nil)], act.kind.maxTokens, instead: old)
    }

    /// 下書きを書く。直すときは、できたら前のカードを片付ける（途中で止めたら、前のカードが残る）。
    private func draft(_ m: TalkMessage, _ t: [TalkRequest.Turn], _ max: Int, instead old: TalkMessage?) async {
        let gen = generation
        messages.append(m)
        let r = TalkRequest(system: TalkPrompts.writer(today: .now), turns: t, maxTokens: max, temperature: 0.4, aside: true)
        let show: @MainActor (String) -> Void = { [self] s in
            guard gen == generation, let i = messages.lastIndex(where: { $0.id == m.id }) else { return }
            messages[i].text = s
        }
        var got = await generate(r, show)
        // 直していない（小さな AI は、頼みを聞き流すことがある）: 1 度だけ、選び方を散らしてやり直す。
        if let old, got.complete, gen == generation, messages.last(where: { $0.id == m.id }).map({ TalkPrompts.cleanDraft($0.text) }) == old.text {
            var again = r
            again.temperature = 1
            got = await generate(again, show)
            if gen == generation, messages.last(where: { $0.id == m.id }).map({ TalkPrompts.cleanDraft($0.text) }) == old.text { notice = "うまく直せませんでした。カードの文を押すと、直接直せます" }
        }
        guard gen == generation, let i = messages.lastIndex(where: { $0.id == m.id }) else { return }
        messages[i].text = TalkPrompts.cleanDraft(messages[i].text)
        if messages[i].text.isEmpty || (old != nil && got.tokens == nil) { messages.remove(at: i) } else {
            messages[i].cut = got.complete ? nil : true
            if got.dropped > 0 { notice = "長い相談なので、最初のほうは下書きに入っていません" }
            if let old { remove(old.id) }
        }
        save()
    }

    func editDraft(_ id: UUID, _ text: String) {
        guard delivering != id, !busy, let i = messages.firstIndex(where: { $0.id == id }), messages[i].act?.sent != true, messages[i].act?.maybeSent != true else { return }
        messages[i].text = text
    }

    /// やめる: 送らずに片付ける。
    func drop(_ id: UUID) {
        guard delivering != id, let i = messages.firstIndex(where: { $0.id == id }) else { return }
        guard messages[i].act?.sent != true else { return }
        let maybe = messages[i].act?.maybeSent == true
        remove(id)
        say(maybe ? "わかった、もう送らないね。前の分は届いているかもしれないから、見てみてね。" : "わかった、送らずにおくね。")
    }

    /// 「投稿する」「チャットに送る」: 本人が押したときだけ。
    func deliver(_ id: UUID) {
        guard delivering == nil, !busy, let m = messages.first(where: { $0.id == id }), let act = m.act, act.sent != true else { return }
        let text = m.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        notice = nil
        delivering = id
        Task {
            defer { delivering = nil }
            switch act.kind {
            case .post, .article: await publish(id, text, tried: act.tried)
            case .chat: await sendToChat(id, text, act.client, act.tried)
            case .prompt: break
            }
        }
    }

    private func publish(_ id: UUID, _ text: String, tried: Date?) async {
        if Self.demo == "talk" {
            try? await Task.sleep(for: .milliseconds(500))
            return delivered(id, post: 1)
        }
        guard let api = timeline?.api else { notice = "送れませんでした。アプリを開き直してみてください"; return }
        // 前に返事が届かなかった: もう出ているなら、2 つめは出さない。
        if let tried {
            guard let mine = await posted(text, tried, api) else { notice = "まだ通信できないようです。届いているかもしれないので、確かめられるまで送りません"; return }
            if let p = mine { return delivered(id, post: p.id) }
        }
        let now = Date()
        setTried(id, tried ?? now)
        do {
            let p = try await api.publish(PublishBody(text: text, parentId: nil, whisper: false))
            timeline?.didPublish(p)
            delivered(id, post: p.id)
        } catch let APIError.http(status, code, message) where (400..<500).contains(status) {
            setTried(id, tried) // はっきり断られた: 今回の分は出ていない
            notice = code == "rate_limited" ? "少し時間をおいてから試してください" : (message ?? "投稿できませんでした")
        } catch APIError.unauthorized {
            setTried(id, tried)
            notice = "ログインが切れました。つなぎ直してください"
        } catch {
            // 返事が届かなかっただけで、投稿はできていることがある。
            if let found = await posted(text, tried ?? now, api), let p = found { return delivered(id, post: p.id) }
            notice = "通信できませんでした。届いているかもしれません。もう一度押すと、先に確かめてから送ります"
        }
    }
    private func setTried(_ id: UUID, _ d: Date?) {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return }
        messages[i].act?.tried = d
        save()
    }

    /// 同じ文の自分の投稿が、送り始めたあとに出ているか（nil = 確かめられなかった）。
    private func posted(_ text: String, _ since: Date, _ api: APIClient) async -> Post?? {
        let key = String((text.split(whereSeparator: \.isNewline).first ?? "").prefix(30))
        guard !key.isEmpty, let hits = try? await api.searchPosts(key, limit: 50) else { return nil }
        return .some(hits.first { $0.mine && $0.parentId == nil && TalkAct.isSame($0.text, at: $0.createdAt, as: text, since: since) })
    }

    /// 届いたのを確かめてから「送りました」にする。
    private func sendToChat(_ id: UUID, _ text: String, _ again: String?, _ tried: Date?) async {
        guard let chat else { notice = "送れませんでした。アプリを開き直してみてください"; return }
        let refused = FailureBox()
        let client: String?
        if let again, let row = chat.rows.first(where: { $0.message.clientId == again }) {
            if row.message.id > 0 { return delivered(id, post: nil) }
            client = again
            if row.state == .failed { chat.retry(row) }
        } else if let tried, chat.rows.contains(where: { $0.message.id > 0 && $0.message.isAuthor && TalkAct.isSame($0.message.body, at: $0.message.createdAt, as: text, since: tried) }) {
            return delivered(id, post: nil) // 行に印が残っていなくても、もう出ている
        } else {
            client = chat.send(text, clientId: again) { _ in refused.text = "x" }
        }
        guard let client else { return }
        setClient(id, client)
        setTried(id, tried ?? Date())
        for _ in 0..<200 { // 40 秒まで
            if refused.text != nil {
                setClient(id, nil)
                setTried(id, nil)
                notice = "チャットに送れませんでした"
                return
            }
            let row = chat.rows.first { $0.message.clientId == client }
            if let row, row.message.id > 0 { return delivered(id, post: nil) }
            if row?.state == .failed { break }
            try? await Task.sleep(for: .milliseconds(200))
        }
        notice = "チャットに届いたか確かめられませんでした。電波のよい所で、もう一度押してください（2 つは出ません）"
    }
    private func setClient(_ id: UUID, _ c: String?) {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return }
        messages[i].act?.client = c
        save()
    }

    /// 送った（「写真や部活を付ける」の投稿画面からも）。
    func delivered(_ id: UUID, post: Int?, text: String? = nil) {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return }
        messages[i].act?.sent = true
        messages[i].act?.post = post
        messages[i].act?.tried = nil
        if let text { messages[i].text = text }
        save()
    }

    /// 🐾 会話の流れの中の頼みごとを、流れを知らなくても分かる 1 文にする。
    func standalone(_ ask: String, before id: UUID?) async -> String? {
        let past = messages.prefix { $0.id != id }.map { TalkRequest.Turn(mine: $0.role == .me, text: $0.given, tokens: nil) }
        guard !past.isEmpty else { return ask }
        var said = ""
        let r = TalkRequest(system: "あなたは、会話を読んで頼みごとを言い直す係です。", turns: past + [.init(mine: true, text: TalkPrompts.standalone(ask), tokens: nil)], maxTokens: 100, temperature: 0, aside: true)
        let got = await generate(r) { said = $0 }
        return got.tokens == nil || Task.isCancelled ? nil : TalkPrompts.cleanGoal(said, or: ask)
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
        phase = .idle // おまかせの通信待ちの間は、計器も休む
        if let f = failure.text {
            NSLog("[beagle-talk] %@", f)
            notice = Self.halfway
        }
        measure()
        return (tokens, complete, left)
    }

    private static let halfway = "途中で止まりました。もう一度試してください"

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
}

#if DEBUG
/// デモ（シミュレータ・UI テスト）: 決まった文を、本物に近い速さで返す。
final class DemoTalkEngine: TalkEngine, @unchecked Sendable {
    let context = 4096
    func generate(_ r: TalkRequest, _ event: @escaping @Sendable (TalkEvent) -> Void) async throws {
        let asked = r.turns.last?.text ?? ""
        let say: String
        if asked == "" { say = "" }
        else if asked.contains("さんからビーグルへ】") { say = "端末のビーグルだわん。" + (asked.hasSuffix("slow") ? String(repeating: "ゆっくり答えるわん。", count: 12) : "") }
        else if asked.contains("使える道具") { say = "百科事典｜吸音\nB-guru｜吸音パネル" }
        else if asked.contains("済んだ下調べ") { say = "百科事典｜残響" }
        else if asked.contains("事実を、資料から") { say = "・吸音パネルで反響が減った" }
        else if asked.contains("調べた結果だけ") { say = "吸音パネルを **6 枚** 貼ると、反響が減ったという声があるわん。\n\n## まだ分からないこと\n\n- 貼る場所ごとの差" }
        else if asked.contains("言い直す") || asked.contains("書き直してください。「それ」") { say = "Quiet room の作り方を調べる" }
        else if asked.contains("ある人の発言") { say = "・静かな部屋を作りたい" }
        else if asked.contains("頼みのとおりに直して") { say = "週末に吸音パネルを貼る。" }
        else if asked.hasPrefix(TalkExport.article.ask) { say = "# 収録部屋の反響を 3 万円で直す\n\n反響が気になっている。\n\n## やること\n\n- 吸音パネルを 6 枚\n- モニターの裏にも貼る\n\n## まとめ\n\nまず週末に試す。" }
        else if asked.hasPrefix(TalkExport.prompt.ask) { say = "## 背景\n- 収録部屋の反響\n\n## 頼みたいこと\n- パネルの配置案" }
        else if asked.hasPrefix(TalkExport.post.ask) { say = "収録部屋の反響が気になっていて、週末に吸音パネルを 6 枚貼ってみることにした。モニターの裏と正面の壁から。" }
        else if asked.hasPrefix(TalkExport.chat.ask) { say = "吸音パネル、どこに貼るのがいちばん効くと思う？" }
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
