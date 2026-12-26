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
    /// いま頼んである部分（同じ部分を 2 度頼まない）。
    private var asked: [Int: Int] = [:] // 部分の番号 → 頼みの番号
    /// 頼んである分を iOS に聞いている間（start が続けて来ても 1 回だけ数える）。
    private var checking = false
    private var cellular = false
    private var stopped = true
    private var lastReport = ContinuousClock.now
    /// 裏で起こされたとき、終わりを iOS に伝える。
    private var backgroundDone: (@Sendable () -> Void)?
    /// 終わりの知らせが、上の登録より先に来た。
    private var eventsFinished = false

    init(store: GemmaModelStore, background: Bool, protocols: [AnyClass]? = nil, onUpdate: @escaping @Sendable (Update) -> Void) {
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
        if let protocols { c.protocolClasses = protocols } // テスト
        session = URLSession(configuration: c, delegate: self, delegateQueue: queue)
    }

    /// 足りない部分を頼む（すでに頼んであるものはそのまま）。
    func start(cellular: Bool) {
        queue.addOperation { [self] in
            stopped = false
            eventsFinished = false
            tries = [:]
            self.cellular = cellular
            guard !checking else { return }
            do { try store.prepare() } catch { return fail("保存する場所を作れませんでした") }
            guard !store.missing.isEmpty else { return finish() }
            checking = true
            session.getAllTasks { [self] tasks in
                queue.addOperation { [self] in
                    checking = false
                    guard !stopped else { return }
                    let missing = Set(store.missing)
                    asked = [:]
                    for t in tasks {
                        // 前の版・もう届いた分・同じ部分の 2 つめ・通信の許可が違うものは取りやめる。
                        guard let i = index(t), missing.contains(i), asked[i] == nil, t.state == .running || t.state == .suspended,
                              t.originalRequest?.allowsCellularAccess == self.cellular else { t.cancel(); continue }
                        asked[i] = t.taskIdentifier
                    }
                    for i in missing.sorted() { request(i) }
                    report(force: true)
                }
            }
        }
    }

    func stop() {
        queue.addOperation { [self] in
            stopped = true
            inFlight = [:]
            asked = [:]
            session.getAllTasks { $0.forEach { $0.cancel() } }
        }
    }

    func remove(then: @escaping @Sendable () -> Void) {
        queue.addOperation { [self] in
            stopped = true
            inFlight = [:]
            asked = [:]
            session.getAllTasks { $0.forEach { $0.cancel() } }
            store.delete()
            then()
        }
    }

    func whenBackgroundEventsFinish(_ done: @escaping @Sendable () -> Void) {
        queue.addOperation { [self] in
            if eventsFinished { eventsFinished = false; done() } else { backgroundDone = done }
        }
    }

    /// 頼みに付けた「版#番号」。別の版の頼みは nil。
    private func index(_ t: URLSessionTask) -> Int? {
        guard let d = t.taskDescription, d.hasPrefix(store.spec.version + "#"), let i = Int(d.dropFirst(store.spec.version.count + 1)),
              store.spec.parts.indices.contains(i) else { return nil }
        return i
    }

    private func request(_ i: Int, after wait: TimeInterval = 0) {
        guard asked[i] == nil else { return }
        let p = store.spec.parts[i]
        var r = URLRequest(url: store.spec.url)
        r.setValue("bytes=\(p.from)-\(p.from + p.size - 1)", forHTTPHeaderField: "Range")
        r.allowsExpensiveNetworkAccess = cellular
        r.allowsConstrainedNetworkAccess = cellular
        r.allowsCellularAccess = cellular
        let t = session.downloadTask(with: r)
        t.taskDescription = "\(store.spec.version)#\(i)"
        if wait > 0 { t.earliestBeginDate = Date(timeIntervalSinceNow: wait) }
        t.countOfBytesClientExpectsToReceive = Int64(p.size)
        asked[i] = t.taskIdentifier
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
        asked = [:]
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
        asked[i] = nil
        guard !stopped else { return }
        let n = tries[i, default: 0] + 1
        tries[i] = n
        if n > 7 { return fail(message) }
        request(i, after: min(60, pow(2, Double(n - 1)))) // 1, 2, 4 … 60 秒
    }

    // MARK: URLSessionDownloadDelegate（queue の上で呼ばれる）

    func urlSession(_ session: URLSession, downloadTask t: URLSessionDownloadTask, didWriteData: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let i = index(t), !stopped else { return }
        // 部分ではなく全部（3GB）を返してきた: 受け取らない。
        if let code = (t.response as? HTTPURLResponse)?.statusCode, code == 200 { t.cancel(); return fail("配布元が部分ごとの受け取りに応じませんでした") }
        inFlight[i] = totalBytesWritten
        report()
    }

    func urlSession(_ session: URLSession, downloadTask t: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let i = index(t) else { return }
        let code = (t.response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 206 else {
            if [200, 401, 404, 410, 416].contains(code) { return fail("配布元からモデルを受け取れませんでした（\(code)）") }
            return retry(i, "配布元が混んでいるようです（\(code)）。時間をおいて試してください")
        }
        do {
            try store.place(i, from: location)
            inFlight[i] = nil
            asked[i] = nil
            report()
            if store.missing.isEmpty, !stopped { finish() }
        } catch GemmaModelStore.Failure.badPart {
            retry(i, "受け取ったデータが配布元のものと合いませんでした")
        } catch {
            fail("保存できませんでした（空き容量を確かめてください）")
        }
    }

    func urlSession(_ session: URLSession, task t: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let e = error as NSError?, let i = index(t) else { return }
        if e.domain == NSURLErrorDomain, e.code == NSURLErrorCancelled {
            // 自分で取りやめたものは放っておく。iOS に取り消されたもの（いま頼んでいる当の頼み）は頼み直す。
            guard !stopped, asked[i] == t.taskIdentifier else { return }
        }
        let full = (e.domain == NSPOSIXErrorDomain && e.code == Int(ENOSPC)) || (e.domain == NSCocoaErrorDomain && e.code == NSFileWriteOutOfSpaceError)
            || (e.domain == NSURLErrorDomain && [NSURLErrorCannotCreateFile, NSURLErrorCannotWriteToFile].contains(e.code))
        if full { return fail("保存できませんでした（空き容量を確かめてください）") }
        retry(i, "通信が続きませんでした。もう一度試すと続きから受け取ります")
    }

    #if os(iOS)
    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        guard let done = backgroundDone else { eventsFinished = true; return }
        backgroundDone = nil
        done()
    }
    #endif
}
