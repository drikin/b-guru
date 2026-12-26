import Foundation

/// モデルを部分ごとに受け取る（約 2.5GB、114 個）。iOS では裏に回っても・アプリが止められても続く（background の URLSession）。
/// 届いたものはその場で照合して置く（GemmaModelStore）。だめだったものは何度かやり直す。
final class GemmaDownloader: NSObject, URLSessionDownloadDelegate, @unchecked Sendable { // 中身は queue の上でだけ触る
    enum Update: Sendable {
        case progress(Int)
        /// 全部届いて組み立てている（0〜1）。
        case preparing(Double)
        case ready
        case failed(String)
    }

    static let sessionID = "fm.backspace.bguru.beagle-model"
    let store: GemmaModelStore
    private let onUpdate: @Sendable (Update) -> Void
    private let queue = OperationQueue()
    private var session: URLSession!
    private var inFlight: [Int: Int64] = [:]
    private var tries: [Int: Int] = [:]
    private var cellular = false
    private var stopped = true
    private var lastReport = ContinuousClock.now
    /// 裏で起こされたとき、終わりを iOS に伝える。
    private var backgroundDone: (@Sendable () -> Void)?

    init(store: GemmaModelStore, background: Bool, onUpdate: @escaping @Sendable (Update) -> Void) {
        self.store = store
        self.onUpdate = onUpdate
        super.init()
        queue.maxConcurrentOperationCount = 1
        let c = background ? URLSessionConfiguration.background(withIdentifier: Self.sessionID) : .ephemeral
        #if os(iOS)
        c.sessionSendsLaunchEvents = true
        #endif
        c.isDiscretionary = false
        c.httpMaximumConnectionsPerHost = 4
        c.timeoutIntervalForRequest = 120
        c.httpCookieStorage = nil
        c.urlCache = nil
        c.httpAdditionalHeaders = ["User-Agent": "ModelDownloader/1.0"]
        session = URLSession(configuration: c, delegate: self, delegateQueue: queue)
    }

    /// 足りない部分を頼む（すでに頼んであるものはそのまま）。
    func start(cellular: Bool) {
        queue.addOperation { [self] in
            stopped = false
            tries = [:]
            let changed = self.cellular != cellular
            self.cellular = cellular
            do { try store.prepare() } catch { return fail("保存する場所を作れませんでした") }
            guard !store.missing.isEmpty else { return finish() }
            session.getAllTasks { [self] tasks in
                queue.addOperation { [self] in
                    var have = Set<Int>()
                    for t in tasks {
                        guard let i = Self.index(t), !changed, store.missing.contains(i), t.state == .running || t.state == .suspended else { t.cancel(); continue }
                        have.insert(i)
                    }
                    for i in store.missing where !have.contains(i) { request(i) }
                    report(force: true)
                }
            }
        }
    }

    /// 前の続き（アプリが起こされた・開き直した）。頼んである分だけ受け取る。
    func resume(cellular: Bool) { start(cellular: cellular) }

    func stop() {
        queue.addOperation { [self] in
            stopped = true
            inFlight = [:]
            session.getAllTasks { $0.forEach { $0.cancel() } }
        }
    }

    func remove(then: @escaping @Sendable () -> Void) {
        queue.addOperation { [self] in
            stopped = true
            inFlight = [:]
            session.getAllTasks { $0.forEach { $0.cancel() } }
            store.delete()
            then()
        }
    }

    func whenBackgroundEventsFinish(_ done: @escaping @Sendable () -> Void) { queue.addOperation { self.backgroundDone = done } }

    private static func index(_ t: URLSessionTask) -> Int? {
        // 「版:番号」。版が変わったら前の頼みは使わない。
        t.taskDescription.flatMap { $0.split(separator: "#").last }.flatMap { Int($0) }
    }

    private func request(_ i: Int) {
        let p = store.spec.parts[i]
        var r = URLRequest(url: store.spec.url)
        r.setValue("bytes=\(p.from)-\(p.from + p.size - 1)", forHTTPHeaderField: "Range")
        r.allowsExpensiveNetworkAccess = cellular
        r.allowsConstrainedNetworkAccess = cellular
        r.allowsCellularAccess = cellular
        let t = session.downloadTask(with: r)
        t.taskDescription = "\(store.spec.version)#\(i)"
        t.countOfBytesClientExpectsToReceive = Int64(p.size)
        t.resume()
    }

    private func report(force: Bool = false) {
        guard !stopped, force || ContinuousClock.now - lastReport > .milliseconds(200) else { return }
        lastReport = .now
        onUpdate(.progress(store.doneBytes + Int(inFlight.values.reduce(0, +))))
    }

    private func fail(_ message: String) {
        guard !stopped else { return }
        stopped = true
        inFlight = [:]
        session.getAllTasks { $0.forEach { $0.cancel() } }
        onUpdate(.failed(message))
    }

    private func finish() {
        do {
            onUpdate(.preparing(0))
            if !store.isReady { try store.finish { [onUpdate] in onUpdate(.preparing($0)) } }
            stopped = true
            onUpdate(.ready)
        } catch GemmaModelStore.Failure.badResult {
            store.delete()
            fail("受け取ったモデルが壊れていました。もう一度受け取ってください")
        } catch {
            fail((error as NSError).domain == NSCocoaErrorDomain ? "空き容量が足りないようです" : "組み立てられませんでした")
        }
    }

    private func retry(_ i: Int, _ message: String) {
        inFlight[i] = nil
        guard !stopped else { return }
        tries[i, default: 0] += 1
        if tries[i]! > 6 { return fail(message) }
        request(i)
    }

    // MARK: URLSessionDownloadDelegate（queue の上で呼ばれる）

    func urlSession(_ session: URLSession, downloadTask t: URLSessionDownloadTask, didWriteData: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let i = Self.index(t), !stopped else { return }
        // 部分ではなく全部（3GB）を返してきた: 受け取らない。
        if let code = (t.response as? HTTPURLResponse)?.statusCode, code == 200 { t.cancel(); return fail("配布元が部分ごとの受け取りに応じませんでした") }
        inFlight[i] = totalBytesWritten
        report()
    }

    func urlSession(_ session: URLSession, downloadTask t: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let i = Self.index(t), store.spec.parts.indices.contains(i), t.taskDescription == "\(store.spec.version)#\(i)" else { return }
        let code = (t.response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 206 else {
            if (400..<500).contains(code), code != 408, code != 429 { return fail("配布元からモデルを受け取れませんでした（\(code)）") }
            return retry(i, "配布元が混んでいるようです（\(code)）。時間をおいて試してください")
        }
        do {
            try store.place(i, from: location)
            inFlight[i] = nil
            report()
            if store.missing.isEmpty, !stopped { finish() }
        } catch GemmaModelStore.Failure.badPart {
            retry(i, "受け取ったデータが配布元のものと合いませんでした")
        } catch {
            fail("保存できませんでした（空き容量を確かめてください）")
        }
    }

    func urlSession(_ session: URLSession, task t: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let error = error as? URLError, error.code != .cancelled, let i = Self.index(t) else { return }
        retry(i, "通信が続きませんでした。もう一度試すと続きから受け取ります")
    }

    #if os(iOS)
    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        let done = backgroundDone
        backgroundDone = nil
        if let done { DispatchQueue.main.async(execute: done) }
    }
    #endif
}
