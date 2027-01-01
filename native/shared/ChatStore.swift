import Foundation
import Network
import Observation
import SwiftUI

/// All chat state for the app. Main-actor only; network work hops off and
/// results come back here. Sending is optimistic: the bubble is on screen
/// before the request leaves, and the stored message (POST response or the
/// stream's create event, whichever lands first) replaces it in place by
/// clientId — the same rule as the web (src/lib/chat-optimistic.ts).
@MainActor
@Observable
final class ChatStore {
    enum Connection: Equatable { case connecting, live, offline }

    private(set) var rows: [ChatRow] = [] { didSet { scheduleCacheSave() } }
    /// A timeline post to quote, waiting for the chat's composer (「チャットに引用」).
    var pendingQuote: String?
    private(set) var unreadCount = 0
    /// Unread messages that @mention me (subset of unreadCount).
    private(set) var mentionCount = 0
    /// Set by a notification click: the list scrolls to this message once it is on screen
    /// and in the list (a tap that launched the app comes before the messages), then
    /// briefly highlights it (`revealed`).
    var scrollTarget: Int?
    private(set) var highlightId: Int?
    /// Bumped by `reveal`: the page / tab that holds the chat comes forward (also a request made
    /// before that view was up — a notification that launched the app). iPhone: the 💬 page,
    /// Mac: the chat tab (drikin 2026-11-09「チャットメッセージが来たらチャットを正しく開いて」).
    private(set) var revealRequest = 0
    private(set) var onlineCount = 0
    private(set) var connection: Connection = .connecting
    private(set) var capabilities: Capabilities? {
        // カスタム絵文字の登録・削除（ピッカーの「＋ 登録」と長押し）はサーバが言うときだけ。
        didSet {
            EmojiCatalog.shared.configure(api: api, posts: capabilities?.features?.posts)
            safety.configure(capabilities?.features?.posts)
        }
    }
    /// The first full list has arrived (until then "empty" means "loading").
    private(set) var hasLoaded = false
    /// @mention completion: the members to rank for `query` — the server's few for a typed name
    /// (MemberSearch, asked as the user types) and the chat's recent speakers; for a bare "@", the
    /// speakers and those already met. Never everyone (2026-12-07「全員の一覧を最初から出さない」).
    func mentionPool(_ query: String) -> [MentionMember] {
        MemberSearchLogic.merged(MemberSearch.shared.members(for: query, api: api), recentAuthorMembers)
    }

    /// The people who spoke recently (newest first), as members (for completion and 👥 whom to add).
    var recentAuthorMembers: [MentionMember] {
        var seen = Set<String>(), out: [MentionMember] = []
        for r in rows.reversed() where !r.message.isAuthor && !r.message.isNotice {
            guard let id = r.message.authorId, !id.isEmpty, let n = r.message.authorName, !n.isEmpty,
                  seen.insert(id).inserted else { continue }
            out.append(MentionMember(userId: id, name: n, avatar: r.message.avatar))
        }
        return out
    }

    /// Names of people who spoke recently (newest first) — ranked first in autocomplete.
    var recentAuthors: [String] {
        var seen = Set<String>(), out: [String] = []
        for r in rows.reversed() where !r.message.isAuthor {
            if let n = r.message.authorName, !n.isEmpty, seen.insert(n).inserted { out.append(n) }
        }
        return out
    }
    private(set) var myUserId: String?
    /// Set when the server revoked the token or membership ended.
    private(set) var signedOut = false

    /// True while the panel is on screen; drives read marking and whether a
    /// mention becomes a system notification.
    var isVisible = false {
        didSet {
            if !isVisible, oldValue { trimHidden() }
            if isVisible {
                if !oldValue { beginViewing() }
                markReadSoon()
                if !oldValue { onBecameVisible?() }
            }
        }
    }

    /// The first message the member had not read when the chat came on screen
    /// (drawn as a "ここから未読" line). The list opens there instead of jumping to
    /// the bottom. Nothing new: it stays, and the list stays where they were (drikin 2026-10-19).
    private(set) var unreadMarkerId: Int?
    /// Bumped each time the chat comes on screen with something to open at.
    private(set) var openSeq = 0
    /// Last message read here or on another device (the server's cursor).
    private var readCursor: Int?
    /// Came on screen moments ago and found nothing unread yet: the list that the
    /// reconnect brings (coming back from the background) may still have some.
    private var openPendingSince: Date?

    private func beginViewing() {
        openPendingSince = Date() // the old line stays until something new is unread
        findUnreadMarker()
    }

    private func findUnreadMarker() {
        guard let since = openPendingSince else { return }
        guard Date().timeIntervalSince(since) < 15 else { openPendingSince = nil; return }
        guard hasLoaded, let cursor = readCursor else { return }
        guard let first = rows.first(where: { r in
            r.message.id > cursor && r.message.id > 0 && !r.message.isAuthor && !r.message.isNotice
        }) else { return }
        unreadMarkerId = first.message.id
        // The same messages the server counts (chat-catchup.ts): members' own words, not ☗ cards or 🐶 answers.
        let unread = rows.count { $0.message.id > cursor && !$0.message.isAuthor && $0.message.kind == nil }
        catchup = ChatCatchup.offer(afterId: cursor, markerId: first.message.id, unread: unread, min: capabilities?.catchupMin ?? ChatCatchup.defaultMin)
        openPendingSince = nil
        openSeq += 1
    }

    /// 🐶 読んでいない間のまとめ, at the line above (ChatCatchup.swift). A new line replaces it.
    private(set) var catchup: ChatCatchup?

    func closeCatchup() { catchup = nil }

    func loadCatchup() {
        guard let c = catchup, let path = capabilities?.catchupPath, c.state != .loading else { return }
        catchup?.state = .loading
        Task {
            let result: ChatCatchup.State
            do {
                #if DEBUG
                if api.token == "demo" {
                    try? await Task.sleep(for: .seconds(1))
                    apply(.done("・りとるさんがドリキンさんに、明日の収録の時間を聞いている（まだ返事なし）\n・新しい iPad mini の話。mazzo さんは買った、coban さんは様子見\n・オフ会の場所は渋谷に決まった"), to: c)
                    return
                }
                #endif
                result = .done(try await api.chatCatchup(path: path, afterId: c.afterId))
            } catch {
                if case let APIError.http(status, _, message) = error {
                    result = .failed(ChatCatchup.failure(status: status, message: message))
                } else {
                    result = .failed(ChatCatchup.failedText)
                }
            }
            apply(result, to: c)
        }
    }

    /// Only onto the card it was asked from (closed, or another opening since: nothing).
    private func apply(_ state: ChatCatchup.State, to asked: ChatCatchup) {
        guard catchup?.afterId == asked.afterId, catchup?.markerId == asked.markerId else { return }
        catchup?.state = state
    }

    var onMention: ((ChatMessage) -> Void)?
    /// A message from someone else arrived while the panel was hidden.
    var onNewMessage: ((ChatMessage) -> Void)?
    /// A post or comment was created somewhere (the Mac notifies new timeline posts).
    @ObservationIgnored var onPostCreated: (() -> Void)?
    var onBecameVisible: (() -> Void)?
    /// The stream's `event: sync`: something was read on one of my devices (this one included) — the app
    /// removes the notifications it covers.
    @ObservationIgnored var onReadSync: ((ReadSync) -> Void)?
    /// A note from B-guru (kind "notice" — ☗ highlights, game results, 散財ダッシュ — or a ☗ game card) arrived or
    /// was rewritten while the panel was hidden. Room comings and goings included; the receiver filters. (Mac: menu bar ticker)
    @ObservationIgnored var onAnnouncement: ((ChatMessage) -> Void)?

    private let api: APIClient
    private var streamTask: Task<Void, Never>?
    /// The reconnect wait (cancelled to reconnect at once when the network comes back).
    @ObservationIgnored private var backoffWait: Task<Void, Never>?
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    /// iOS: the stream is closed a little after the app goes to the background.
    @ObservationIgnored private var backgroundClose: Task<Void, Never>?
    #if os(iOS)
    /// Asks iOS to keep the app running for a while in the background (set by the app).
    @ObservationIgnored var backgroundHold: BackgroundHold?
    #endif
    /// How many times the app came back in front (the 「接続中…」 label waits again after each).
    private(set) var returns = 0
    /// Back in front since: the first failure right after it is the old connection dying — no wait then.
    @ObservationIgnored private var resumedAt: Date?
    /// When anything last came over the open connection (or it was being opened).
    @ObservationIgnored private var lastHeard: Date?
    private var readTask: Task<Void, Never>?
    private var tempSeq = 0
    private var latestId = 0

