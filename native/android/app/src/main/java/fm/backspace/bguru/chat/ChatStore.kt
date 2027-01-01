package fm.backspace.bguru.chat

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import kotlinx.serialization.Serializable
import java.time.Instant
import java.util.UUID

/** All chat state. Main thread only; network work suspends off it. Sending is
 *  optimistic: the bubble is on screen before the request leaves, and the stored
 *  message (POST response or the stream's create event, whichever lands first)
 *  replaces it in place by clientId — same rule as the web (chat-optimistic.ts). */
class ChatStore(val api: ApiClient, app: android.content.Context) {
    enum class Connection { CONNECTING, LIVE, OFFLINE }

    /** 🔈 読み上げ (docs/offkai-spec.md「チャット欄の読み上げ」): one text-to-speech queue for the chat's own switch
     *  and 🍻's, so a message is read once whichever applies. */
    private val reader = ChatReader(app.applicationContext) { msg -> if (offkai.listening) offkai.notice = msg else sendError = msg }
    private val readPrefs = app.applicationContext.getSharedPreferences(OffkaiReadAloud.PREFS, android.content.Context.MODE_PRIVATE)
    /** The chat's 「🔈 読み上げ」: every new message, 🍻 or not. This phone only, off by default. */
    var readAloud by mutableStateOf(readPrefs.getBoolean(OffkaiReadAloud.PREF_ALL_KEY, false)); private set
    /** Between ON_START and ON_STOP: the chat's switch reads only while the app is in front (the stream is kept
     *  in the background only for 🍻 — battery). */
    private var foreground = false
    private val chatReading get() = readAloud && foreground

    fun changeReadAloud(on: Boolean) {
        readAloud = on
        readPrefs.edit().putBoolean(OffkaiReadAloud.PREF_ALL_KEY, on).apply()
        reader.reset()
        // Off stops what is being read, 🍻's too; 🍻 (if on and listening) reads again from the next message.
        if (!on) reader.stop()
    }

    /** 「🗣 読み上げの声」を選び直した（保存は済み）: 読み上げ中のエンジンにも付ける。 */
    fun readAloudVoiceChanged() = reader.voiceChanged()

    var rows by mutableStateOf<List<ChatRow>>(emptyList()); private set
    var unreadCount by mutableIntStateOf(0); private set
    var onlineCount by mutableIntStateOf(0); private set
    var connection by mutableStateOf(Connection.CONNECTING); private set
    var capabilities by mutableStateOf<Capabilities?>(null); private set
    var hasLoaded by mutableStateOf(false); private set
    /** Set by a notification tap: the list scrolls there and highlights it. */
    var scrollTarget by mutableStateOf<Long?>(null)
    var highlightId by mutableStateOf<Long?>(null); private set
    /** A newer APK is published (sideloaded app: no store to update it for us). */
    var update by mutableStateOf<AndroidReleaseInfo?>(null); private set
    /** The server revoked the token or membership ended. */
    var signedOut by mutableStateOf(false); private set
    /** Why the last send was refused (e.g. a photo the server would not take). */
    var sendError by mutableStateOf<String?>(null)
    /** 🐶 the server's Beagle is writing an answer to my question (shown above the message box). */
    var beagleThinking by mutableStateOf(false); private set
    private var beagleWaitingFor: Long? = null

    /** The voice room. Lives as long as the sign-in, so a call survives the chat
     *  leaving the screen (the stream pauses; LiveKit has its own connection). */
    val voice = VoiceStore(api, app)
    /** The club room (ルーム) — only when the server turns it on for this member. */
    val room = RoomStore(api, voice)
    /** ☗ 将棋 — only when the server turns it on for this member (capabilities.shogi). */
    val shogi = ShogiStore(api, app)
    /** 🎮 散財ダッシュ — only when the server turns it on for this member (capabilities.minigame). */
    val minigame = MinigameStore(api)
    /** ✉️ 簡易 DM — only when the server turns it on for this member (capabilities.dm). */
    val dm = DMStore(api).also { it.groups.fallbackMe = { myUserId } }
    /** 📺 YouTube 共同鑑賞 — only when the server turns it on for this member (capabilities.watch). */
    val watch = WatchStore(api)
    /** 📝 ネタ帳タブ — only when the server gives this token the entrance (capabilities.neta.tab). */
    val netaTab = NetaTabStore(api.token)
    /** 📜 台本タブ（1 番右 — オーナー「アプリは1番右のタブに追加」2026-11-14）— 📝 と同じ仕組みの別の WebView。
     *  only when the server gives this token its entrance (capabilities.neta.scriptTab: paid members). */
    val scriptTab = NetaTabStore(api.token)
    /** 🍻 オフ会 — only when the server turns it on for this member (capabilities.offkai). */
    val offkai: OffkaiStore = OffkaiStore(api, app.applicationContext, reader, readerWanted = { chatReading }).also { it.fallbackMe = { myUserId } }

    init {
        MemberSearch.api = api
        // 🎤 音声入力はボイスルーム・オフ会で音声を使っている間は使わない。
        Dictation.audioBusy = { voice.inRoom || offkai.phase != OffkaiStore.Phase.IDLE }
    }
    private val voiceApp = app.applicationContext
    /** Bumped by a chat notification ([reveal]) and a voice_handoff tap to the plain voice room: the phone pager shows the chat. */
    var chatRevealTick by mutableIntStateOf(0); private set
    /** Bumped by a voice_handoff tap to the club room: its tab comes up (FeatureTabSync). */
    var roomTabTick by mutableIntStateOf(0); private set
    /** The windows over the chat (docs/chat-overlay-spec.md; only used while [chatOverlay]). */
    val overlay = OverlayState(OverlayPositions.Prefs(app))
    /** Demo only (`--ez demo_overlay true`): was the overlay form; now only 📺's demo title (see [chatOverlay]). */
    var demoOverlay by mutableStateOf(false)
    /** チャットの上に重ねる形 is gone on Android: ルーム・☗・🎮・🍻・📺 are tabs of their own (FeatureTabs.kt, オーナー
     *  2026-12-06), whatever capabilities.features.chatOverlay says. Its code (ChatOverlay*.kt) stays, unused. */
    val chatOverlay: Boolean get() = false