    /// The voice room. Lives as long as the chat, so a call survives switching
    /// tabs or closing the Mac panel.
    let voice: VoiceStore
    /// The club room (8-bit room view + proximity voice), when the server has it on.
    let room: RoomStore
    /// Past backspace.fm episodes and their player (lives as long as the sign-in, so it
    /// plays on with the panel closed / the phone locked).
    let jukebox: JukeboxStore
    /// ☗ 将棋 (docs/shogi-spec.md), when the server has it on for this member.
    let shogi: ShogiStore
    /// 🎮 散財ダッシュ (docs/minigame-spec.md), when the server has it on for this member.
    let minigame: MinigameStore
    /// ✉️ 簡易 DM (DMStore.swift), when the server has it on for this member.
    let dm: DMStore
    /// ⚑ 通報・⃠ ブロック (Safety.swift), when the server has them.
    let safety: SafetyCenter
    /// 📺 YouTube 共同鑑賞 (Watch.swift), when the server has it on for this member.
    let watch: WatchStore
    /// 🍻 オフ会 (Offkai.swift, docs/offkai-spec.md), when the server has it on for this member.
    let offkai: OffkaiStore

    /// 「🔈 読み上げ」 in the chat (docs/offkai-spec.md「チャット欄の読み上げ」): read every new message aloud,
    /// 🍻 or not. This device only, kept here, **off by default**. Off stops the reader at once (🍻's part too;
    /// 🍻 reads again from the next message if it still applies).
    var readAloud: Bool = ChatStore.savedReadAloud {
        didSet {
            UserDefaults.standard.set(readAloud, forKey: Self.readAloudKey)
            if !readAloud { speaker.stop() }
        }
    }
    static let readAloudKey = "chatReadAloud"
    private static var savedReadAloud: Bool { UserDefaults.standard.object(forKey: readAloudKey) as? Bool ?? false }
    /// One reader for the chat's switch and 🍻's (ChatSpeech.swift).
    @ObservationIgnored private let speaker = ChatSpeaker()
    /// iPhone: in the background (the chat's switch reads only while the app is in front; 🍻's goes on).
    @ObservationIgnored private var inBackground = false
    private var chatReadActive: Bool { readAloud && !inBackground }
    /// チャットの上に機能を重ねる形 (ChatOverlay.swift): which features sit over the chat. Only used when
    /// the server has `chat_overlay` on for this member.
    let overlay: OverlayModel
    /// 「スマホで続ける」 (VoiceHandoff.swift; the Mac shows the button).
    let handoff: VoiceHandoff

    init(api: APIClient) {
        self.api = api
        self.dm = DMStore(api: api)
        self.safety = SafetyCenter(api: api)
        let watch = WatchStore(api: api)
        self.watch = watch
        self.voice = VoiceStore(api: api)
        let room = RoomStore(api: api, voice: voice)
        self.room = room
        let shogi = ShogiStore(api: api)
        self.shogi = shogi
        let minigame = MinigameStore(api: api)
        self.minigame = minigame
        let offkai = OffkaiStore(api: api)
        self.offkai = offkai
        let overlay = OverlayModel(room: room, shogi: shogi, minigame: minigame, watch: watch, offkai: offkai)
        self.overlay = overlay
        let handoff = VoiceHandoff(api: api)
        self.handoff = handoff
        voice.handoff = handoff
        offkai.handoff = handoff
        // The overlay: several over the chat at once, nobody leaves the room; an open from outside the switch
        // row (a push, a chat card, a link) switches it on and expands it.
        watch.willShow = { [weak overlay] floating in overlay?.watchWillShow(floating: floating) }
        watch.popoutOverride = { [weak overlay] in
            guard let overlay, overlay.enabled else { return false }
            // After the page's tap has finished: moving the web view while it is still handling its own touch
            // left the player black (seen on the iPhone).
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { _ = overlay.watchPopout() }
            return true
        }
        // One thing above the chat (テキスト｜ルーム｜☗｜🎮｜🍻): opening one leaves the club room
        // and closes the others.
        shogi.willOpen = { [weak room, weak minigame, weak offkai, weak overlay] in
            if let overlay, overlay.enabled { overlay.storeWillOpen(.shogi); return }
            minigame?.close()
            offkai?.close()
            _ = room // tabs of their own: the club room's voice goes on (オーナー 2026-12-06「話したまま」)
        }
        minigame.willOpen = { [weak room, weak shogi, weak offkai, weak overlay] in
            if let overlay, overlay.enabled { overlay.storeWillOpen(.game); return }
            shogi?.close()
            offkai?.close()
            _ = room // tabs of their own: the club room's voice goes on (オーナー 2026-12-06「話したまま」)
        }
        offkai.willOpen = { [weak room, weak shogi, weak minigame, weak overlay] in
            if let overlay, overlay.enabled { overlay.storeWillOpen(.offkai); return }
            shogi?.close()
            minigame?.close()
            _ = room // tabs of their own: the club room's voice goes on (オーナー 2026-12-06「話したまま」)
        }
        let jukebox = JukeboxStore(api: api)
        self.jukebox = jukebox
        // Two rooms never sound at once: listening to 🍻 leaves the voice room (and the club room's
        // voice), joining the voice room stops 🍻. The jukebox pauses for either.
        voice.onWillJoin = { [weak jukebox, weak offkai] in
            jukebox?.pauseForVoice()
            if let offkai, offkai.audio != .off { Task { await offkai.stopAudio(release: true) } }
        }
        offkai.willListen = { [weak jukebox, weak voice, weak room] in
            jukebox?.pauseForVoice()
            if let room, room.mode == .room { await room.toText() }
            if let voice, voice.inRoom { await voice.leave() }
        }
        jukebox.voiceBusy = { [weak voice, weak offkai] in (voice?.phase ?? .idle) != .idle || (offkai?.audio ?? .off) != .off }
        offkai.myUserId = { [weak self] in self?.myUserId ?? self?.voice.myUserId }
        safety.chat = self
        dm.groups.chatMembers = { [weak self] in self?.recentAuthorMembers ?? [] } // 👥 グループ DM: whom to add
        dm.groups.myUserId = { [weak self] in self?.myUserId ?? self?.voice.myUserId }
        speaker.nicknamer = { name in await ChatNickname.ask(name) } // 賢い読み方: long names, on this device only
        offkai.readingEnded = { [weak self] in
            guard let self, !self.chatReadActive else { return }
            self.speaker.stop()
        }
    }

    private static let voiceReloginKey = "voiceReloginAsked"

    var token: String { api.token }

    // MARK: - Lifecycle

    func start() {
        guard streamTask == nil else { return }
        loadCache()
        watchNetwork()
        // A return from the background only reconnects: these are loaded once (again only
        // when the first try failed).
        let first = capabilities == nil
        streamTask = Task { [weak self] in
            if first { await self?.loadCapabilities() }
            await EmojiCatalog.shared.load()
            await self?.runStream()
        }
    }

    func stop() {
        cacheSave?.cancel()
        jukebox.shutdown()
        backgroundClose?.cancel()
        #if os(iOS)
        backgroundHold?.end()
        #endif
        reloading?.cancel()
        streamTask?.cancel()
        streamTask = nil
        pathMonitor?.cancel()
        pathMonitor = nil
        Task { await voice.leave() }
        Task { await offkai.stopAudio(release: false) }
        speaker.stop()
    }

    #if os(iOS)
    /// iOS scene phase (StreamResume.swift). Going to the background keeps the stream really open for
    /// `StreamResume.holdSeconds` (`backgroundHold` asks iOS for the time), so a glance at another app comes
    /// back to a live chat; then it is closed before iOS stops the app and kills the connection behind our
    /// back. (While audio plays the app lives on, but an open stream would wake the cellular radio every
    /// 25 s for events nobody sees: closed all the same, except in a voice room — the room's proximity
    /// volumes come over the stream.) Back in front it reconnects at once and catches up meanwhile; the
    /// rows stay on screen.
    func scenePhaseChanged(background: Bool) {
        backgroundClose?.cancel()
        backgroundClose = nil
        inBackground = background
        if background, !offkai.readsChat { speaker.stop() } // the chat's switch reads only in front
        #if DEBUG
        // BGURU_DEMO_AWAY_MESSAGES=N (demo): N messages from others arrive while the app is in the background.
        if background, debugOffline, let n = Int(ProcessInfo.processInfo.environment["BGURU_DEMO_AWAY_MESSAGES"] ?? "") {
            let base = (rows.map(\.message.id).max() ?? 0) + 1
            Task {
                try? await Task.sleep(for: .seconds(1))
                for k in 0..<n { debugReceive("裏にいる間の新着 \(k + 1) 件目です", id: base + k, author: ["mazzo", "takuto"][k % 2]) }
            }
        }
        #endif
        if background {
            backgroundHold?.begin { [weak self] in self?.closeInBackground() }
            backgroundClose = Task { [weak self] in
                try? await Task.sleep(for: .seconds(StreamResume.holdSeconds))
                guard let self, !Task.isCancelled else { return }
                self.closeInBackground()
                self.backgroundHold?.end()
            }
        } else {
            backgroundHold?.end()
            if !signedOut { resume() }
        }
    }

    private func closeInBackground() {
        guard inBackground, voice.phase == .idle, offkai.audio == .off else { return }
        HangWatch.note("stream closed in the background")
        closeStream()
    }

    private func closeStream() {
        streamTask?.cancel()
        streamTask = nil
        lastHeard = nil
        connection = .connecting
    }

    /// Back in front: a connection that is alive goes on; otherwise a new one at once, and the messages
    /// missed meanwhile without waiting for it (`ready` checks once more).
    private func resume() {
        resumedAt = Date()
        returns += 1
        // What came meanwhile, now: not after the connection is up, and also when the connection looks
        // alive (the network may have changed under it). Only the difference is read.
        defer { if hasLoaded, !isDemoStore { Task { await reload() } } }
        if streamTask != nil {
            // Not opened yet (the launch itself brings the app "in front"): nothing to judge.
            guard let lastHeard else { return }
            if StreamResume.onReturn(lastHeard: lastHeard) == .keep {
                backoffWait?.cancel() // between two tries: now
                return
            }
        }
        HangWatch.note("stream reconnect on return")
        closeStream()
        start()
    }

    private var isDemoStore: Bool {
        #if DEBUG
        debugOffline
        #else
        false
        #endif
    }
    #endif

    /// A returning network skips the reconnect wait.
    private func watchNetwork() {
        guard pathMonitor == nil else { return }
        let m = NWPathMonitor()
        m.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in self?.backoffWait?.cancel() }
        }
        m.start(queue: .global(qos: .utility))
        pathMonitor = m
    }

    private func loadCapabilities() async {
        do {
            capabilities = try await api.capabilities()
            // Before the features: an open they make while configuring (a push tapped at launch) is then
            // already an overlay open (switched on and expanded).
            // The features are tabs of their own; チャットの上に重ねる形 is gone (オーナー 2026-12-06).
            overlay.enabled = false
            voice.configure(with: capabilities)
            room.configure(enabled: capabilities?.roomEnabled ?? false)
            shogi.configure(capabilities?.features?.shogi, enabled: capabilities?.shogiEnabled ?? false)
            minigame.configure(capabilities?.features?.minigame, enabled: capabilities?.minigameEnabled ?? false)
            watch.configure(capabilities?.features?.watch, enabled: capabilities?.watchEnabled ?? false)
            offkai.configure(capabilities?.features?.offkai, enabled: capabilities?.offkaiEnabled ?? false)
            dm.configure(capabilities)
            // Voice is on for me but this token predates the "voice" scope: send the
            // member back to sign in once (a new sign-in gets the scope). Only once per
            // install, so a server that still withholds it cannot loop us.
            if let c = capabilities, c.voiceEnabled, !c.canJoinVoice,
               !UserDefaults.standard.bool(forKey: Self.voiceReloginKey) {
                UserDefaults.standard.set(true, forKey: Self.voiceReloginKey)
                LoginNotice.message = "ボイスルームに対応しました。お手数ですが、一度ログインし直してください。"
                signedOut = true
                return
            }
        } catch APIError.unauthorized {
            signedOut = true
        } catch {
            // Offline at launch: keep going, the stream loop retries.
        }
    }

    /// Reconnect forever with capped backoff. Every (re)connect resyncs the
    /// list from GET /api/agent/chat on the `ready` event, so nothing sent while
    /// we were disconnected is missed. The backoff starts over only after a connection
    /// that held 10 s (a server that accepts and drops at once would otherwise be redialled —
    /// and resynced — every second), and a returning network skips the wait.
    private func runStream() async {
        var delay: Double = 1
        while !Task.isCancelled && !signedOut {
            connection = .connecting
            let openedAt = Date()
            lastHeard = openedAt
            do {
                for try await ev in LiveStream.connect(token: api.token, onHeard: { [weak self] in
                    Task { @MainActor in if let self, self.lastHeard != nil { self.lastHeard = Date() } }
                }) {
                    await handle(ev)
                }
            } catch APIError.unauthorized {
                signedOut = true
                break
            } catch {
                // fall through to backoff
            }
            if Task.isCancelled || signedOut { break }
            connection = .offline
            if Date().timeIntervalSince(openedAt) > 10 { delay = 1 }
            let justBack = resumedAt.map { Date().timeIntervalSince($0) < 5 } ?? false
            resumedAt = nil
            if justBack { continue }
            let wait = Task { _ = try? await Task.sleep(for: .seconds(delay * Double.random(in: 0.8...1.2))) }
            backoffWait = wait
            await withTaskCancellationHandler { await wait.value } onCancel: { wait.cancel() }
            backoffWait = nil
            delay = min(delay * 2, 30)
        }
    }

    // MARK: - Server events

    private func handle(_ ev: ServerEvent) async {
        let dec = JSONDecoder()
        dec.keyDecodingStrategy = .convertFromSnakeCase
        switch ev.event {
        case "ready":
            connection = .live
            if voice.enabled { Task { await voice.loadState() } } // resync after a reconnect
            if room.enabled { Task { await room.load() } }
            if shogi.enabled { Task { await shogi.reload() } } // moves missed while away
            if watch.enabled { Task { await watch.reload() } } // where the shared video is now
            if offkai.enabled { Task { await offkai.reload() } } // who speaks now, photos missed while away
            dm.applyReady(ev.data)
            await reload()
        case "chat":
            struct ChatEvent: Decodable { var action: String; var message: ChatMessage?; var id: Int?; var reactions: [Reaction]? }
            guard let e = try? dec.decode(ChatEvent.self, from: ev.data) else { return }
            switch e.action {
            case "create":
                if let m = e.message {
                    received(m)
                    if !m.isNotice { room.chatSaid(m.authorId, m.displayBody, photos: !(m.images ?? []).isEmpty, video: m.videoUrl != nil) }
                }
            case "edit":
                if let m = e.message, let i = rows.firstIndex(where: { $0.message.id == m.id }) {
                    if (m.isNotice || m.kind == "shogi"), !isVisible, rows[i].message.body != m.body { onAnnouncement?(m) }
                    var updated = m
                    updated.reactions = rows[i].message.reactions
                    updated.clientId = rows[i].message.clientId
                    updated.sig = nil // its reactions are not in the event: the next catch-up reads it again
                    rows[i].message = updated
                }
            case "delete":
                if let id = e.id { rows.removeAll { $0.message.id == id } }
            case "reactions":
                // Someone (or you, elsewhere) reacted: update the chips at once.
                if let id = e.id, let i = rows.firstIndex(where: { $0.message.id == id }) {
                    rows[i].message.reactions = e.reactions ?? []
                    rows[i].message.sig = nil
                }
            default:
                break
            }
        case "presence":
            struct P: Decodable { var userIds: [String] }
            if let p = try? dec.decode(P.self, from: ev.data) { onlineCount = p.userIds.count }
        case "room":
            room.apply(ev.data)
        case "minigame":
            minigame.apply(ev.data)
        case "watch":
            watch.apply(ev.data)
        case "offkai":
            offkai.apply(ev.data)
        case "shogi":
            shogi.apply(ev.data)
        case "shogi_commentary":
            shogi.applyCommentary(ev.data)
        case "dm":
            dm.apply(ev.data)
        case "gdm":
            dm.groups.apply(ev.data) // 👥 グループ DM
        case "sync":
            // 既読で知らせを消す: read on some device of mine (ReadSync.swift).
            if let sync = ReadSync(json: ev.data) {
                if sync.scope == .chat { readElsewhere(upTo: sync.upTo) }
                onReadSync?(sync)
            }
        case "voice":
            if let v = try? dec.decode(VoiceRoomInfo.self, from: ev.data) { voice.apply(v) }
        case "revoked":
            signedOut = true
        case "post":
            onPostCreated?()
        default:
            break // unknown events are ignored (forward compatible)
        }
    }

    /// Mac: the chat's List (ChatView) builds every row it holds, so the rows are kept to the newest
    /// `keptRows` — read ones only, and only while the chat is not on screen (a row going away
    /// under the member's eyes would move what they read). Measured 2026-11-21: 200 rows ≈ +116 MB,
    /// 400 and more ≈ +220 MB over the lazy stack. The app loads 100 and a reconnect loads them again.
    #if os(macOS)
    static let keptRows = 200
    #endif

    private func trimHidden() {
        #if os(macOS)
        let extra = rows.count - Self.keptRows
        guard extra > 0, !isVisible, scrollTarget == nil else { return }
        let read = readCursor ?? 0
        // Only from the top, and never past a row that is unread or still being sent.
        let drop = rows.prefix(extra).prefix { $0.message.id > 0 && $0.message.id <= read }.count
        if drop > 0 { rows.removeFirst(drop) }
        #endif
    }

    private func received(_ m: ChatMessage) {
        latestId = max(latestId, m.id)
        if m.isAuthor { myUserId = m.authorId }
        let alreadyShown = rows.contains { $0.message.id == m.id }
        if m.isBeagleAI, let q = beagleWaitingFor, m.replyToId == q { beagleWaitingFor = nil; beagleThinking = localAnswers > 0 }
        rows = Self.reconcile(rows, with: m)
        trimHidden()
        if (m.isNotice || m.kind == "shogi"), !isVisible, !alreadyShown { onAnnouncement?(m) }
        // A quiet note (room comings and goings): in the list, but never unread or notified.
        // 🐶 Beagle's on-device answers are not unread (the server does not count them either).
        guard !m.isAuthor, !alreadyShown, !m.isNotice, !m.isBeagleAI else { return }
        // チャットの読み上げ (🍻 or the chat's own switch; once either way): members' own words only (no cards).
        if m.kind == nil || m.kind == "", chatReadActive || offkai.readsChat {
            speaker.enqueue(.init(authorId: m.authorId, name: m.authorName, body: m.body, hasPhotos: !(m.images ?? []).isEmpty, hasVideo: m.videoUrl != nil))
        }
        if isVisible {
            markReadSoon()
        } else {
            unreadCount += 1
            if m.mentionsMe {
                mentionCount += 1
                onMention?(m)
            } else {
                onNewMessage?(m)
            }
        }
    }

    /// Read again. One at a time: a second caller while one is on its way (back in front, then `ready`)
    /// gets one more after it — answers must not land out of order.
    func reload() async {
        if let reloading {
            reloadAgain = true
            return await reloading.value
        }
        let t = Task {
            repeat {
                reloadAgain = false
                await fetchRows()
            } while reloadAgain && !signedOut && !Task.isCancelled
            reloading = nil // here, not after `value`: a call in between would wait for nothing
        }
        reloading = t
        await t.value
    }
    @ObservationIgnored private var reloading: Task<Void, Never>?
    @ObservationIgnored private var reloadAgain = false

    /// ⃠ Blocked / unblocked (SafetyCenter): that person's messages (and quotes of them) go at once, here and in
    /// the file for the next launch; then the whole list is read again (unblocked: they come back).
    func blockChanged(_ userId: String, _ on: Bool) {
        blockSeq += 1
        if on {
            rows = SafetyLogic.removing(rows, author: userId)
            saveCache()
        }
        dm.blockChanged(userId, on)
        #if DEBUG
        if debugOffline { return }
        #endif
        Task { await reload() }
    }
    /// Counts the changes above: an answer asked for before one is thrown away, and the next one is a whole page.
    @ObservationIgnored private var blockSeq = 0
    @ObservationIgnored private var readBlockSeq = 0

    private func fetchRows() async {
        let asked = blockSeq
        let had = rows.map(\.message.id).max() ?? 0
        do {
            // A reconnect with rows here: only what changed (ChatDelta). Otherwise the whole page.
            let r: ChatListResponse
            if asked == readBlockSeq, let delta = try await catchUp() { r = delta } else { r = try await api.chat() }
            guard asked == blockSeq else { return } // blocked meanwhile: that change reads again
            readBlockSeq = asked
            latestId = max(latestId, r.latestId)
            if let c = r.lastReadId { readCursor = max(readCursor ?? 0, c) }
            unreadCount = isVisible ? 0 : r.unreadCount
            // Read on another device: the mentions counted here are read too (the "@" stayed on the beagle).
            mentionCount = isVisible ? 0 : min(mentionCount, unreadCount)
            if let mine = r.messages.first(where: { $0.isAuthor }) { myUserId = mine.authorId }
            // Keep rows still sending / failed; reconcile cleans up any that
            // the server list already contains.
            let local = rows.filter { $0.message.id < 0 }
            let keys = Dictionary(rows.map { ($0.message.id, $0.key) }, uniquingKeysWith: { a, _ in a })
            var next = r.messages.map { m -> ChatRow in
                // Preserve the stable key of messages we sent this session.
                if let key = keys[m.id] {
                    var row = ChatRow(m)
                    row.key = key
                    return row
                }
                return ChatRow(m)
            }
            // Messages the stream brought while this was on its way stay too (not those already here before
            // it: the server no longer has them — deleted, or their author blocked).
            let newest = max(r.messages.last?.id ?? 0, had)
            next.append(contentsOf: rows.filter { $0.message.id > newest })
            next.append(contentsOf: local)
            if next != rows { rows = next } // a resync that changed nothing re-renders nothing
            hasLoaded = true
            if isVisible {
                findUnreadMarker()
                openPendingSince = nil
                markReadSoon()
            }
            if let s = try? await api.summary() { onlineCount = s.onlineCount }
        } catch APIError.unauthorized {
            signedOut = true
        } catch {
            // The stream says whether we are connected; a failed read next to a live one is not "offline".
            if connection != .live { connection = .offline }
        }
    }

    // MARK: - Cache on this device (ChatDelta.swift)

    struct ChatCacheFile: Codable { var latestId: Int; var messages: [ChatMessage] }

    /// The rows of last time, shown at once at launch (before the network answers). Not the
    /// read cursor: the unread line waits for the server.
    private func loadCache() {
        guard rows.isEmpty, !hasLoaded, let c = LocalCache.read(ChatCacheFile.self, "chat", token: api.token) else { return }
        let kept = ChatDelta.fresh(c.messages)
        guard !kept.isEmpty else { return }
        latestId = max(latestId, c.latestId)
        if let mine = kept.last(where: { $0.isAuthor }) { myUserId = mine.authorId }
        rows = kept.map { ChatRow($0) }
    }

    @ObservationIgnored private var cacheSave: Task<Void, Never>?

    private func scheduleCacheSave() {
        cacheSave?.cancel()
        cacheSave = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard let self, !Task.isCancelled else { return }
            self.saveCache()
        }
    }

    private func saveCache() {
        guard !signedOut else { return }
        let messages = rows.filter { $0.message.id > 0 && $0.state == .sent }.map(\.message).suffix(ChatDelta.compared)
        let c = ChatCacheFile(latestId: latestId, messages: Array(messages))
        let token = api.token
        Task.detached(priority: .utility) { LocalCache.write(c, "chat", token: token) }
    }

    /// The catch-up after a reconnect: nil when there is nothing to compare with or anything
    /// is off (more than a page missed, an old server, a failure) — the caller reads it all.
    private func catchUp() async throws -> ChatListResponse? {
        let have = Array(rows.map(\.message).filter { $0.id > 0 }.suffix(ChatDelta.compared))
        guard let from = have.first?.id, let after = have.last?.id else { return nil }
        do {
            let d = try await api.chatDelta(after: after, from: from)
            guard d.more == false, let window = d.window else { return nil }
            let plan = ChatDelta.plan(local: have, window: window)
            guard plan.reread.count <= 200 else { return nil }
            let again = try await api.chat(ids: plan.reread)
            var r = d
            r.messages = ChatDelta.merge(local: have, plan: plan, reread: again, new: d.messages)
            if !plan.reread.isEmpty || !d.messages.isEmpty || !plan.removed.isEmpty {
                HangWatch.note("chat catch-up: +\(d.messages.count) new, \(plan.reread.count) re-read, \(plan.removed.count) gone")
            }
            return r
        } catch APIError.unauthorized(let code) {
            throw APIError.unauthorized(code: code)
        } catch {
            return nil
        }
    }

    /// Same rule as reconcileChat in src/lib/chat-optimistic.ts: a pending row
    /// is replaced only by the same author's stored message with its clientId.
    static func reconcile(_ rows: [ChatRow], with m: ChatMessage) -> [ChatRow] {
        let isTwin: (ChatRow) -> Bool = { r in
            r.message.id < 0 && m.clientId != nil && r.message.clientId == m.clientId && m.isAuthor
        }
        if rows.contains(where: { $0.message.id == m.id }) {
            var next = rows.filter { !isTwin($0) }
            if let j = next.firstIndex(where: { $0.message.id == m.id }) {
                let reactions = next[j].message.reactions
                next[j].message = m
                next[j].message.reactions = m.reactions ?? reactions
                // The stream's new message comes with no reactions: keep chips already here (and
                // let the next catch-up check it).
                if m.reactions?.isEmpty == true, reactions?.isEmpty == false {
                    next[j].message.reactions = reactions
                    next[j].message.sig = nil
                }
                next[j].state = .sent
            }
            return next
        }
        if let i = rows.firstIndex(where: isTwin) {
            var next = rows
            next[i].message = m
            next[i].state = .sent
            return next
        }
        return rows + [ChatRow(m)]
    }

    // MARK: - Actions

    /// Photos of messages still being sent, by clientId (previews for the bubble).
    private(set) var outgoingPhotos: [String: OutgoingPhotos] = [:]

    /// Why a message with photos / a video was refused (the server's words, by clientId), beside 再送.
    private(set) var sendProblems: [String: String] = [:]

    /// Optimistic send. Returns immediately; the bubble is already visible (with the
    /// photos' previews). Photos are made small (long side 1280 px) and uploaded first.
    /// Returns the message's clientId. `clientId`: sending again what may have arrived (the server keeps one per id).
    @discardableResult
    func send(_ raw: String, photos: OutgoingPhotos? = nil, replyTo: ChatReplyRef? = nil, clientId again: String? = nil, restore: @escaping (String) -> Void) -> String? {
        let body = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty || photos != nil else { return nil }
        let clientId = again ?? UUID().uuidString
        tempSeq += 1
        var pending = ChatMessage(
            id: -tempSeq, authorId: myUserId, authorName: nil, avatar: nil, body: body,
            createdAt: ISO8601DateFormatter().string(from: Date()), edited: false, editedAt: nil,
            isAuthor: true, mentionsMe: false, clientId: clientId, reactions: []
        )
        pending.replyTo = replyTo
        pending.videoUrl = photos?.video?.file.absoluteString // plays from this device until it is stored
        if let photos { outgoingPhotos[clientId] = photos }
        rows.append(ChatRow(pending, state: .pending))
        unreadCount = 0
        mentionCount = 0
        post(body: body, clientId: clientId, replyTo: replyTo?.id, restore: restore)
        return clientId
    }

    func retry(_ row: ChatRow) {
        guard let cid = row.message.clientId else { return }
        sendProblems[cid] = nil
        setState(.pending, clientId: cid)
        post(body: row.message.body, clientId: cid, replyTo: row.message.replyTo?.id, restore: { _ in })
    }

    func discard(_ row: ChatRow) {
        rows.removeAll { $0.message.id < 0 && $0.message.clientId == row.message.clientId }
        if let cid = row.message.clientId { outgoingPhotos[cid] = nil; sendProblems[cid] = nil }
    }

    private func post(body: String, clientId: String, replyTo: Int? = nil, restore: @escaping (String) -> Void) {
        #if DEBUG
        if debugOffline {
            var m = rows.last(where: { $0.message.clientId == clientId })!.message
            m.id = (rows.map(\.message.id).max() ?? 0) + 1
            rows = Self.reconcile(rows, with: m)
            askBeagleIfCalled(m)
            return
        }
        #endif
        Task {
            let photos = outgoingPhotos[clientId]
            do {
                var urls: [String] = []
                if let photos {
                    if let done = photos.urls {
                        urls = done
                    } else if !photos.originals.isEmpty {
                        let side = capabilities?.chatImageMaxSide ?? 1280
                        let originals = photos.originals
                        let jpegs = await Task.detached(priority: .userInitiated) {
                            originals.compactMap { PostDraft.uploadJPEG($0, maxSide: side, quality: 0.8) }
                        }.value
                        urls = try await api.upload(images: jpegs, path: "/api/agent/chat/upload")
                        photos.urls = urls
                    }
                    if let video = photos.video, photos.videoURL == nil {
                        photos.videoURL = try await api.uploadMedia(file: video.file, kind: .video, path: "/api/agent/chat/upload")
                    }
                }
                let m: ChatMessage
                do {
                    m = try await api.post(body: body, clientId: clientId, images: urls, video: photos?.videoURL, replyTo: replyTo)
                } catch let e as APIError where e.isPermanent {
                    photos?.videoURL = nil // gone from the server after a day: 再送 uploads it again
                    throw e
                }
                myUserId = m.authorId ?? myUserId
                latestId = max(latestId, m.id)
                rows = Self.reconcile(rows, with: m)
                outgoingPhotos[clientId] = nil
                askBeagleIfCalled(m)
            } catch let e as APIError where e.isPermanent && photos == nil {
                rows.removeAll { $0.message.id < 0 && $0.message.clientId == clientId }
                restore(body)
                if case .unauthorized = e { signedOut = true }
            } catch {
                // With photos the bubble stays (再送 / 取り消す) so the photos are not lost.
                if let e = error as? APIError, case .unauthorized = e { signedOut = true }
                if let e = error as? APIError, case let .http(_, _, message) = e { sendProblems[clientId] = message }
                setState(.failed, clientId: clientId)
            }
        }
    }

    /// The timeline's posts as loaded on this device (set by the app: the timeline is another store),
    /// Beagle's knowledge with the chat.
    @ObservationIgnored var beagleTimeline: (@MainActor () -> [BeagleOnDevice.Note])?

    /// 🐶 Beagle is writing an answer on this device (shown under the chat).
    private(set) var beagleThinking = false

    /// The chat's 🐶 button and answers: the server takes them and this device has Apple Intelligence.
    var canAskBeagle: Bool { onDeviceBeagle || serverBeagle }
    /// This device writes Beagle's answer itself (Apple Intelligence, and the server takes them).
    private var onDeviceBeagle: Bool { (capabilities?.beagleOnDevice ?? false) && BeagleOnDevice.isAvailable }
    /// The server's Beagle (さくらの AI Engine) answers when asked (POST beagle/ask).
    private var serverBeagle: Bool { capabilities?.beagleServer ?? false }
    /// The question waiting for the server's answer (the 考え中 line stays until it comes).
    @ObservationIgnored private var beagleWaitingFor: Int?

    /// iPhone / iPad with 🐶 ビーグルと話す's model on it: the Gemma on the Neural Engine answers the chat's @ビーグル too
    /// (オーナー 2026-12-26). (question, asker, what was said just before) → the answer, or nil: not now, too slow,
    /// something only the server does. Set by the app.
    @ObservationIgnored var localBeagle: (@MainActor (_ question: String, _ asker: String, _ recent: [(name: String, text: String, beagle: Bool)], _ posts: [BeagleOnDevice.Note]) async -> String?)?

    /// My message just went out and calls @ビーグル: write the answer here and post it for everyone.
    private func askBeagleIfCalled(_ m: ChatMessage) {
        guard m.id > 0, canAskBeagle, BeagleOnDevice.asksBeagle(m.body) else { return }
        guard let localBeagle, capabilities?.beagleOnDevice == true else { return askOtherBeagles(m) }
        let q = m.body.replacingOccurrences(of: "@" + BeagleOnDevice.name, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        let before = rows.filter { $0.message.id > 0 && $0.message.id < m.id && !$0.message.isNotice && !$0.message.isShogiCard && !$0.message.body.isEmpty }
            .suffix(30).map { (name: $0.message.authorName ?? "?", text: $0.message.body, beagle: $0.message.isBeagleAI) }
        let asker = rows.last(where: { $0.message.id == m.id })?.message.authorName ?? "会員"
        // 「タイムラインの話題をまとめて」: the latest ones; otherwise those that share words with the question.
        let all = beagleTimeline?() ?? []
        let posts = BeagleOnDevice.task(for: q, chat: []) == .summarizeTimeline ? Array(all.prefix(15)) : BeagleOnDevice.pick(question: m.body, chat: [], posts: all).posts
        beagleThinking = true
        localAnswers += 1
        Task {
            var done = false
            if let answer = await localBeagle(q, asker, before, posts), !isAnswered(m.id) { done = await postLocalAnswer(answer, to: m, asker: asker) }
            localAnswers -= 1
            if localAnswers == 0, beagleWaitingFor == nil { beagleThinking = false }
            // Not already answered (the server's came first, or ours arrived and only its reply was lost): waiting for
            // another would leave 「考え中」 up. The server answers once per question, so nothing doubles.
            if !done, !isAnswered(m.id) { askOtherBeagles(m) }
        }
    }

    /// Answers this device is writing now (two questions in a row).
    @ObservationIgnored private var localAnswers = 0

    private func isAnswered(_ id: Int) -> Bool { rows.contains { $0.message.isBeagleAI && $0.message.replyToId == id } }

    private func postLocalAnswer(_ answer: String, to m: ChatMessage, asker: String) async -> Bool {
        #if DEBUG
        if debugOffline {
            received(ChatMessage(id: m.id + 1, authorId: "beagle", authorName: "ビーグル（\(asker)さんの端末）", avatar: nil, body: answer,
                                 createdAt: ISO8601DateFormatter().string(from: Date()), edited: false, editedAt: nil,
                                 isAuthor: false, mentionsMe: false, clientId: nil, reactions: nil, kind: "beagle_ai"))
            return true
        }
        #endif
        guard let posted = try? await api.postBeagleAnswer(questionId: m.id, body: answer, app: Self.appVersion + " gemma") else { return false }
        received(posted)
        return true
    }

    /// The server's Beagle, or Apple's on-device model.
    private func askOtherBeagles(_ m: ChatMessage) {
        // Small talk on this device (instant, private); everything else to the server's Beagle — much
        // smarter (drikin 2026-10-24「流石にバカすぎるのでさくらの AI engine も使う」, 併用).
        if serverBeagle, !(onDeviceBeagle && BeagleOnDevice.isSmallTalk(m.body)) {
            beagleThinking = true
            beagleWaitingFor = m.id
            Task {
                #if DEBUG
                if debugOffline { beagleThinking = false; return }
                #endif
                do {
                    try await api.askBeagle(questionId: m.id)
                } catch {
                    if beagleWaitingFor == m.id { beagleWaitingFor = nil }
                    beagleThinking = localAnswers > 0
                    return
                }
                // The answer comes on the stream; stop waiting after a while either way.
                try? await Task.sleep(for: .seconds(45))
                if beagleWaitingFor == m.id { beagleWaitingFor = nil; beagleThinking = localAnswers > 0 }
            }
            return
        }
        guard onDeviceBeagle else { return }
        // Not Beagle's own earlier answers (it read them back and repeated them in every answer —
        // 「18Pro を使っているみたい」), not notices, not other @ビーグル questions.
        let chat = rows.filter { !$0.message.isNotice && !$0.message.isShogiCard && !$0.message.isBeagleAI && $0.message.id != m.id
            && !$0.message.body.isEmpty && !BeagleOnDevice.asksBeagle($0.message.body) }
            .map { BeagleOnDevice.Note(name: $0.message.authorName ?? "?", text: $0.message.body) }
        let posts = beagleTimeline?() ?? []
        let asker = rows.last(where: { $0.message.id == m.id })?.message.authorName ?? "会員"
        beagleThinking = true
        Task {
            defer { beagleThinking = false }
            guard let answer = await BeagleOnDevice.answer(question: m.body, asker: asker, chat: chat, posts: posts) else { return }
            #if DEBUG
            if debugOffline {
                received(ChatMessage(id: m.id + 1, authorId: "beagle", authorName: "ビーグル（\(asker)さんの端末）", avatar: nil, body: answer,
                                     createdAt: ISO8601DateFormatter().string(from: Date()), edited: false, editedAt: nil,
                                     isAuthor: false, mentionsMe: false, clientId: nil, reactions: nil, kind: "beagle_ai"))
                return
            }
            #endif
            if let posted = try? await api.postBeagleAnswer(questionId: m.id, body: answer, app: Self.appVersion) {
                received(posted)
            }
        }
    }

    private static var appVersion: String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        #if os(macOS)
        return "Mac \(v)"
        #else
        return "iOS \(v)"
        #endif
    }

    private func setState(_ s: SendState, clientId: String) {
        if let i = rows.firstIndex(where: { $0.message.id < 0 && $0.message.clientId == clientId }) {
            rows[i].state = s
        }
    }

    func edit(_ id: Int, body: String) async -> Bool {
        let text = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let i = rows.firstIndex(where: { $0.message.id == id }) else { return false }
        let old = rows[i].message
        rows[i].message.body = text // optimistic
        rows[i].message.edited = true
        rows[i].message.sig = nil
        do {
            let m = try await api.edit(id: id, body: text)
            if let j = rows.firstIndex(where: { $0.message.id == id }) {
                rows[j].message.body = m.body
                rows[j].message.edited = m.edited
                rows[j].message.editedAt = m.editedAt
            }
            return true
        } catch {
            if let j = rows.firstIndex(where: { $0.message.id == id }) { rows[j].message = old }
            return false
        }
    }

    /// Optimistic reaction toggle; the server's summary replaces the guess.
    func toggleReaction(_ id: Int, emoji: String) {
        guard id > 0, let i = rows.firstIndex(where: { $0.message.id == id }) else { return }
        let old = rows[i].message.reactions ?? []
        rows[i].message.reactions = Self.toggled(old, emoji: emoji)
        rows[i].message.sig = nil
        Task {
            do {
                let r = try await api.toggleReaction(id: id, emoji: emoji)
                if let j = rows.firstIndex(where: { $0.message.id == id }) { rows[j].message.reactions = r.reactions }
            } catch {
                if let j = rows.firstIndex(where: { $0.message.id == id }) { rows[j].message.reactions = old }
            }
        }
    }

    #if DEBUG
    /// Demo mode: sends "succeed" locally, no network.
    var debugOffline = false

    /// Sample data for offline UI checks (no network, no token).
    func debugLoadDemo() {
        func msg(_ id: Int, _ who: String, _ body: String, mine: Bool = false) -> ChatRow {
            ChatRow(ChatMessage(id: id, authorId: mine ? "me" : who, authorName: mine ? "ドリキン" : who, avatar: nil,
                                body: body, createdAt: "2026-10-16T08:0\(id % 10):00Z", edited: false, editedAt: nil,
                                isAuthor: mine, mentionsMe: false, clientId: nil, reactions: nil))
        }
        rows = [msg(1, "NORIO TAKAHASHI", "おはようございます"), msg(2, "mazzo", "iPhone 版いい感じ"),
                msg(3, "ドリキン", "ありがとうございます！", mine: true), msg(4, "takuto", "通知も来ました")]
        // BGURU_DEMO_PHOTOS=http://127.0.0.1:8099 adds photo messages (served from this Mac).
        if let base = ProcessInfo.processInfo.environment["BGURU_DEMO_PHOTOS"] {
            var one = msg(5, "mazzo", "📷 写真")
            one.message.images = ["\(base)/photo1.jpg"]
            var three = msg(6, "ドリキン", "スクショです", mine: true)
            three.message.images = ["\(base)/photo2.jpg", "\(base)/photo3.jpg", "\(base)/photo4.jpg"]
            rows += [one, three]
        }
        // BGURU_DEMO_CHAT_VIDEO=1: a video-only message, one with text, and mine.
        if ProcessInfo.processInfo.environment["BGURU_DEMO_CHAT_VIDEO"] != nil {
            var only = msg(21, "mazzo", "🎬 動画"), text = msg(22, "takuto", "散歩の動画です"), own = msg(23, "ドリキン", "🎬 動画", mine: true)
            for i in [0, 1, 2] { let v = TimelineDemoMedia.video; if i == 0 { only.message.videoUrl = v } else if i == 1 { text.message.videoUrl = v } else { own.message.videoUrl = v } }
            rows += [only, text, own]
        }
        // BGURU_DEMO_UNREAD=1: a long backlog, read up to #4 (opens at the "ここから未読" line),
        // and one more message arriving 8 s later (the "↓ 新着" button when scrolled up).
        if ProcessInfo.processInfo.environment["BGURU_DEMO_UNREAD"] != nil {
            let who = ["mazzo", "takuto", "coban", "りとる"]
            // BGURU_DEMO_UNREAD_COUNT=N: N unread instead of 40 (2: they fit on the last screen).
            let n = Int(ProcessInfo.processInfo.environment["BGURU_DEMO_UNREAD_COUNT"] ?? "") ?? 40
            rows += (10..<(10 + n)).map { i in msg(i, who[i % who.count], "未読のメッセージ \(i - 9) 件目。ここまでの話の続きです。") }
            readCursor = 4
            Task {
                try? await Task.sleep(for: .seconds(8))
                received(ChatMessage(id: 60, authorId: "coban", authorName: "coban", avatar: nil, body: "あとから届いた新着です",
                                     createdAt: "2026-10-16T09:00:00Z", edited: false, editedAt: nil,
                                     isAuthor: false, mentionsMe: false, clientId: nil, reactions: nil))
            }
        }
        // BGURU_DEMO_CHAT_STRESS=1: a long backlog of mixed lengths, then for two minutes a message
        // every 2 s (some long), a reaction on the last one every 5 s — the iPhone's chat went blank now
        // and then and came back on scrolling (drikin 2026-10-24); this is what reproduces it.
        if ProcessInfo.processInfo.environment["BGURU_DEMO_CHAT_STRESS"] != nil {
            let who = ["mazzo", "takuto", "coban", "りとる", "NORIO TAKAHASHI"]
            let bodies = ["了解です", "それな", "今日の配信おもしろかった！ あのカメラの話、もう少し詳しく聞きたいです。",
                          "長めの話: レンズを替えてから撮るものが変わってきて、週末はずっと外にいます。重さは気になるけど、それ以上に楽しい。",
                          "👍", "そういえば昨日のあれ、どうなりました？"]
            // With BGURU_DEMO_PHOTOS (a slow local server): every fifth message has a photo that arrives late.
            let photoBase = ProcessInfo.processInfo.environment["BGURU_DEMO_PHOTOS"]
            func photo(_ i: Int) -> [String]? { photoBase.flatMap { i % 5 == 0 ? ["\($0)/photo\(i % 4 + 1).jpg?\(i)"] : nil } }
            rows += (100..<220).map { i in
                var r = msg(i, who[i % who.count], bodies[i % bodies.count] + (i % 7 == 0 ? "\n2 行目\n3 行目" : ""))
                r.message.images = photo(i)
                return r
            }
            Task {
                for k in 0..<60 {
                    try? await Task.sleep(for: .seconds(2))
                    debugReceive(bodies[(k * 5) % bodies.count] + " (\(k))", id: 1000 + k, author: who[k % who.count], images: photo(k))
                    if k % 3 == 2 { debugAddReactionToLast() }
                }
            }
        }
        // ☗ 将棋 (on unless -demoShogiOff / BGURU_DEMO_SHOGI=0; =false sends enabled:false):
        // the games' cards in the chat, and sample games (no network).
        let env = ProcessInfo.processInfo.environment
        let shogiSetting = ProcessInfo.processInfo.arguments.contains("-demoShogiOff") ? "0"
            : (ProcessInfo.processInfo.arguments.contains("-demoShogiFalse") ? "false" : (env["BGURU_DEMO_SHOGI"] ?? "1"))
        if shogiSetting == "1" {
            var card = msg(7, "ビーグル", "☗takuto vs ☖coban（🐢ゆっくり）☗takuto の勝ち（投了）・3 手")
            card.message.kind = "shogi"
            card.message.shogiGameId = 102
            var mine = msg(8, "ビーグル", "☗ドリキン vs ☖mazzo 対局中（⚡速い）→ ☗ 将棋で観戦")
            mine.message.kind = "shogi"
            mine.message.shogiGameId = 101
            rows += [card, mine, msg(9, "mazzo", "よろしくお願いします！")]
            shogi.debugLoadDemo()
        }
        let members = ["ビーグル", "mazzo", "NORIO TAKAHASHI", "takuto", "coban", "ポンコツ散財王ドリキン", "りとる"]
            .map { MentionMember(userId: $0, name: $0, avatar: nil) }
        MemberSearch.shared.demo = members
        MemberDirectory.shared.set(members)
        latestId = rows.map(\.message.id).max() ?? 0
        hasLoaded = true
        connection = .live
        onlineCount = 12
        let shogiOn = shogiSetting == "1"
        let shogiCaps = shogiSetting == "0" ? ""
            : #","shogi":{"enabled":\#(shogiOn),"path":"/api/agent/shogi","board_url":"/shogi-board/index.html","bridge_version":1,"play":\#(shogiOn)}"#
        // 🎮 (on unless -demoMinigameOff / BGURU_DEMO_MINIGAME=0): answered here, nothing is sent.
        let minigameOn = !ProcessInfo.processInfo.arguments.contains("-demoMinigameOff") && env["BGURU_DEMO_MINIGAME"] != "0"
        if minigameOn { minigame.debugLoadDemo() }
        // ✉️ 簡易 DM (on unless -demoDMOff): sample conversations, nothing is sent.
        if !ProcessInfo.processInfo.arguments.contains("-demoDMOff") { dm.debugLoadDemo() }
        // 🍻 オフ会 (on unless -demoOffkaiOff / BGURU_DEMO_OFFKAI=0; =idle: none going on, only the archive).
        let offkaiSetting = ProcessInfo.processInfo.arguments.contains("-demoOffkaiOff") ? "0"
            : (ProcessInfo.processInfo.arguments.contains("-demoOffkaiIdle") ? "idle" : (env["BGURU_DEMO_OFFKAI"] ?? "1"))
        if offkaiSetting != "0" { offkai.debugLoadDemo(running: offkaiSetting != "idle") }
        let offkaiCaps = offkaiSetting != "0" ? #","offkai":{"enabled":true,"path":"/api/agent/offkai","control":true}"# : ""
        let minigameCaps = minigameOn ? #","minigame":{"enabled":true,"path":"/api/agent/minigame","game_url":"/minigame/index.html","bridge_version":1,"engine_version":1,"play":true}"# : ""
        // 段階 3 (the operations): on unless -demoOldServer / BGURU_DEMO_OLD_SERVER=1 (a server from
        // before them says nothing); -demoTextOnly: an external agent's write key (text-only edits).
        let oldServer = ProcessInfo.processInfo.arguments.contains("-demoOldServer") || env["BGURU_DEMO_OLD_SERVER"] == "1"
        let textOnly = ProcessInfo.processInfo.arguments.contains("-demoTextOnly") || env["BGURU_DEMO_TEXT_ONLY"] == "1"
        // -demoNoEdit: a key from before the operations' mark (post, but edit false): 「編集するには一度ログインし直してください」.
        let noEdit = ProcessInfo.processInfo.arguments.contains("-demoNoEdit") || env["BGURU_DEMO_NO_EDIT"] == "1"
        let postOps = oldServer ? "" : #","edit":\#(!textOnly && !noEdit),"delete":\#(!noEdit),"edit_text_only":\#(textOnly && !noEdit),"whisper":true,"video":true,"audio":true,"max_media_mb":100,"poll":true,"poll_vote":true,"poll_edit":true,"pin":true,"pinned_list":true,"bookmarks":true,"bookmarks_set":true,"favorites":true,"custom_emoji_list":"/api/agent/emojis","custom_emoji_register":"/api/agent/emojis","custom_emoji_delete":"/api/agent/emojis/{id}","club_select":true,"club_change":true,"club_visibility":"/api/agent/clubs/visibility","muted_words":"/api/agent/muted-words","thread_mute":"/api/agent/posts/{id}/mute","blocks":"/api/agent/users/:id/block","reports":"/api/agent/reports","report_reasons":[{"key":"harassment","label":"嫌がらせ・誹謗中傷"},{"key":"spam","label":"迷惑な宣伝・詐欺"},{"key":"inappropriate","label":"不適切な写真や内容"},{"key":"other","label":"その他"}],"mentions":"/api/agent/members","display":true,"include":["reactions","read","display"]"#
        // チャットの上に重ねる形 (on with BGURU_DEMO_OVERLAY=1 / -demoOverlay): 📺 too (BGURU_WATCH_FAKE_VIDEO=ID plays
        // one on this device only); BGURU_DEMO_OVERLAY_SHOW / _EXPAND set the windows (OverlayModel.debugApplyDemoEnv).
        let overlayOn = env["BGURU_DEMO_OVERLAY"] == "1" || ProcessInfo.processInfo.arguments.contains("-demoOverlay")
        let overlayCaps = overlayOn ? #","chat_overlay":{"enabled":true},"watch":{"enabled":true,"path":"/api/agent/watch","player_url":"/watch/index.html","bridge_version":1,"control":false}"# : ""
        // BGURU_DEMO_ALL_TABS=1: 📝 and 📜 too, as a paid member has them (their web pages stay empty without a login).
        let netaCaps = env["BGURU_DEMO_ALL_TABS"] == "1" ? #","neta":{"enabled":false,"tab":"/neta/app/enter","script_tab":"/neta/app/enter?to=script"}"# : ""
        if !netaCaps.isEmpty { onlineCount = 123 } // the title bar at its fullest (TabSwitchFitUITests)
        let caps = #"{"api_version":1,"scopes":["read","read_state","chat","post"],"features":{"chat":{"send":true,"edit_own":true,"reactions":true,"images":true,"max_images":4,"video":true,"max_media_mb":100,"beagle_ondevice":true,"catchup":"/api/agent/chat/catchup"},"posts":{"read":true,"publish":true,"upload":true,"reactions":true,"max_images":5\#(postOps)},"jukebox":{"enabled":\#(ProcessInfo.processInfo.arguments.contains("-demoJukebox") || ProcessInfo.processInfo.environment["BGURU_DEMO_JUKEBOX"] != nil),"path":"/api/agent/jukebox"}\#(shogiCaps)\#(minigameCaps)\#(offkaiCaps)\#(overlayCaps)\#(netaCaps),"mac_assistant":true}}"#
        let dec = JSONDecoder()
        dec.keyDecodingStrategy = .convertFromSnakeCase
        capabilities = try? dec.decode(Capabilities.self, from: Data(caps.utf8))
        if overlayOn {
            overlay.enabled = true
            watch.debugLoadDemo()
            // After the app's own demo opens (BGURU_DEMO_ROOM etc.) have run.
            DispatchQueue.main.async { [overlay] in overlay.debugApplyDemoEnv() }
        }
    }

    /// A message from someone else, as if it came on the stream.
    func debugReceive(_ body: String, id: Int, author: String = "coban", mention: Bool = false,
                      kind: String? = nil, images: [String]? = nil) {
        received(ChatMessage(id: id, authorId: author, authorName: author, avatar: nil, body: body,
                             createdAt: ISO8601DateFormatter().string(from: Date()), edited: false, editedAt: nil,
                             isAuthor: false, mentionsMe: mention, clientId: nil, reactions: nil, images: images, kind: kind))
    }

    /// -demoChatStress: a day's worth of chat (rows of every shape: long text that wraps, many
    /// reaction kinds that fold onto more lines, ↩️ replies, notices, emoji-only, links, photos when
    /// BGURU_DEMO_PHOTOS is set) for the Mac's scroll stress check (ChatStress.swift).
    func debugLoadStress(count: Int) {
        let who = ["mazzo", "takuto", "coban", "りとる", "NORIO TAKAHASHI", "Ryu Ishii", "ドリキン"]
        let emoji = ["❤️", "👍", "😂", "🎉", "🙏", "👀", "🔥", "😇", "💸", "🍣", "🚀", "🐶"]
        let base = ProcessInfo.processInfo.environment["BGURU_DEMO_PHOTOS"]
        rows = (1...count).map { i in debugStressMessage(i, who: who, emoji: emoji, photos: base) }
        latestId = count
        hasLoaded = true
    }

    func debugStressMessage(_ i: Int, who: [String], emoji: [String], photos: String?) -> ChatRow {
        let author = who[(i * 7) % who.count]
        let mine = author == "ドリキン"
        let long = String(repeating: "長めの発言で折り返しを確かめます。リンク https://backspace.fm/ep\(i) も入れて。", count: 1 + i % 5)
        let bodies = [ "おはようございます", long, "😂", "@mazzo さん それは散財案件ですね", "了解です！",
                       "新しい MacBook の話、配信で聞きたいです \(i)", long + "\n\n改行も入れて、もう一段落。" ]
        var m = ChatMessage(id: i, authorId: mine ? "me" : author, authorName: author, avatar: nil,
                            body: bodies[i % bodies.count], createdAt: "2026-11-21T0\(i % 10):\(10 + i % 50):00Z",
                            edited: i % 13 == 0, editedAt: nil, isAuthor: mine, mentionsMe: i % 17 == 0,
                            clientId: nil, reactions: nil)
        if i % 3 == 0 {
            let n = 1 + (i % emoji.count)
            m.reactions = (0..<n).map { k in Reaction(emoji: emoji[(i + k) % emoji.count], count: 1 + (i + k) % 9, mine: k == 0, reactors: []) }
        }
        if i % 5 == 0, i > 1 {
            m.replyTo = ChatReplyRef(id: i - 1, authorName: who[((i - 1) * 7) % who.count], excerpt: "ひとつ前の発言の最初のところ \(i - 1)")
            m.replyToId = i - 1
        }
        if i % 29 == 0 { m.kind = "notice"; m.body = "\(author) さんが部室に入りました" }
        if let photos, i % 11 == 0 { m.images = i % 22 == 0 ? ["\(photos)/photo1.jpg"] : ["\(photos)/photo2.jpg", "\(photos)/photo3.jpg"] }
        return ChatRow(m)
    }

    /// One step of the stress check: a new message (sometimes), a reaction or an edit on a random row.
    func debugStressTick(_ step: Int) {
        let who = ["mazzo", "takuto", "coban", "りとる"]
        let emoji = ["❤️", "👍", "😂", "🎉", "🙏", "👀", "🔥"]
        if step % 3 == 0 {
            let id = (rows.last?.message.id ?? 0) + 1
            var m = debugStressMessage(id, who: who, emoji: emoji, photos: nil).message
            m.reactions = nil
            received(m)
        }
        guard !rows.isEmpty else { return }
        let i = (step * 7919) % rows.count
        if step % 2 == 0 {
            let e = emoji[step % emoji.count]
            rows[i].message.reactions = ChatStore.toggled(rows[i].message.reactions ?? [], emoji: e)
        } else if step % 5 == 1, !rows[i].message.isNotice {
            rows[i].message.body += " （追記 \(step)）"
            rows[i].message.edited = true
        }
    }

    func debugAddReactionToLast() {
        guard let i = rows.indices.last else { return }
        rows[i].message.reactions = [Reaction(emoji: "❤️", count: 2, mine: true, reactors: []),
                                     Reaction(emoji: "😂", count: 1, mine: false, reactors: [])]
    }
    #endif

    static func toggled(_ list: [Reaction], emoji: String) -> [Reaction] {
        ReactionLogic.toggled(list, emoji: emoji)
    }

    var lastOwnMessage: ChatMessage? {
        rows.last(where: { $0.message.isAuthor && $0.message.id > 0 })?.message
    }

    // MARK: - Read state

    /// Jump to a message (from a notification click): the chat comes forward, the list goes there
    /// once it holds it (ChatScrolling) and highlights it.
    func reveal(_ id: Int) {
        scrollTarget = id
        revealRequest += 1
        // Not in the list after all (older than it holds, or deleted): give up, so the list goes back
        // to following new messages (it does not while a target waits).
        Task {
            try? await Task.sleep(for: .seconds(10))
            if scrollTarget == id { scrollTarget = nil }
        }
    }

    /// The list has scrolled to the message `reveal` asked for: highlight it briefly.
    func revealed(_ id: Int) {
        if scrollTarget == id { scrollTarget = nil }
        highlightId = id
        Task {
            try? await Task.sleep(for: .seconds(1.6))
            if highlightId == id { highlightId = nil }
        }
    }

    /// The chat was read on another device of mine (`event: sync`): the unread count and the "@" follow.
    private func readElsewhere(upTo: Int?) {
        if let c = upTo { readCursor = max(readCursor ?? 0, c) }
        if upTo == nil || (upTo ?? 0) >= latestId {
            unreadCount = 0
            mentionCount = 0
        } else {
            Task { await reload() } // read part of it: the server knows how many are left
        }
    }

    private func markReadSoon() {
        unreadCount = 0
        mentionCount = 0
        if readCursor != nil { readCursor = max(readCursor ?? 0, latestId) }
        guard capabilities?.canMarkRead ?? true, latestId > 0 else { return }
        readTask?.cancel()
        let upTo = latestId
        readTask = Task {
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            _ = try? await api.markRead(upTo: upTo)
        }
    }

    // MARK: - Quoting a timeline post (drikin 2026-10-20)

    nonisolated static let siteURL = "https://bsm.backspace.fm"

    /// The closure behind 「チャットに引用」 (nil when this member cannot send to the chat):
    /// the quote waits for the composer, `show` brings the chat up.
    func quoteAction(show: @escaping @MainActor () -> Void) -> (@MainActor (Post) -> Void)? {
        guard capabilities?.canSend == true else { return nil }
        return { [weak self] post in
            self?.pendingQuote = ChatStore.quoteText(authorName: post.authorName, text: post.text,
                                                     hasImages: !(post.images ?? []).isEmpty, postId: post.parentId ?? post.id,
                                                     linkTitle: post.urlPreview?.title)
            show()
        }
    }

    /// Shows the chat (set once by the window / page that owns the tabs).
    @ObservationIgnored var showChat: (@MainActor () -> Void)?
    /// iPhone / iPad: brings a tab up (the club room's own tab — 🎧「この端末で続ける」). nil on the Mac.
    @ObservationIgnored var showTab: (@MainActor (MainTab) -> Void)?
    /// 「チャットに引用」 for the environment (nil when this member cannot send).
    var quoteToChat: PostAction? {
        guard capabilities?.canSend == true else { return nil }
        return PostAction(owner: ObjectIdentifier(self), kind: "quote") { [weak self] post in
            self?.pendingQuote = ChatStore.quoteText(authorName: post.authorName, text: post.text,
                                                     hasImages: !(post.images ?? []).isEmpty, postId: post.parentId ?? post.id,
                                                     linkTitle: post.urlPreview?.title)
            self?.showChat?()
        }
    }
    /// 「ネタ帳に送る」 for the environment (nil when this member cannot).
    var sendToNeta: PostAction? {
        guard capabilities?.netaEnabled == true else { return nil }
        return PostAction(owner: ObjectIdentifier(self), kind: "neta") { [weak self] post in self?.netaPost = post }
    }

    /// 「ネタ帳に送る」 (nil when this member cannot): the post to send waits in `netaPost`.
    var netaPost: Post?
    func netaAction() -> (@MainActor (Post) -> Void)? {
        guard capabilities?.netaEnabled == true else { return nil }
        return { [weak self] post in self?.netaPost = post }
    }

    func sendToNeta(url: String, title: String, description: String) async -> NetaOutcome {
        #if DEBUG
        if debugOffline { try? await Task.sleep(for: .milliseconds(400)); return .sent }
        #endif
        return await api.sendToNeta(path: capabilities?.netaPath ?? "/api/agent/neta", url: url, title: title, description: description)
    }

    /// A link's title and description to fill the send sheet (nil: not offered, or it could not be read).
    func netaUrlInfo(url: String) async -> NetaUrlInfo? {
        guard let path = capabilities?.netaUrlInfoPath else { return nil }
        return await api.netaUrlInfo(path: path, url: url)
    }

    /// Opens a B-guru post's link in the timeline instead of the browser.
    static func openPostLinks(in timeline: TimelineStore) -> OpenURLAction {
        OpenURLAction { url in
            if let id = ChatStore.postId(in: url) { timeline.openThread = id; return .handled }
            return .systemAction
        }
    }

    /// What 「チャットに引用」 puts into the composer: who, the first line, the link.
    /// No @mention (quoting must not notify). docs: same text on every platform.
    nonisolated static func quoteText(authorName: String?, text: String, hasImages: Bool, postId: Int,
                                      linkTitle: String? = nil) -> String {
        let name = (authorName?.isEmpty == false ? authorName! : "だれか")
        let link = "\(siteURL)/#/post/\(postId)"
        // The first line with words, once pasted URLs are taken out: the quote is about the
        // post, not the article it links to (drikin 2026-10-20). A link-only post: the
        // article's title from its link card.
        var excerpt = text.split(whereSeparator: \.isNewline).map(cleanQuoteLine).first { !$0.isEmpty }
            ?? linkTitle.map(cleanQuoteLine) ?? ""
        if excerpt.count > 40 { excerpt = String(excerpt.prefix(40)) + "…" } // Characters: never half an emoji
        if excerpt.isEmpty && hasImages { excerpt = "写真" }
        if excerpt.isEmpty && text.range(of: #"https?://\S"#, options: .regularExpression) != nil { excerpt = "リンク" }
        let head = excerpt.isEmpty ? "📝 \(name) さんの投稿" : "📝 \(name) さんの投稿「\(excerpt)」"
        return "\(head)\n\(link)\n"
    }

    /// One line as quoted: URLs out, spaces collapsed, ＠ for @ (a mention in the quote
    /// would notify that member again), Markdown marks dropped ("## 見出し", "> ", "- ",
    /// **太字**, `code`).
    nonisolated private static func cleanQuoteLine<S: StringProtocol>(_ raw: S) -> String {
        var l = String(raw).replacingOccurrences(of: #"https?://\S+"#, with: " ", options: .regularExpression)
        l = l.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        l = l.replacingOccurrences(of: "@", with: "＠")
        l = l.replacingOccurrences(of: #"^(#{1,6}|>|[-*+]|\d{1,3}[.)])\s+"#, with: "", options: .regularExpression)
        for mark in ["**", "__", "~~", "`"] { l = l.replacingOccurrences(of: mark, with: "") }
        return l.trimmingCharacters(in: .whitespaces)
    }

    /// The post a B-guru permalink points to (https://bsm.backspace.fm/#/post/123).
    nonisolated static func postId(in url: URL) -> Int? {
        guard url.host == "bsm.backspace.fm", let frag = url.fragment, frag.hasPrefix("/post/") else { return nil }
        return Int(frag.dropFirst("/post/".count).prefix { $0.isNumber })
    }
}