    /** True while the chat is on screen: drives read marking. */
    var isVisible = false
        set(v) {
            val was = field
            field = v
            if (v && !was) beginViewing()
            if (v) markReadSoon()
        }

    /** The first message the member had not read when the chat came on screen (drawn
     *  as a "ここから未読" line). The list opens there instead of jumping to the bottom;
     *  nothing new: it stays, and the list stays where they were (drikin 2026-10-19). */
    var unreadMarkerId by mutableStateOf<Long?>(null); private set
    /** Bumped each time the chat comes on screen with something to open at. */
    var openSeq by mutableIntStateOf(0); private set
    /** Last message read here or on another device (the server's cursor). */
    private var readCursor: Long? = null
    /** Came on screen moments ago and found nothing unread yet: the list that the
     *  reconnect brings (coming back from the background) may still have some. */
    private var openPendingSince: Long? = null

    private fun beginViewing() {
        openPendingSince = System.currentTimeMillis() // the old line stays until something new is unread
        findUnreadMarker()
    }

    private fun findUnreadMarker() {
        val since = openPendingSince ?: return
        if (System.currentTimeMillis() - since > 15_000) { openPendingSince = null; return }
        val cursor = readCursor
        if (!hasLoaded || cursor == null) return
        val first = rows.firstOrNull { r ->
            r.message.id > cursor && r.message.id > 0 && !r.message.isAuthor && !r.message.isNotice && r.message.kind != "shogi"
        } ?: return
        unreadMarkerId = first.message.id
        // The same messages the server counts (chat-catchup.ts): members' own words, not ☗ cards or 🐶 answers.
        val unread = rows.count { it.message.id > cursor && !it.message.isAuthor && it.message.kind == null }
        catchup = ChatCatchup.offer(cursor, first.message.id, unread, capabilities?.catchupMin ?: ChatCatchup.DEFAULT_MIN)
        openPendingSince = null
        openSeq += 1
    }

    /** 🐶 読んでいない間のまとめ, at the line above (ChatCatchup.kt). A new line replaces it. */
    var catchup by mutableStateOf<ChatCatchup?>(null); private set

    fun closeCatchup() { catchup = null }

    fun loadCatchup() {
        val c = catchup ?: return
        val path = capabilities?.catchupPath ?: return
        if (c.state == ChatCatchup.State.Loading) return
        catchup = c.copy(state = ChatCatchup.State.Loading)
        scope.launch {
            val state = try {
                if (demo) {
                    delay(1000)
                    ChatCatchup.State.Done("・りとるさんがドリキンさんに、明日の収録の時間を聞いている（まだ返事なし）\n・新しい iPad mini の話。mazzo さんは買った、coban さんは様子見\n・オフ会の場所は渋谷に決まった")
                } else ChatCatchup.State.Done(api.chatCatchup(path, c.afterId))
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                val http = e as? ApiError.Http
                ChatCatchup.State.Failed(ChatCatchup.failure(http?.status, http?.serverMessage))
            }
            // Only onto the card it was asked from (closed, or another opening since: nothing).
            if (catchup?.afterId == c.afterId && catchup?.markerId == c.markerId) catchup = catchup?.copy(state = state)
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var streamJob: Job? = null
    private var pauseJob: Job? = null
    /** A new timeline post (the stream's "post" event). */
    var onPostCreated: (() -> Unit)? = null
    private var releaseCheckedAt = 0L
    /** Wakes the reconnect wait at once (the network came back). */
    private val reconnectNow = kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.CONFLATED)
    private val networkCallback = object : android.net.ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: android.net.Network) { reconnectNow.trySend(Unit) }
    }
    private var networkWatched = false
    private var readJob: Job? = null
    private var tempSeq = 0L
    private var latestId = 0L
    private var myUserId: String? = null

    /** The chat's last rows on disk (this sign-in): shown at launch before the network answers, and the base of
     *  the delta resync. Not in the demo. */
    private val cacheFile: java.io.File? =
        if (api.token == "demo") null else AccountCache.file(app.applicationContext, api.token, "chat")
    /** Reading the cache at launch; the first resync waits for it. */
    private val cacheLoad: Job? = cacheFile?.let { f ->
        scope.launch {
            val ctx = app.applicationContext
            val cached = kotlinx.coroutines.withContext(Dispatchers.IO) {
                runCatching { AccountCache.keepOnly(ctx, api.token) }
                runCatching { if (f.exists()) ApiJson.decodeFromString<ChatCacheFile>(f.readText()) else null }.getOrNull()
            } ?: return@launch
            val msgs = ChatDelta.fresh(cached.messages, System.currentTimeMillis())
            // Only into an empty list (a reload or the demo got there first: theirs is newer).
            if (rows.isEmpty() && !hasLoaded && !demo && msgs.isNotEmpty()) {
                rows = msgs.map { ChatRow(it, key = it.clientId ?: "id-${it.id}") }
                latestId = maxOf(latestId, cached.latestId, msgs.last().id)
                msgs.lastOrNull { it.isAuthor }?.let { myUserId = it.authorId }
            }
        }
    }
    private var cacheSave: Job? = null

    /** Saves the stored rows a moment after the list last changed (a burst of stream events is one write). */
    private fun watchCache() {
        val f = cacheFile ?: return
        cacheSave = scope.launch {
            cacheLoad?.join()
            androidx.compose.runtime.snapshotFlow { rows }.collectLatest { list ->
                if (demo) return@collectLatest
                delay(1_500)
                val keep = ChatDelta.forCache(list.filter { it.state == SendState.SENT }.map { it.message })
                if (keep.isEmpty() && !hasLoaded) return@collectLatest // nothing read yet: keep what is on disk
                val text = ApiJson.encodeToString(ChatCacheFile.serializer(), ChatCacheFile(latestId = latestId, messages = keep))
                kotlinx.coroutines.withContext(Dispatchers.IO) { runCatching { AccountCache.write(f, text) } }
            }
        }
    }

    /** What a pending message still has to send, by clientId. Memory only: the JPEGs
     *  stay until the post lands (or is discarded), so 再送 can re-upload them; `urls`
     *  is set once the upload succeeded, so a retry after that only re-posts. */
    private class Outgoing(val body: String, val photos: List<ChatPhoto>, var urls: List<String>? = null, val replyTo: Long? = null,
                           val video: MediaFile? = null, var videoUrl: String? = null)
    private val outbox = HashMap<String, Outgoing>()

    /** Names of people who spoke recently (newest first) — ranked first in autocomplete. */
    val recentAuthors: List<String>
        get() = rows.asReversed().filter { !it.message.isAuthor }.mapNotNull { it.message.authorName?.takeIf(String::isNotBlank) }.distinct()

    /** The people who spoke recently (newest first), as members (completion, a new DM, 👥 whom to add). */
    val recentAuthorMembers: List<MentionMember>
        get() = rows.asReversed().asSequence()
            .filter { !it.message.isAuthor && !it.message.authorId.isNullOrBlank() && !it.message.authorName.isNullOrBlank() }
            .map { MentionMember(it.message.authorId!!, it.message.authorName!!, it.message.avatar) }
            .distinctBy { it.userId }.toList()

    /** @mention completion: the members to rank for [query] — the server's few for a typed name (MemberSearch,
     *  asked as the user types) and the chat's recent speakers; for a bare "@", the speakers and those already met.
     *  Never everyone (2026-12-07「全員の一覧を最初から出さない」). */
    fun mentionPool(query: String): List<MentionMember> = MemberSearchLogic.merged(MemberSearch.members(query), recentAuthorMembers)

    val lastOwnMessage: ChatMessage?
        get() = rows.lastOrNull { it.message.isAuthor && it.message.id > 0 }?.message

    /** Demo only: the tab to show at launch, and the picture viewer. */
    var demoPage by mutableStateOf<MainTab?>(null)
    var demoViewer by mutableStateOf(false)

    /** Debug only: sample chat, sends "succeed" locally (no network). */
    var demo = false

    init { watchCache() } // after every property it reads

    fun loadDemo(scale: Boolean = false, images: String? = null, withRoom: Boolean = true, withShogi: Boolean = true, shogiScenario: String = "play", withMinigame: Boolean = true) {
        demo = true
        fun msg(id: Long, who: String, body: String, mine: Boolean = false, reactions: List<Reaction>? = null) =
            ChatRow(ChatMessage(id, authorId = if (mine) "me" else who, authorName = if (mine) "ドリキン" else who, body = body,
                createdAt = "2026-10-16T0${id % 10}:00:00Z", isAuthor = mine, reactions = reactions))
        rows = listOf(
            msg(1, "NORIO TAKAHASHI", "おはようございます"),
            msg(2, "mazzo", "Android 版いい感じ https://bsm.backspace.fm"),
            msg(3, "ドリキン", "ありがとうございます！", mine = true, reactions = listOf(Reaction("❤️", 2, mine = true), Reaction("😂", 1))),
            msg(4, "takuto", "@ドリキン 通知も来ました"),
            msg(5, "takuto", "👍"),
        ) + (if (!scale) emptyList() else (6L..300L).map { i ->
            val who = listOf("mazzo", "takuto", "NORIO TAKAHASHI", "coban", "ちい")[(i % 5).toInt()]
            msg(i, who, when (i % 4) {
                0L -> "@ドリキン これ見ました？ https://bsm.backspace.fm/#/post/$i"
                1L -> "なるほど、それはいいですね。ボイスルームも試してみます $i"
                2L -> "😂"
                else -> "今日は長めのメッセージを書いてみます。スクロールが重くならないか確認するためのテキストで、改行もなく続きます。$i"
            }, mine = i % 7 == 0L, reactions = if (i % 3 == 0L) listOf(Reaction("❤️", 2), Reaction("👍", 1, mine = true)) else null)
        }) + demoPhotos(images)
        MemberSearch.demo = listOf("ビーグル", "mazzo", "NORIO TAKAHASHI", "takuto", "coban", "ポンコツ散財王ドリキン").map { MentionMember(it, it) }
            .also(MemberSearch::remember)
        capabilities = Capabilities(features = Capabilities.Features(
            Capabilities.ChatFeatures(send = true, editOwn = true, reactions = true, markRead = false, images = true, maxImages = 4, video = true, catchup = "/api/agent/chat/catchup"),
            // Every 段階 3 operation, like an app key on a new server (all offline: TimelineStore.demo).
            Capabilities.PostFeatures(read = true, publish = true, upload = true, reactions = true, maxImages = 5,
                edit = true, delete = true, editTextOnly = false, whisper = true, video = true, audio = true, maxMediaMb = 100,
                poll = true, pollVote = true, pollEdit = true, pin = true, pinnedList = true, bookmarks = true, favorites = true,
                customEmojiList = "/api/agent/emojis", clubSelect = true, clubChange = true, clubVisibility = "/api/agent/clubs/visibility", mutedWords = "/api/agent/muted-words", mutedUsers = "/api/agent/users/:id/mute",
                blocks = "/api/agent/users/:id/block", reports = "/api/agent/reports", reportReasons = listOf("harassment" to "嫌がらせ・誹謗中傷", "spam" to "迷惑な宣伝・詐欺",
                    "inappropriate" to "不適切な写真や内容", "other" to "その他").map { (k, l) -> Capabilities.ReportReason(k, l) }, threadMute = "/api/agent/posts/{id}/mute", mentions = "/api/agent/members",
                clubOrder = "/api/agent/clubs/order", clubUnread = "/api/agent/clubs/unread", clubRead = "/api/agent/clubs/read"),
            room = Capabilities.RoomFeatures(enabled = withRoom),
            jukebox = Capabilities.JukeboxFeatures(enabled = true),
            neta = Capabilities.NetaFeatures(enabled = true, path = "/api/agent/neta", site = "https://neta.backspace.fm"),
            shogi = if (!withShogi) null else Capabilities.ShogiFeatures(enabled = true, path = "/api/agent/shogi", boardUrl = "/shogi-board/index.html", bridgeVersion = 1, play = true, beagle = true, commentary = true),
            minigame = if (!withMinigame) null else Capabilities.MinigameFeatures(enabled = true, path = "/api/agent/minigame", gameUrl = "/minigame/index.html", bridgeVersion = 1, play = true),
            dm = Capabilities.DMFeatures(enabled = true, path = "/api/agent/dm", send = true, maxBody = 1000, ttlHours = 24, rateLimitPerHour = 60, streamEvent = "dm"),
            gdm = Capabilities.GDMFeatures(enabled = true, path = "/api/agent/gdm", send = true, maxBody = 1000, maxName = 40, maxMembers = 100, ttlHours = 24, rateLimitPerHour = 60, streamEvent = "gdm"),
            offkai = Capabilities.OffkaiFeatures(enabled = true, path = "/api/agent/offkai", control = true),
        ))
        dm.loadDemo(images)
        // ☗ 将棋: sample games (one in progress against me, one to watch) and the chat's game card.
        if (withShogi) shogi.loadDemo("me", "ドリキン", shogiScenario)
        if (withMinigame) minigame.loadDemo()
        offkai.loadDemo(images)
        val card = if (withShogi) shogi.demoCardGame?.let { id -> shogi.games.first { it.id == id } } else null
        if (card != null) rows = rows + ChatRow(ChatMessage(6000, authorName = "B-guru", body = "${ShogiLogic.vsText(card)} 対局中 → 将棋で観戦",
            createdAt = "2026-10-16T09:30:00Z", kind = "shogi", shogiGameId = card.id))
        // A local fake room: its people talk in the chat too (bubbles come from these rows).
        if (withRoom) room.loadDemo { id, name, text ->
            val next = (rows.maxOfOrNull { it.message.id } ?: 0L) + 1
            val m = ChatMessage(next, authorId = id, authorName = name, body = text, createdAt = Instant.now().toString())
            rows = rows + ChatRow(m)
            room.onChat(m)
        }
        hasLoaded = true
        connection = Connection.LIVE
        onlineCount = 12
        // The big demo opens at a "ここから未読" line (read up to #250).
        if (scale) readCursor = 250
        latestId = rows.maxOf { it.message.id }
    }

    /** Photo messages for the demo, served from this Mac (`--es demo_images`); none without it. */
    private fun demoPhotos(base: String?): List<ChatRow> = if (base == null) emptyList() else listOf(
        ChatRow(ChatMessage(301, authorId = "mazzo", authorName = "mazzo", body = "今朝の散歩コース", createdAt = "2026-10-16T06:10:00Z",
            images = listOf("$base/photo1.jpg"), reactions = listOf(Reaction("❤️", 1)))),
        ChatRow(ChatMessage(302, authorId = "takuto", authorName = "takuto", body = ChatMessage.PHOTO_PLACEHOLDER, createdAt = "2026-10-16T06:12:00Z",
            images = listOf("$base/photo2.jpg", "$base/photo3.jpg", "$base/photo4.jpg"))),
        ChatRow(ChatMessage(303, authorId = "mazzo", authorName = "mazzo", body = ChatMessage.VIDEO_PLACEHOLDER, createdAt = "2026-10-16T06:14:00Z",
            videoUrl = "$base/video.mp4")),
    )

    /** On screen (ON_START): connect. Off screen the stream is closed — pushes
     *  cover the background, and an idle socket would only drain the battery. */
    fun start() {
        foreground = true
        shogi.foreground = true
        watch.background(false)
        pauseJob?.cancel(); pauseJob = null
        if (demo) return
        watchNetwork(true)
        if (streamJob?.isActive == true) return
        streamJob = scope.launch {
            if (capabilities == null) loadCapabilities()
            if (update == null && System.currentTimeMillis() - releaseCheckedAt > 6 * 3600_000L) launch {
                releaseCheckedAt = System.currentTimeMillis()
                runCatching { api.androidRelease() }.getOrNull()
                    ?.takeIf { it.available && it.versionCode > BuildConfig.VERSION_CODE }
                    ?.let { update = it }
            }
            launch { EmojiCatalog.load(api, capabilities?.customEmojiPath) }
            runStream()
        }
    }

    /** ON_STOP. The stream stays up for a short while: the camera, the photo picker, the
     *  share sheet or a glance at another app come back to a live stream with nothing to
     *  resync. Only a real stay in the background closes it. */
    fun pause() {
        foreground = false
        if (!offkai.reading) reader.stop() // the chat's switch reads only in front
        shogi.foreground = false
        watch.background(true)
        watchNetwork(false)
        if (pauseJob?.isActive == true) return
        pauseJob = scope.launch {
            delay(PAUSE_GRACE_MS)
            // 🍻 を聞いているあいだ（画面を消してポケットの中でも）はチャットの読み上げのためにつないだまま。
            while (offkai.listening && offkai.readChat) delay(5_000)
            streamJob?.cancel()
            streamJob = null
            connection = Connection.CONNECTING
        }
    }

    private fun watchNetwork(on: Boolean) {
        if (on == networkWatched) return
        val cm = voiceApp.getSystemService(android.net.ConnectivityManager::class.java) ?: return
        runCatching {
            if (on) cm.registerDefaultNetworkCallback(networkCallback) else cm.unregisterNetworkCallback(networkCallback)
            networkWatched = on
        }
    }

    fun stop() {
        watchNetwork(false)
        shogi.close()
        dm.close()
        room.close()
        offkai.close()
        watch.close() // 📺 のプレイヤー（WebView）も片づける — ログアウトのあとも残っていた
        reader.stop()
        voice.close()
        netaTab.destroy()
        scriptTab.destroy()
        scope.cancel()
    }

    private suspend fun loadCapabilities() {
        try {
            val caps = api.capabilities()
            capabilities = caps
            voice.configure(caps)
            room.configure(caps)
            shogi.configure(caps)
            minigame.configure(caps)
            watch.configure(caps)
            offkai.configure(caps)
            dm.configure(caps)
            // A voice_handoff tapped before the capabilities arrived (cold start).
            pendingHandoff?.let { (t, mic) -> pendingHandoff = null; continueVoiceHere(t, mic, handoffAskMic) }
            // Voice is on for me but this token predates the "voice" scope: send the member
            // back to sign in once (a new sign-in gets the scope). Only once per install,
            // so a server that still withholds it cannot loop us.
            if (caps.voiceEnabled && !caps.canJoinVoice && !LoginNotice.voiceReloginAsked(voiceApp)) {
                LoginNotice.markVoiceReloginAsked(voiceApp)
                LoginNotice.message = "ボイスルームに対応しました。お手数ですが、一度ログインし直してください。"
                signedOut = true
            }
        } catch (e: ApiError.Unauthorized) {
            signedOut = true
        } catch (_: Exception) {
            // Offline at launch: the stream loop retries.
        }
    }

    /** Reconnect forever with capped backoff. Every (re)connect resyncs the list
     *  on the `ready` event, so nothing sent while disconnected is missed. The backoff
     *  starts over only after a connection that held 10 s (a server that accepts and drops
     *  at once would otherwise be redialled — and resynced — every second), and a
     *  returning network skips the wait. */
    private suspend fun runStream() {
        var backoff = 1000L
        while (scope.isActive && !signedOut) {
            connection = Connection.CONNECTING
            val openedAt = System.currentTimeMillis()
            try {
                LiveStream.connect(api.token).collect { ev -> handle(ev) }
            } catch (e: ApiError.Unauthorized) {
                signedOut = true
                break
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                // backoff below
            }
            if (signedOut) break
            connection = Connection.OFFLINE
            if (System.currentTimeMillis() - openedAt > 10_000L) backoff = 1000L
            reconnectNow.tryReceive() // a stale wake from before this drop
            val wait = (backoff * (0.8 + Math.random() * 0.4)).toLong()
            kotlinx.coroutines.withTimeoutOrNull(wait) { reconnectNow.receive() }
            backoff = (backoff * 2).coerceAtMost(30_000L)
        }
    }

    @Serializable private data class ChatEvent(val action: String, val message: ChatMessage? = null, val id: Long? = null, val reactions: List<Reaction>? = null)
    @Serializable private data class Presence(val userIds: List<String> = emptyList())

    private suspend fun handle(ev: ServerEvent) {
        when (ev.event) {
            "ready" -> {
                connection = Connection.LIVE
                if (voice.enabled) scope.launch { voice.loadState() } // resync after a reconnect
                if (room.enabled) scope.launch { room.reload() }
                if (shogi.enabled) shogi.load() // resync games missed while disconnected
                if (watch.enabled) scope.launch { watch.reload() } // where the shared video is now
                if (offkai.enabled) scope.launch { offkai.reload() } // started / ended / photos while away
                dm.onReady(ev.data)
                reload()
            }
            "room" -> room.apply(ev.data)
            "shogi" -> if (shogi.enabled) shogi.apply(ev.data)
            "shogi_commentary" -> if (shogi.enabled) shogi.applyCommentary(ev.data) // ☗ ビーグルの実況 (the board's band)
            "dm" -> dm.apply(ev.data)
            "gdm" -> dm.groups.apply(ev.data) // 👥 グループ DM
            "minigame" -> if (minigame.enabled) minigame.onStreamEvent(ev.data)
            "watch" -> if (watch.enabled) watch.onStreamEvent(ev.data)
            "offkai" -> if (offkai.enabled) offkai.onStreamEvent(ev.data)
            "post" -> onPostCreated?.invoke()
            "voice" -> runCatching { ApiJson.decodeFromString<VoiceRoomInfo>(ev.data) }.getOrNull()?.let(voice::apply)
            "chat" -> {
                val e = runCatching { ApiJson.decodeFromString<ChatEvent>(ev.data) }.getOrNull() ?: return
                when (e.action) {
                    "create" -> e.message?.let(::received)
                    "edit" -> e.message?.let { m ->
                        rows = rows.map { r ->
                            // sig null: the stream's edit has none (it is per viewer) → the next resync re-reads it.
                            if (r.message.id == m.id) r.copy(message = m.copy(reactions = r.message.reactions, clientId = r.message.clientId, sig = null)) else r
                        }
                    }
                    "delete" -> e.id?.let { id -> rows = rows.filterNot { it.message.id == id } }
                    // Someone (or you, elsewhere) reacted: update the chips at once.
                    "reactions" -> e.id?.let { id ->
                        rows = rows.map { if (it.message.id == id) it.copy(message = it.message.copy(reactions = e.reactions ?: emptyList(), sig = null)) else it }
                    }
                }
            }
            "presence" -> runCatching { ApiJson.decodeFromString<Presence>(ev.data) }.getOrNull()?.let { onlineCount = it.userIds.size }
            "revoked" -> signedOut = true
            else -> Unit // unknown events are ignored (forward compatible)
        }
    }

    /** My message calls @ビーグル: ask the server's Beagle now (else it answers 10 s later anyway). */
    private fun askBeagleIfCalled(m: ChatMessage) {
        if (capabilities?.canAskBeagle != true || !asksBeagle(m.body)) return
        beagleThinking = true
        beagleWaitingFor = m.id
        scope.launch {
            try {
                api.askBeagle(m.id)
            } catch (_: Exception) {
                beagleThinking = false
                return@launch
            }
            delay(45_000)
            if (beagleWaitingFor == m.id) { beagleWaitingFor = null; beagleThinking = false }
        }
    }

    private fun received(m: ChatMessage) {
        if (m.kind == "beagle_ai" && m.replyToId != null && m.replyToId == beagleWaitingFor) { beagleWaitingFor = null; beagleThinking = false }
        latestId = maxOf(latestId, m.id)
        if (m.isAuthor) myUserId = m.authorId
        val alreadyShown = rows.any { it.message.id == m.id }
        rows = reconcile(rows, m)
        // A quiet note (room comings and goings) or a ☗ game card: in the list, but no bubble, never unread.
        val quiet = m.isNotice || m.kind == "shogi"
        if (!alreadyShown && !quiet) room.onChat(m)
        // 🔈 読み上げ / 🍻 チャットを読み上げる: only new ones from the stream (never a reload), once whichever applies.
        if ((chatReading || offkai.reading) && OffkaiReadAloud.shouldRead(m, alreadyShown)) reader.enqueue(m)
        if (m.isAuthor || alreadyShown || quiet) return
        if (isVisible) markReadSoon() else unreadCount += 1
    }

    /** Every (re)connect: the delta when there are rows to compare (the cache, or the list before the drop),
     *  else — or when the server says there were too many, or anything fails — the whole page as before. */
    suspend fun reload() {
        try {
            cacheLoad?.join()
            val before = rows.maxOfOrNull { it.message.id } ?: 0L
            val tick = blockTick
            if (!resyncDelta(before, tick)) {
                val r = api.chat()
                apply(r.messages, r.latestId, r.lastReadId, r.unreadCount, before, tick)
            }
            if (isVisible) {
                findUnreadMarker()
                openPendingSince = null
                markReadSoon()
            }
            runCatching { onlineCount = api.summary().onlineCount }
        } catch (e: ApiError.Unauthorized) {
            signedOut = true
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            connection = Connection.OFFLINE
        }
    }

    fun refresh() {
        scope.launch { reload() }
    }

    /** ⃠ ブロックした・外した（TimelineStore.setBlocked のあと）: その人の発言をすぐ外して読み直す。DM も。
     *  番号が進むと、変える前に出した読み込みの答えは使わない（[apply]）。 */
    var blockTick by mutableIntStateOf(0); private set
    fun blockChanged(u: MutedUser, blocked: Boolean) {
        blockTick++
        if (blocked) {
            val next = ReportBlockRules.chat(rows, u.userId, u.name)
            // ディスクの控えは一覧が落ち着いてから書き直すので、それまでの間に終了しても残らないように消す。
            if (next != rows) cacheFile?.let { f -> scope.launch(Dispatchers.IO) { f.delete() } }
            rows = next
        }
        dm.blockChanged(u.userId, blocked)
        if (!demo) refresh()
    }

    /** The delta resync (server 2026-11-25): only the messages after the newest we have, the [id, sig] of the
     *  ones we have, and a re-read of those whose sig changed. False: do the full reload instead. */
    private suspend fun resyncDelta(before: Long, tick: Int): Boolean {
        val stored = ChatDelta.forCache(rows.filter { it.state == SendState.SENT }.map { it.message })
        if (stored.isEmpty()) return false
        val after = stored.last().id
        val from = stored.first().id
        val d = try { api.chatDelta(after, from) } catch (e: ApiError.Unauthorized) { throw e } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { return false }
        // An older server ignores after/from (no window): its answer is the plain page — fine for the full reload.
        if (d.more || d.window == null) return false
        val plan = ChatDelta.plan(stored, ChatDelta.parseWindow(d.window), d.messages, after)
        val reread = if (plan.reread.isEmpty()) emptyList() else
            try { api.chatByIds(plan.reread) } catch (e: ApiError.Unauthorized) { throw e } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { return false }
        apply(ChatDelta.merge(plan, reread), d.latestId, d.lastReadId, d.unreadCount, before, tick)
        return true
    }

    /** The server's rows for the list (full page or the delta's result), with what the reload always did. */
    private fun apply(messages: List<ChatMessage>, serverLatest: Long, lastRead: Long?, unread: Int, before: Long, tick: Int) {
        if (tick != blockTick) return // ブロックを変える前の答え（続く読み直しが新しいのを持ってくる）
        latestId = maxOf(latestId, serverLatest)
        lastRead?.let { c -> readCursor = maxOf(readCursor ?: 0L, c) }
        unreadCount = if (isVisible) 0 else unread
        messages.firstOrNull { it.isAuthor }?.let { myUserId = it.authorId }
        // Keep rows still sending / failed; keep the stable key of rows we sent.
        val local = rows.filter { it.message.id < 0 }
        val keys = rows.associate { it.message.id to it.key }
        val previews = rows.filter { it.localImages.isNotEmpty() }.associate { it.message.id to it.localImages }
        // Stream messages that landed while the request was out (newer than anything in the answer and than
        // what the list had when it left) stay.
        val top = maxOf(messages.maxOfOrNull { it.id } ?: 0L, before)
        val arrived = rows.filter { it.message.id > top && it.state == SendState.SENT }
        rows = messages.map { m ->
            ChatRow(m, key = keys[m.id] ?: (m.clientId ?: "id-${m.id}"), localImages = previews[m.id] ?: emptyList())
        } + arrived + local
        hasLoaded = true
    }

    // MARK: actions

    /** Text and/or photos. The bubble (with the local previews) shows at once; the
     *  photos upload first, then the message posts with their URLs. */
    fun send(raw: String, photos: List<ChatPhoto> = emptyList(), replyTo: ChatReplyRef? = null, video: MediaFile? = null, restore: (String, List<ChatPhoto>, MediaFile?) -> Unit) {
        val body = raw.trim()
        if (body.isEmpty() && photos.isEmpty() && video == null) return
        val clientId = UUID.randomUUID().toString()
        tempSeq += 1
        val pending = ChatMessage(
            id = -tempSeq, authorId = myUserId, body = body, createdAt = Instant.now().toString(),
            isAuthor = true, clientId = clientId, reactions = emptyList(), replyTo = replyTo,
        )
        outbox[clientId] = Outgoing(body, photos, replyTo = replyTo?.id, video = video)
        sendError = null
        rows = rows + ChatRow(pending, SendState.PENDING, localImages = photos.map { it.preview }, localVideo = video != null)
        unreadCount = 0
        post(clientId, restore)
    }

    fun retry(row: ChatRow) {
        val cid = row.message.clientId ?: return
        if (cid !in outbox) outbox[cid] = Outgoing(row.message.body, emptyList(), replyTo = row.message.replyTo?.id)
        setState(SendState.PENDING, cid)
        sendError = null
        post(cid, null)
    }

    fun discard(row: ChatRow) {
        row.message.clientId?.let(outbox::remove)
        rows = rows.filterNot { it.message.id < 0 && it.message.clientId == row.message.clientId }
    }

    /** [restore] null (再送): a refused message stays as 送信できませんでした, so its text, photos and video are not lost. */
    private fun post(clientId: String, restore: ((String, List<ChatPhoto>, MediaFile?) -> Unit)?) {
        val out = outbox[clientId] ?: return
        if (demo) {
            outbox.remove(clientId)
            val m = rows.last { it.message.clientId == clientId }.message
            val stored = m.copy(id = (rows.maxOf { it.message.id }) + 1, authorName = "ドリキン", authorId = m.authorId ?: "me")
            rows = reconcile(rows, stored)
            room.onChat(stored)
            return
        }
        scope.launch {
            try {
                val urls = out.urls ?: if (out.photos.isEmpty()) emptyList() else
                    api.uploadChatImages(out.photos.map { it.jpeg }, capabilities?.chatImageUpload ?: "/api/agent/chat/upload")
                        .also { out.urls = it }
                val video = out.videoUrl ?: out.video?.let { v ->
                    api.uploadMedia("video", v.name, v.body("video"), capabilities?.chatImageUpload ?: "/api/agent/chat/upload").also { out.videoUrl = it }
                }
                val m = api.post(out.body, clientId, urls, out.replyTo, video)
                outbox.remove(clientId)
                myUserId = m.authorId ?: myUserId
                latestId = maxOf(latestId, m.id)
                val shown = rows.any { it.message.id == m.id }
                rows = reconcile(rows, m)
                if (!shown) room.onChat(m)
                askBeagleIfCalled(m)
            } catch (e: ApiError) {
                if (e.isPermanent && restore == null) {
                    out.videoUrl = null // gone from the server after a day: the next 再送 uploads it again
                    if (e is ApiError.Http && e.serverMessage != null) sendError = e.serverMessage
                    setState(SendState.FAILED, clientId)
                    if (e is ApiError.Unauthorized) signedOut = true
                } else if (e.isPermanent && restore != null) {
                    outbox.remove(clientId)
                    rows = rows.filterNot { it.message.id < 0 && it.message.clientId == clientId }
                    if (e is ApiError.Http && e.serverMessage != null) sendError = e.serverMessage
                    restore(out.body, out.photos, out.video)
                    if (e is ApiError.Unauthorized) signedOut = true
                } else {
                    setState(SendState.FAILED, clientId)
                }
            }
        }
    }

    private fun setState(s: SendState, clientId: String) {
        rows = rows.map { if (it.message.id < 0 && it.message.clientId == clientId) it.copy(state = s) else it }
    }

    fun edit(id: Long, body: String) {
        val text = body.trim()
        val old = rows.firstOrNull { it.message.id == id }?.message ?: return
        if (text.isEmpty()) return
        rows = rows.map { if (it.message.id == id) it.copy(message = it.message.copy(body = text, edited = true)) else it }
        if (demo) return
        scope.launch {
            try {
                val m = api.edit(id, text)
                rows = rows.map { if (it.message.id == id) it.copy(message = it.message.copy(body = m.body, edited = m.edited, sig = null)) else it }
            } catch (_: ApiError) {
                rows = rows.map { if (it.message.id == id) it.copy(message = old) else it }
            }
        }
    }

    fun toggleReaction(id: Long, emoji: String) {
        val old = rows.firstOrNull { it.message.id == id }?.message?.reactions ?: emptyList()
        rows = rows.map { if (it.message.id == id) it.copy(message = it.message.copy(reactions = toggled(old, emoji))) else it }
        if (demo) return
        scope.launch {
            try {
                val r = api.toggleReaction(id, emoji)
                rows = rows.map { if (it.message.id == id) it.copy(message = it.message.copy(reactions = r.reactions, sig = null)) else it }
            } catch (_: ApiError) {
                rows = rows.map { if (it.message.id == id) it.copy(message = it.message.copy(reactions = old)) else it }
            }
        }
    }

    /** ☗ 将棋 at that game (chat card, notification): the ☗ tab (its open state brings the tab up — FeatureTabSync).
     *  The club room's voice goes on (オーナー 2026-12-06「話したまま」); ☗ / 🎮 / 🍻 are one tab at a time. */
    fun openShogi(id: Long) {
        minigame.open = false
        offkai.open = false
        shogi.openGame(id)
    }

    /** 🍻 オフ会 (notification tap): the 🍻 tab (its open state brings it up), ☗ / 🎮 closed. */
    fun openOffkai() {
        shogi.open = false
        minigame.open = false
        offkai.reveal()
    }

    /** ☗ (the lobby, or the game on), 🎮 or 🍻 from outside (the demo): that tab, the others closed. */
    fun openPanel(id: ActivityId) {
        when (id) {
            ActivityId.SHOGI -> {
                val live = shogi.liveGame
                if (live != null) openShogi(live.id) else { minigame.open = false; offkai.open = false; shogi.open = true }
            }
            ActivityId.GAME -> { shogi.open = false; offkai.open = false; minigame.open = true }
            ActivityId.OFFKAI -> openOffkai()
            ActivityId.ROOM -> roomTabTick++
            else -> Unit
        }
    }

    // MARK: 音声をこの端末で続ける (voice_handoff — docs/device-sync-spec.md)

    private var pendingHandoff: Pair<VoiceHandoff.Target, Boolean>? = null
    /** Asks for RECORD_AUDIO (the activity's launcher) and calls back with the answer. */
    private val NO_ASK: ((Boolean) -> Unit) -> Unit = { it(false) }
    private var handoffAskMic: ((Boolean) -> Unit) -> Unit = NO_ASK
    private var handoffJob: Job? = null

    /**
     * The voice_handoff notification was tapped: the chat, that feature, and its audio — 🍻 as the speaker when
     * the server has me speaking (else listening), the voice room / 🏠 with the mic as the other device had it.
     * The other device is cut off by LiveKit (same identity) and says 「別の端末で続けています」.
     */
    fun continueVoiceHere(target: VoiceHandoff.Target, mic: Boolean, askMic: ((Boolean) -> Unit) -> Unit) {
        handoffAskMic = askMic
        // No move to the chat first: 🍻 / the club room bring their own tab up (one pager move — the iPhone froze on two).
        if (capabilities == null) { pendingHandoff = target to mic; return }
        handoffJob?.cancel()
        handoffJob = scope.launch {
            // askMic は Activity の launcher を握る。ChatStore はアプリと同じ寿命なので、
            // 引き継ぎが終わったら手放す（画面の作り直しのあとも古い Activity を抱えないように）。
            try { runHandoff(target, mic) } finally { if (pendingHandoff == null) handoffAskMic = NO_ASK }
        }
    }

    private suspend fun runHandoff(target: VoiceHandoff.Target, mic: Boolean) {
        run {
            when (target) {
                VoiceHandoff.Target.OFFKAI -> handoffOffkai()
                // With the club room on, the voice room is the room's voice (the plain bar is not shown).
                VoiceHandoff.Target.VOICE -> if (room.enabled) handoffRoom(mic) else { chatRevealTick++; handoffVoice(mic) } // the voice bar is on the chat
                VoiceHandoff.Target.ROOM -> if (room.enabled) handoffRoom(mic)
            }
        }
    }

    private suspend fun handoffOffkai() {
        if (!offkai.enabled) return
        openOffkai()
        offkai.reload() // who speaks now
        if (!offkai.running) return
        if (offkai.canControl && offkai.iAmSpeaker) { speakOrListen(); return }
        val knewMe = offkai.me != null
        offkai.listen()
        // Who I am was not known yet: the room says it (identity) once connected.
        if (!knewMe && offkai.canControl && waitUntil { offkai.phase == OffkaiStore.Phase.CONNECTED } && offkai.iAmSpeaker) speakOrListen()
    }

    private suspend fun speakOrListen() {
        if (micGranted()) { offkai.speak(true); return }
        if (offkai.phase == OffkaiStore.Phase.IDLE) offkai.listen()
        offkai.notice = MIC_REFUSED
    }

    private suspend fun handoffVoice(mic: Boolean) {
        if (!voice.enabled || !voice.canJoin) return
        voice.join()
        if (!mic || !waitUntil { voice.phase == VoiceStore.Phase.CONNECTED }) return
        if (micGranted()) voice.setMic(true) else voice.notice = MIC_REFUSED
    }

    private suspend fun handoffRoom(mic: Boolean) {
        // The club room's tab (FeatureTabSync); whatever tab was open closes as it is left.
        roomTabTick++
        if (!room.listening) room.changeListening(true)
        val wasIn = room.roomView
        room.enter()
        // Already in the room view (its voice cut off earlier, e.g. continued elsewhere): the voice only.
        if (wasIn && !voice.inRoom && voice.canJoin) voice.join()
        if (!mic || !waitUntil { voice.phase == VoiceStore.Phase.CONNECTED }) return
        if (micGranted()) room.setMic(true) else room.notice = MIC_REFUSED
    }

    private suspend fun micGranted(): Boolean {
        if (voice.hasMicPermission) return true
        val ask = handoffAskMic
        return withTimeoutOrNull(60_000) {
            suspendCancellableCoroutine { c -> ask { ok -> if (c.isActive) c.resume(ok) } }
        } ?: false
    }

    /** Polls (the stores are Compose state, not flows) for up to 20 s. */
    private suspend fun waitUntil(ok: () -> Boolean): Boolean {
        repeat(100) { if (ok()) return true; delay(200) }
        return ok()
    }

    /**
     * Jump to a message (from a notification tap): the pager / the wide layout shows the chat ([chatRevealTick]),
     * the list goes there once it holds it (a tap that launched the app comes before the messages) and
     * highlights it ([revealed]) — drikin 2026-11-09「チャットメッセージが来たらチャットを正しく開いて」.
     */
    fun reveal(id: Long) {
        scrollTarget = id
        chatRevealTick++
        // Not in the list after all (older than it holds, or deleted): give up, so the list follows new messages again.
        scope.launch {
            delay(10_000)
            if (scrollTarget == id) scrollTarget = null
        }
    }

    /** The list has scrolled to the message [reveal] asked for: highlight it briefly. */
    fun revealed(id: Long) {
        if (scrollTarget == id) scrollTarget = null
        highlightId = id
        scope.launch {
            delay(1600)
            if (highlightId == id) highlightId = null
        }
    }

    private fun markReadSoon() {
        unreadCount = 0
        readCursor?.let { readCursor = maxOf(it, latestId) }
        if (capabilities?.canMarkRead == false || latestId <= 0) return
        readJob?.cancel()
        readJob = scope.launch {
            delay(800)
            runCatching { api.markRead(latestId) }
        }
    }

    companion object {
        /** How long the stream outlives ON_STOP (see [pause]). */
        const val PAUSE_GRACE_MS = 45_000L
        private const val MIC_REFUSED = "マイクを使えません（設定でマイクを許可してください）"

        /** Same rule as reconcileChat in src/lib/chat-optimistic.ts: a pending row is
         *  replaced only by the same author's stored message with its clientId. */
        fun reconcile(rows: List<ChatRow>, m: ChatMessage): List<ChatRow> {
            fun isTwin(r: ChatRow) = r.message.id < 0 && m.clientId != null && r.message.clientId == m.clientId && m.isAuthor
            if (rows.any { it.message.id == m.id }) {
                return rows.filterNot(::isTwin).map {
                    if (it.message.id == m.id) {
                        // The stream's new message comes with no reactions: keep chips already here (the next resync checks it).
                        val keepOld = m.reactions.isNullOrEmpty() && !it.message.reactions.isNullOrEmpty()
                        it.copy(message = if (keepOld) m.copy(reactions = it.message.reactions, sig = null) else m.copy(reactions = m.reactions ?: it.message.reactions), state = SendState.SENT)
                    } else it
                }
            }
            val i = rows.indexOfFirst(::isTwin)
            if (i >= 0) return rows.toMutableList().also { it[i] = it[i].copy(message = m, state = SendState.SENT) }
            return rows + ChatRow(m)
        }

        fun toggled(list: List<Reaction>, emoji: String): List<Reaction> {
            val i = list.indexOfFirst { it.emoji == emoji }
            if (i < 0) return list + Reaction(emoji, 1, mine = true)
            val r = list[i]
            val next = if (r.mine) r.copy(count = r.count - 1, mine = false) else r.copy(count = r.count + 1, mine = true)
            return list.toMutableList().also { if (next.count <= 0) it.removeAt(i) else it[i] = next }
        }
    }
}

/** The message calls 🐶 Beagle (@ビーグル, not inside a longer word). */
private val ASKS_BEAGLE = Regex("@ビーグル(?![\\p{L}\\p{N}])")
fun asksBeagle(body: String): Boolean = ASKS_BEAGLE.containsMatchIn(body)
