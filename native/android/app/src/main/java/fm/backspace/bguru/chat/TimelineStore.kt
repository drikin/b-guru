package fm.backspace.bguru.chat

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The timeline: root posts by latest activity, like the iOS / Mac apps
 *  (native/shared/TimelineStore.swift). Not streamed: refreshed on appear, on
 *  pull, when the app comes back and every minute while on screen. */
class TimelineStore(
    val api: ApiClient,
    /** The operations' calls (tests: a fake that fails). */
    private val ops: PostOpsApi = api,
    dispatcher: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.Main.immediate,
    /** The first page (all clubs) on disk, shown at launch before the network answers (AccountCache). null: none. */
    private val cacheFile: java.io.File? = null,
) {
    /** What the server allows (set by the screen): e.g. the idempotent bookmark. */
    var capabilities by mutableStateOf<Capabilities?>(null)
    var posts by mutableStateOf<List<Post>>(emptyList()); private set
    var hasLoaded by mutableStateOf(false); private set
    var loadingMore by mutableStateOf(false); private set
    var failed by mutableStateOf(false); private set
    var clubs by mutableStateOf<Map<String, String>>(emptyMap()); private set
    /** Members' names, lower-cased: which @mentions are marked in posts the server sent without `display`
     *  (TimelineRules) — the members met so far (MemberSearch); the whole list is never sent (2026-12-07). */
    val memberNames: Set<String> get() = MemberSearch.knownNames
    /** The operation dialog on screen (edit, delete, picker…), drawn over the list and the thread. */
    var dialog by mutableStateOf<PostDialog?>(null)
    /** A short message at the bottom (Snackbar); `undo` = 「タップで取り消し」. */
    var toast by mutableStateOf<PostToast?>(null)
    /** Demo only: open the long-press menu of this post at launch. */
    var demoMenu by mutableStateOf<Long?>(null)
    /** Set by a "reply to your post" notification: show the timeline and open this thread. */
    var openThread by mutableStateOf<Long?>(null)
    /** A thread is open over the list: a sideways swipe does not switch tabs there (back is the
     *  system's edge gesture) — drikin 2026-11-21 「二階層以下にいるときは戻るを優先」. Set by TimelineScreen. */
    var threadShown by mutableStateOf(false)

    private var nextCursor: String? = null

    /** The club the list shows (null = all). リュー 2026-11-09「タイムラインからさらに左側にスワイプすると
     *  部活一覧が出るようにしても良いかも」→ オーナー「全アプリに作る」: the club list page picks it. */
    val clubFilter: String? get() = clubFilterState
    private var clubFilterState by mutableStateOf<String?>(null)
    /** Bumped by every change of [clubFilter]: a page fetched for an older one is dropped (A → B → A too). */
    private var filterGen = 0
    /** The clubs this member hides (部活の表示), left out of the club list. */
    var hiddenClubKeys by mutableStateOf<Set<String>>(emptySet()); private set
    /** The clubs the club list offers: the server's order, without the hidden ones. */
    val visibleClubs: List<Pair<String, String>> get() = ClubFilterRules.visible(clubs, hiddenClubKeys)
    val clubFilterName: String? get() = clubFilter?.let { clubs[it] ?: it }
    /** 部活一覧の自分の順番（サーバに保存、全端末で同じ）。[] = まだ並べていない（オーナー 2026-11-09）。 */
    var clubOrder by mutableStateOf<List<String>>(emptyList()); private set
    /** 部活ごとの未読数（他人の未読の親投稿。返信は数えない）。0 の部活は入っていない。 */
    var clubUnread by mutableStateOf<Map<String, Int>>(emptyMap()); private set
    /** 「自分の順番」・「未読順」。端末ごと（App が SharedPreferences に保存）、既定は自分の順番。 */
    var clubSort by mutableStateOf(ClubSort.CUSTOM); private set
    /** Saves [clubSort] (App: SharedPreferences). */
    var onClubSortChanged: (ClubSort) -> Unit = {}
    var clubOrderError by mutableStateOf<String?>(null); private set
    var clubOrderSaving by mutableStateOf(false); private set
    /** The server counts unread per club (older servers: no counts, no 「未読順」). */
    val canClubUnread: Boolean get() = demo || capabilities?.clubUnreadPath != null
    /** 「既読にする」 (one club / all): only on servers that take it. */
    val canClubRead: Boolean get() = demo || capabilities?.clubReadPath != null
    /** Bumped by every change made here (read on screen, 既読にする): counts fetched before it are dropped. */
    private var unreadGen = 0
    /** Counts were read while posts seen here were not sent yet: read them again once they are. */
    private var reloadUnreadAfterRead = false
    private var readInFlight = false
    /** Demo only: some counts so the badges show (雑談 above 99); 既読にする changes them. */
    private var demoClubUnread = mapOf("pet" to 3, "apple" to 12, "chat" to 120)
    /** The server keeps this member's order (older servers: no 「並べ替え」). */
    val canClubOrder: Boolean get() = demo || capabilities?.clubOrderPath != null
    /** The clubs as the list shows them: 自分の順番 or 未読順, without the hidden ones. */
    val sortedClubs: List<Pair<String, String>> get() =
        ClubFilterRules.sorted(visibleClubs, clubOrder, clubUnread, if (canClubUnread) clubSort else ClubSort.CUSTOM)
    /** 「すべての部活」: the unread of the clubs the list shows. */
    val clubUnreadTotal: Int get() = ClubFilterRules.total(visibleClubs, clubUnread)
    private var demoClubOrder = listOf("apple")
    /** The timeline's GET (tests: a fake that answers when told). */
    private var fetchPosts: suspend (cursor: String?, club: String?) -> PostListResponse = { c, k -> api.posts(c, club = k) }
    private var clock: () -> Long = { android.os.SystemClock.elapsedRealtime() }
    private var warm: (List<String>) -> Unit = { PostMarkdown.warm(it) }
    /** Demo only: every post, while one club is shown. */
    private var demoAllPosts: List<Post>? = null
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val pendingRead = mutableSetOf<Long>()
    private var readJob: Job? = null
    var demo = false
    /** What is on disk now (an unchanged first page — a 304 — is not written again). */
    private var savedFirstPage: List<Post>? = null

    init {
        MemberSearch.api = api
        cacheFile?.let { f ->
            scope.launch {
                val cached = withContext(Dispatchers.IO) {
                    runCatching { if (f.exists()) ApiJson.decodeFromString<PostListResponse>(f.readText()) else null }.getOrNull()
                } ?: return@launch
                savedFirstPage = cached.posts
                // Only while nothing better is there: no answer yet, all clubs. hasLoaded stays false (the screen
                // still refreshes at once); nextCursor stays null until that answer (no 「もっと」 from a stale page).
                if (posts.isEmpty() && !hasLoaded && !demo && clubFilter == null) posts = cached.posts
            }
        }
    }

    /** The first page of all clubs, as the server just gave it. */
    private fun saveFirstPage(list: List<Post>) {
        val f = cacheFile ?: return
        if (demo || list == savedFirstPage) return
        savedFirstPage = list
        scope.launch {
            withContext(Dispatchers.IO) {
                runCatching { AccountCache.write(f, ApiJson.encodeToString(PostListResponse.serializer(), PostListResponse(list))) }
            }
        }
    }

    val unreadCount get() = posts.count { it.unread == true }

    fun clubName(key: String?): String? = key?.takeIf { it != "__unset__" }?.let { clubs[it] }

    suspend fun refresh() {
        if (demo) return
        lastRefreshAt = clock() // tried (failures wait a minute too)
        if (clubs.isEmpty()) runCatching { clubs = api.clubs().associate { it.key to it.name } }
        val gen = filterGen
        try {
            val r = fetchPosts(null, clubFilter)
            // The club was changed while this page was on its way: that change fetches its own.
            if (gen != filterGen) return
            // Unchanged posts keep their instance (their rows skip recomposition), and an
            // unchanged list is not even assigned (posts uses structural equality).
            val old = posts.associateBy { it.id }
            withContext(Dispatchers.Default) { warm(r.posts.map { it.text }) }
            if (gen != filterGen) return
            posts = r.posts.map { p ->
                val q = if (p.id in pendingRead) p.copy(unread = false) else p
                old[q.id]?.takeIf { it == q } ?: q
            }
            nextCursor = r.nextCursor
            failed = false
            if (clubFilter == null) saveFirstPage(r.posts)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            if (gen != filterGen) return
            failed = posts.isEmpty()
        }
        hasLoaded = true
    }

    /** Show only [key]'s posts (null: all). The list starts again from the first page. */
    fun setClubFilter(key: String?) {
        if (key == clubFilter) return
        clubFilterState = key
        filterGen++
        nextCursor = null
        loadingMore = false
        failed = false
        refreshClubUnreadAsync()
        if (demo) {
            if (demoAllPosts == null) demoAllPosts = posts
            posts = ClubFilterRules.demoPosts(demoAllPosts ?: emptyList(), key)
            if (key == null) demoAllPosts = null
            return
        }
        posts = emptyList()
        hasLoaded = false
        refreshAsync()
    }

    private var clubOrderLoaded = false

    /** The hidden clubs (for the club list) and, the first time, the order; kept as they were when they cannot be read. */
    suspend fun loadHiddenClubKeys() {
        if (clubs.isEmpty()) loadClubs()
        if (!clubOrderLoaded) loadClubOrder()
        if (demo) { applyHiddenClubKeys(demoHidden); return }
        val path = capabilities?.clubVisibilityPath ?: return
        try { applyHiddenClubKeys(ops.hiddenClubs(path)) } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
        }
    }

    fun setClubSortMode(mode: ClubSort) {
        if (mode == clubSort) return
        clubSort = mode
        onClubSortChanged(mode)
    }

    /** The saved mode, read at start (no save back). */
    fun restoreClubSort(mode: ClubSort) { clubSort = mode }

    /** The unread per club (the club page / sheet shown, a pull, a club picked); kept as they were when they cannot be read. */
    suspend fun loadClubUnread() {
        if (demo) { clubUnread = demoClubUnread; return }
        val path = capabilities?.clubUnreadPath ?: return
        // Posts seen here are still on their way: the server's counts do not have them yet.
        if (pendingRead.isNotEmpty() || readInFlight) reloadUnreadAfterRead = true
        val gen = unreadGen
        try {
            val r = ops.clubUnread(path).filter { (k, n) -> k != "__unset__" && n > 0 }
            if (gen != unreadGen) return // read here meanwhile: the next load has it
            if (r != clubUnread) clubUnread = r
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
        }
    }

    fun refreshClubUnreadAsync() { scope.launch { loadClubUnread() } }

    /** 「既読にする」（オーナー 2026-11-09「すべてを既読にする操作が必要。部活単位で既読にもしたい」）: key = one club
     *  ("__unset__" = 未設定), null = all. Shown at once (the counts and the loaded posts), then sent; the counts
     *  are read again after it, whether it worked or not. */
    fun markClubRead(key: String?) {
        unreadGen++
        clubUnread = if (key == null) emptyMap() else clubUnread - key
        fun clear(list: List<Post>) = list.map { p ->
            if ((key == null || (p.club ?: "__unset__") == key) && (p.unread == true || (p.unreadReplies ?: 0) > 0)) p.copy(unread = false, unreadReplies = 0) else p
        }
        posts = clear(posts)
        demoAllPosts = demoAllPosts?.let(::clear)
        if (demo) { demoClubUnread = clubUnread; return }
        val path = capabilities?.clubReadPath ?: return
        scope.launch {
            try { ops.markClubRead(path, key) } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
            }
            loadClubUnread()
        }
    }

    /** This member's order (at start with the hidden clubs, and on a pull). */
    suspend fun loadClubOrder() {
        if (demo) { clubOrder = demoClubOrder; clubOrderLoaded = true; return }
        val path = capabilities?.clubOrderPath ?: return
        if (clubOrderSaving) return // the saved one comes back from the PUT
        try {
            val r = ops.clubOrder(path)
            clubOrderLoaded = true
            if (!clubOrderSaving && r != clubOrder) clubOrder = r
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
        }
    }

    /** 「完了」: the clubs as arranged (the list's keys). Shown at once; put back with the error when the server says no.
     *  Clubs saved before but not in the list now (hidden) keep a place after them. */
    fun saveClubOrder(arranged: List<String>) {
        val before = clubOrder
        val next = ClubFilterRules.orderToSave(arranged, before)
        clubOrderError = null
        if (next == before) return
        clubOrder = next
        if (demo) { demoClubOrder = next; return }
        val path = capabilities?.clubOrderPath ?: return
        clubOrderSaving = true
        scope.launch {
            try {
                clubOrder = ops.setClubOrder(path, next)
            } catch (e: Exception) {
                clubOrder = before
                clubOrderError = PostActions.errorText(e, "順番を保存できませんでした")
            } finally {
                clubOrderSaving = false
            }
        }
    }

    /** A pull on the timeline: the counts and the order too. */
    suspend fun refreshClubs() {
        loadClubUnread()
        loadClubOrder()
    }

    /** A club hidden after it was picked: back to all. */
    private fun applyHiddenClubKeys(h: Set<String>) {
        if (h != hiddenClubKeys) hiddenClubKeys = h
        if (ClubFilterRules.keep(clubFilter, h) != clubFilter) setClubFilter(null)
    }

    fun refreshAsync() { scope.launch { refresh() } }

    /** The clubs (for 部活の選択), once. */
    suspend fun loadClubs() {
        if (clubs.isNotEmpty() || demo) return
        runCatching { clubs = api.clubs().associate { it.key to it.name } }
    }

    /** Demo only: where this Mac serves the sample pictures and sounds. */
    var demoMedia = "http://10.0.2.2:1"; private set

    fun loadMore() {
        val cursor = nextCursor ?: return
        if (loadingMore || demo) return
        loadingMore = true
        val gen = filterGen
        val club = clubFilter
        scope.launch {
            val r = runCatching { fetchPosts(cursor, club) }.getOrNull()
            // Another club was picked meanwhile: its list starts over and owns loadingMore now.
            if (gen != filterGen) return@launch
            if (r != null) {
                withContext(Dispatchers.Default) { warm(r.posts.map { it.text }) }
                if (gen != filterGen) return@launch
                val known = posts.map { it.id }.toSet()
                posts = posts + r.posts.filter { it.id !in known }
                nextCursor = r.nextCursor
            }
            loadingMore = false
        }
    }

    private var lastRefreshAt = 0L
    private val POLL_MS = 60_000L

    private var onScreen = false

    /** While the timeline is on screen (and the app in front): refresh every minute — at
     *  once when [now] (unless it was just fetched), or when the last refresh is already a
     *  minute old. Cancel to stop. */
    suspend fun pollWhileOnScreen(now: Boolean) {
        onScreen = true
        try {
            if (now && hasLoaded && clock() - lastRefreshAt > 15_000L) refresh()
            while (true) {
                val wait = POLL_MS - (clock() - lastRefreshAt)
                if (wait > 0) delay(wait)
                refresh()
                if (demo) return
            }
        } finally {
            onScreen = false
        }
    }

    /** The live stream's "post" event: someone published. On screen, show it now;
     *  off screen, the next time the timeline appears fetches at once. */
    fun postCreated() {
        if (demo) return
        if (onScreen) refreshAsync() else lastRefreshAt = 0L
    }

    /** A post was on screen for a second: read (per post, debounced, batched — like the web). */
    fun sawPost(id: Long) {
        val p = posts.firstOrNull { it.id == id } ?: return
        if (p.unread != true) return
        posts = posts.map { if (it.id == id) it.copy(unread = false) else it }
        // The club list's count follows at once (it counts others' unread root posts).
        val key = ClubFilterRules.unreadKey(p)
        if (key != null && (clubUnread[key] ?: 0) > 0) {
            unreadGen++
            clubUnread = ClubFilterRules.decremented(clubUnread, key)
            if (demo) demoClubUnread = clubUnread
        }
        markRead(listOf(id))
    }

    /** A reply in an open thread was read: one fewer "新着" on its root in the list. */
    fun sawReply(id: Long, root: Long) {
        markRead(listOf(id))
        posts = posts.map { if (it.id == root && (it.unreadReplies ?: 0) > 0) it.copy(unreadReplies = it.unreadReplies!! - 1) else it }
    }

    fun markRead(ids: List<Long>) {
        if (demo) return
        pendingRead += ids
        readJob?.cancel()
        readJob = scope.launch {
            delay(800)
            val batch = pendingRead.toList()
            readInFlight = true
            val ok = try { ops.markPostsRead(batch) } finally { readInFlight = false }
            pendingRead -= batch.toSet()
            // Counts read while these were on their way are behind: read them again (now the server has them).
            if (ok && reloadUnreadAfterRead && pendingRead.isEmpty()) { reloadUnreadAfterRead = false; loadClubUnread() }
        }
    }

    /** Optimistic; the server's counts replace it (with `mine` carried over). */
    fun toggleReaction(postId: Long, emoji: String, inTimeline: Boolean = true) {
        val old = posts.firstOrNull { it.id == postId }?.reactions ?: emptyList()
        if (inTimeline) posts = posts.map { if (it.id == postId) it.copy(reactions = ChatStore.toggled(old, emoji)) else it }
        if (demo) return
        scope.launch {
            try {
                val r = api.togglePostReaction(postId, emoji)
                posts = posts.map { if (it.id == postId) it.copy(reactions = merge(r, it.reactions ?: emptyList(), emoji)) else it }
            } catch (_: ApiError) {
                posts = posts.map { if (it.id == postId) it.copy(reactions = old) else it }
            }
        }
    }


    // MARK: 段階 3 — operations (docs/timeline-spec.md §10–§11)

    /** Every screen showing posts (the list here, an open thread) hears each change. */
    private val listeners = mutableListOf<(Long, (Post) -> Post?) -> Unit>()

    fun listen(f: (Long, (Post) -> Post?) -> Unit): () -> Unit { listeners += f; return { listeners -= f } }

    /** Change one post wherever it is shown; `f` returning null removes it. */
    fun patch(id: Long, f: (Post) -> Post?) {
        posts = posts.mapNotNull { if (it.id == id) f(it) else it }
        listeners.toList().forEach { it(id, f) }
    }

    /** The same change to every post by one author (☆ is about the person). */
    private fun patchAuthor(authorId: String, f: (Post) -> Post) {
        posts = posts.map { if (it.authorId == authorId) f(it) else it }
        listeners.toList().forEach { l -> l(-1L) { p -> if (p.authorId == authorId) f(p) else p } }
    }

    private fun fail(e: Throwable, fallback: String = "処理に失敗しました") { toast = PostToast(PostActions.errorText(e, fallback)) }

    /** 🔖: painted at once; the toast offers to undo for 5 seconds. */
    fun toggleBookmark(post: Post, showToast: Boolean = true) {
        val was = post.bookmarkedByMe == true
        patch(post.id) { it.copy(bookmarkedByMe = !was) }
        if (showToast) toast = PostToast(PostActions.bookmarkToast(!was)) { toggleBookmark(post.copy(bookmarkedByMe = !was), showToast = false) }
        if (demo) return
        scope.launch {
            try {
                val now = if (capabilities?.bookmarksSet == true) ops.setBookmark(post.id, !was) else ops.toggleBookmark(post.id)
                if (now == was) patch(post.id) { it.copy(bookmarkedByMe = now) }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                patch(post.id) { it.copy(bookmarkedByMe = was) }
                fail(e)
            }
        }
    }

    /** ☆ the post's author (every post of theirs on screen follows). */
    fun toggleFavorite(post: Post, showToast: Boolean = true) {
        val user = post.authorId ?: return
        val was = post.favoriteByMe == true
        val name = post.authorName ?: ""
        patchAuthor(user) { it.copy(favoriteByMe = !was) }
        if (showToast) toast = PostToast(PostActions.favoriteToast(name, !was)) { toggleFavorite(post.copy(favoriteByMe = !was), showToast = false) }
        if (demo) return
        scope.launch {
            try {
                ops.setFavorite(user, !was)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                patchAuthor(user) { it.copy(favoriteByMe = was) }
                fail(e)
            }
        }
    }

    /** 📌 my root post for 24 hours (one per person: a new pin replaces the old one). */
    fun togglePin(post: Post) {
        val was = PostActions.isPinned(post)
        fun apply(now: Boolean) {
            val at = if (now) java.time.Instant.now().toString() else null
            if (now) posts.filter { it.isAuthor && it.pinnedAt != null && it.id != post.id }.forEach { o -> patch(o.id) { it.copy(pinnedAt = null) } }
            patch(post.id) { it.copy(pinnedAt = at) }
            pinned = if (now) listOf(post.copy(pinnedAt = at)) + pinned.filterNot { it.isAuthor || it.id == post.id } else pinned.filterNot { it.id == post.id }
        }
        if (demo) { apply(!was); return }
        scope.launch {
            try { apply(ops.togglePin(post.id)) } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                fail(e)
            }
        }
    }

    /** The confirmed delete. Returns null when done, or the server's words (shown in the dialog). */
    suspend fun delete(post: Post): String? {
        if (!demo) {
            try { api.deletePost(post.id) } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                return PostActions.errorText(e, "削除に失敗しました")
            }
        }
        patch(post.id) { null }
        pinned = pinned.filterNot { it.id == post.id }
        post.parentId?.let { root -> patch(root) { it.copy(replyCount = (it.replyCount - 1).coerceAtLeast(0), latestReplies = it.latestReplies?.filterNot { r -> r.id == post.id }) } }
        return null
    }

    /** After an edit was saved (PostDraft.saveEdit). */
    fun didEdit(post: Post) {
        PostMarkdown.warm(listOf(post.text))
        // A thread's root has no latestReplies (it has the replies themselves): the list keeps its own.
        patch(post.id) { post.copy(latestReplies = it.latestReplies) }
        // An edited reply shown under its post.
        post.parentId?.let { root ->
            patch(root) { r ->
                r.copy(latestReplies = r.latestReplies?.map {
                    if (it.id == post.id) LatestReply.of(post) else it
                })
            }
        }
    }

    /** 部活の付け替え (my root post). key null = 「ラベルなし」. */
    fun setClub(post: Post, key: String?) {
        val old = post.club
        patch(post.id) { it.copy(club = key, clubManual = true, display = null) } // the label is worked out here again
        if (demo) return
        scope.launch {
            try {
                val now = ops.setClub(post.id, key)
                patch(post.id) { it.copy(club = now) }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                patch(post.id) { it.copy(club = old, display = post.display) }
                fail(e)
            }
        }
    }

    /** Vote (or move my vote). Shown at once; the server's counts replace it. */
    fun vote(post: Post, optionId: Long) {
        val poll = post.poll ?: return
        if (PollRules.isClosed(poll) || poll.myVote == optionId) return
        patch(post.id) { it.copy(poll = it.poll?.let { p -> PollRules.voted(p, optionId) }) }
        if (demo) return
        scope.launch {
            try {
                ops.vote(post.id, optionId)?.let { p -> patch(post.id) { it.copy(poll = p) } }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                patch(post.id) { it.copy(poll = poll) }
                fail(e, "投票できませんでした")
            }
        }
    }

    /** 「投票した人」 of my own poll. The demo makes names up from the counts. */
    suspend fun pollVoters(post: Post): List<PollVoterGroup> {
        val poll = post.poll ?: return emptyList()
        if (!demo) return api.pollVoters(post.id)
        val names = listOf("mazzo", "takuto", "coban", "りとる", "NORIO TAKAHASHI")
        var n = 0
        return poll.options.map { o ->
            PollVoterGroup(o.id, o.label, List(o.votes) { PollVoterGroup.Voter("demo$n", names[n++ % names.size]) })
        }
    }

    /** 「回答を編集」: null when saved, or the words to show in the dialog. */
    suspend fun editPoll(post: Post, options: List<PollRules.EditOption>): String? {
        val poll = post.poll ?: return "投稿が見つかりません"
        PollRules.validateEdit(poll, options)?.let { return it }
        val rows = options.filter { it.label.isNotBlank() }.map { it.id to it.label.trim() }
        val updated = if (demo) {
            val byId = poll.options.associateBy { it.id }
            var next = (poll.options.maxOfOrNull { it.id } ?: 0L) + 1
            poll.copy(options = rows.map { (id, label) -> byId[id]?.copy(label = label) ?: PostPoll.Option(next++, label) })
        } else {
            try { api.editPoll(post.id, rows) } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                return PostActions.errorText(e, "保存できませんでした")
            }
        }
        if (updated != null) patch(post.id) { it.copy(poll = updated) }
        return null
    }

    /** A reaction from the picker on a post shown anywhere (the list or a thread). */
    fun react(post: Post, emoji: String) {
        val old = post.reactions ?: emptyList()
        val inTimeline = posts.any { it.id == post.id }
        patch(post.id) { it.copy(reactions = ChatStore.toggled(it.reactions ?: emptyList(), emoji)) }
        if (demo) return
        scope.launch {
            try {
                val r = ops.togglePostReaction(post.id, emoji)
                patch(post.id) { it.copy(reactions = merge(r, it.reactions ?: emptyList(), emoji)) }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                patch(post.id) { it.copy(reactions = old) }
                if (!inTimeline) fail(e)
            }
        }
    }

    // MARK: lists (ピン留め / ブックマーク / お気に入りの人)

    var pinned by mutableStateOf<List<Post>>(emptyList()); private set
    var listPosts by mutableStateOf<List<Post>?>(null); private set
    var listFailed by mutableStateOf<String?>(null); private set

    /** filter: "pinned" | "bm" | "fav". */
    /** 部活の表示: the clubs this member hides ("__unset__" = 未設定); null while loading. */
    var hiddenClubs by mutableStateOf<Set<String>?>(null); private set
    var clubVisibilityError by mutableStateOf<String?>(null); private set
    private var clubVisibilityChanged = false
    /** The demo starts with 機能改善 hidden (and saves nothing). */
    private var demoHidden = setOf("improve")

    /** The rows of 部活の表示: the clubs, then 未設定. */
    fun clubVisibilityRows(): kotlin.collections.List<Pair<String, String>> = clubs.toList() + ("__unset__" to "未設定")

    fun loadHiddenClubs() {
        hiddenClubs = null
        clubVisibilityError = null
        clubVisibilityChanged = false
        if (demo) { hiddenClubs = demoHidden; return }
        val path = capabilities?.clubVisibilityPath ?: return
        scope.launch {
            if (clubs.isEmpty()) loadClubs()
            try { hiddenClubs = ops.hiddenClubs(path).also { applyHiddenClubKeys(it) } } catch (e: Exception) { clubVisibilityError = PostActions.errorText(e, "読み込めませんでした") }
        }
    }

    /** Shown at once; put back with the error when the server says no. */
    fun setClubHidden(key: String, hidden: Boolean) {
        val before = hiddenClubs ?: return
        hiddenClubs = if (hidden) before + key else before - key
        clubVisibilityError = null
        if (demo) { demoHidden = hiddenClubs!!; return }
        val path = capabilities?.clubVisibilityPath ?: return
        scope.launch {
            try {
                ops.setClubHidden(path, key, hidden)
                clubVisibilityChanged = true
            } catch (e: Exception) {
                hiddenClubs = before
                clubVisibilityError = PostActions.errorText(e, "保存できませんでした")
            }
        }
    }

    /** 全部 ON・全部 OFF（2026-11-08 オーナー）。すぐ見た目を変え、だめなら戻す。 */
    var clubVisibilityBusy by mutableStateOf(false); private set
    fun setAllClubsHidden(hidden: Boolean) {
        val before = hiddenClubs ?: return
        hiddenClubs = if (hidden) clubVisibilityRows().map { it.first }.toSet() else emptySet()
        clubVisibilityError = null
        if (demo) { demoHidden = hiddenClubs!!; return }
        val path = capabilities?.clubVisibilityPath ?: return
        clubVisibilityBusy = true
        scope.launch {
            try {
                hiddenClubs = ops.setAllClubsHidden(path, hidden)
                clubVisibilityChanged = true
            } catch (e: Exception) {
                hiddenClubs = before
                clubVisibilityError = PostActions.errorText(e, "保存できませんでした")
            } finally {
                clubVisibilityBusy = false
            }
        }
    }

    /** NG ワード: this member's words (the server's form); null while loading. */
    var mutedWords by mutableStateOf<kotlin.collections.List<String>?>(null); private set
    var mutedWordsMax by mutableStateOf(50); private set
    var mutedWordsMaxLength by mutableStateOf(40); private set
    var mutedWordsError by mutableStateOf<String?>(null); private set
    var mutedWordsBusy by mutableStateOf(false); private set
    private var mutedWordsChanged = false
    /** The demo starts with one word (and saves nothing). */
    private var demoMuted = listOf("ネタバレ")

    fun loadMutedWords() {
        mutedWords = null
        mutedUsers = emptyList()
        mutedWordsError = null
        blockError = null
        mutedWordsChanged = false
        if (demo) { mutedWords = demoMuted; mutedUsers = demoMutedUsers; return }
        val path = capabilities?.mutedWordsPath ?: return
        scope.launch {
            try {
                val r = ops.mutedWords(path)
                mutedWordsMax = r.max; mutedWordsMaxLength = r.maxLength; mutedWords = r.words; mutedUsers = r.users; blockedUsers = r.blocked
            } catch (e: Exception) { mutedWordsError = PostActions.errorText(e, "読み込めませんでした") }
        }
    }

    /** Adds a word; true when saved (the field is cleared). */
    suspend fun addMutedWord(raw: String): Boolean {
        val w = raw.trim()
        val now = mutedWords ?: return false
        if (w.isEmpty()) return false
        return saveMutedWords(now + w)
    }

    fun removeMutedWord(w: String) {
        val now = mutedWords ?: return
        scope.launch { saveMutedWords(now - w) }
    }

    private suspend fun saveMutedWords(next: kotlin.collections.List<String>): Boolean {
        mutedWordsError = null
        if (demo) {
            demoMuted = next.map { java.text.Normalizer.normalize(it, java.text.Normalizer.Form.NFKC).lowercase().trim() }.filter { it.isNotEmpty() }.distinct()
            mutedWords = demoMuted
            return true
        }
        val path = capabilities?.mutedWordsPath ?: return false
        mutedWordsBusy = true
        return try {
            mutedWords = ops.setMutedWords(path, next)
            mutedWordsChanged = true
            true
        } catch (e: Exception) {
            mutedWordsError = PostActions.errorText(e, "保存できませんでした")
            false
        } finally {
            mutedWordsBusy = false
        }
    }

    /** 人のミュート（2026-11-25）: ミュートした人（muted-words の GET の users。古いサーバは空）。 */
    var mutedUsers by mutableStateOf<kotlin.collections.List<MutedUser>>(emptyList()); private set
    private var demoMutedUsers = emptyList<MutedUser>()
    /** ボタンを出せるか: サーバが `muted_users` を言うときだけ（アプリの鍵）。 */
    val canMuteUsers get() = demo || capabilities?.mutedUsersPath != null

    /** プロフィールの 🔇: ミュートする・外す。返るのは今の状態（null = できなかった、[mutedWordsError] に理由）。
     *  変わったらタイムラインを読み直す（サーバがその人の投稿・返信を外して返す）。 */
    suspend fun setUserMuted(userId: String, muted: Boolean, name: String = "", avatar: String? = null): Boolean? {
        mutedWordsError = null
        if (demo) {
            demoMutedUsers = if (muted) (demoMutedUsers.filter { it.userId != userId } + MutedUser(userId, name, avatar)) else demoMutedUsers.filter { it.userId != userId }
            mutedUsers = demoMutedUsers
            return muted
        }
        val path = capabilities?.mutedUsersPath ?: return null
        mutedWordsBusy = true
        return try {
            val now = ops.setUserMuted(path, userId, muted)
            mutedUsers = if (now) mutedUsers else mutedUsers.filter { it.userId != userId }
            refreshAsync()
            now
        } catch (e: Exception) {
            mutedWordsError = PostActions.errorText(e, "保存できませんでした")
            null
        } finally {
            mutedWordsBusy = false
        }
    }

    /** 「NG ワード・ミュート・ブロック」の一覧の「外す」: タイムラインは閉じたときに読み直す。 */
    fun unmuteUser(u: MutedUser) {
        scope.launch {
            mutedWordsError = null
            if (demo) { demoMutedUsers = demoMutedUsers.filter { it.userId != u.userId }; mutedUsers = demoMutedUsers; return@launch }
            val path = capabilities?.mutedUsersPath ?: return@launch
            mutedWordsBusy = true
            try {
                if (!ops.setUserMuted(path, u.userId, false)) {
                    mutedUsers = mutedUsers.filter { it.userId != u.userId }
                    mutedWordsChanged = true
                }
            } catch (e: Exception) {
                mutedWordsError = PostActions.errorText(e, "外せませんでした")
            } finally {
                mutedWordsBusy = false
            }
        }
    }

    // MARK: ⚑ 通報・⃠ ブロック（ReportBlock.kt）

    /** 開いている窓（通報・ブロックの確認）。どの画面からも開く。 */
    var reporting by mutableStateOf<ReportDraft?>(null)
    var blocking by mutableStateOf<MutedUser?>(null); private set
    /** ブロックした人（muted-words の GET の blocked）。 */
    var blockedUsers by mutableStateOf<kotlin.collections.List<MutedUser>>(emptyList()); private set
    var blockBusy by mutableStateOf(false); private set
    var blockError by mutableStateOf<String?>(null); private set
    /** 最後に変えたこと（開いているプロフィールが従う）。 */
    var blockChange by mutableStateOf<BlockChange?>(null); private set
    /** チャットと DM も従う（Session が ChatStore.blockChanged につなぐ）。 */
    var onBlockChanged: (user: MutedUser, blocked: Boolean) -> Unit = { _, _ -> }

    fun openReport(t: ReportTarget) { reporting = ReportDraft(t) }
    fun askBlock(u: MutedUser?) { blockError = null; blocking = u }

    fun sendReport(d: ReportDraft) {
        val reason = d.reason ?: return
        if (d.busy || d.sent) return
        if (demo) { d.sent = true; return }
        val path = capabilities?.reportsPath ?: return
        d.busy = true
        d.error = null
        scope.launch {
            try {
                ops.report(path, ReportBlockRules.body(d.target, reason, d.detail))
                d.sent = true
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                d.error = ReportBlockRules.errorText(e, "通報を送れませんでした")
                if (reporting !== d) toast = PostToast(d.error!!) // 送信中に閉じた
            } finally {
                d.busy = false
            }
        }
    }

    /** ブロックする（確認の「ブロックする」）・外す（プロフィール・一覧）。変わったら出ているものをすぐ外し、読み直す。 */
    fun setBlocked(u: MutedUser, blocked: Boolean) {
        if (blockBusy) return
        blockError = null
        if (demo) { blockApplied(u, blocked); return }
        val path = capabilities?.blocksPath ?: return
        blockBusy = true
        scope.launch {
            try {
                blockApplied(u, ops.setUserBlocked(path, u.userId, blocked))
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                blockError = ReportBlockRules.errorText(e, if (blocked) "ブロックできませんでした" else "外せませんでした")
            } finally {
                blockBusy = false
            }
        }
    }

    private fun blockApplied(u: MutedUser, blocked: Boolean) {
        blocking = null
        blockedUsers = blockedUsers.filter { it.userId != u.userId } + (if (blocked) listOf(u) else emptyList())
        if (blocked) {
            posts = ReportBlockRules.posts(posts, u.userId)
            pinned = ReportBlockRules.posts(pinned, u.userId)
            demoAllPosts = demoAllPosts?.let { ReportBlockRules.posts(it, u.userId) }
            listeners.toList().forEach { l -> l(-1L) { p -> p.takeIf { it.authorId != u.userId } } }
            // 次の起動で出ないように。投稿の下の返信には投稿者の番号が無いので、次に読み直すまで控えに入れない。
            savedFirstPage?.let { saveFirstPage(ReportBlockRules.posts(it, u.userId).map { p -> p.copy(latestReplies = null) }) }
        }
        blockChange = BlockChange(u.userId, blocked)
        // 途中の読み込みは変える前のもの: 捨てて、読み直す。
        filterGen++
        loadingMore = false
        if (!demo) refreshAsync()
        onBlockChanged(u, blocked)
    }

    fun closeMutedWords() {
        dialog = null
        if (mutedWordsChanged) { mutedWordsChanged = false; refreshAsync() }
    }

    /** Closed: the timeline follows the new setting. */
    fun closeClubVisibility() {
        dialog = null
        // The club list follows (a picked club that is now hidden goes back to all, which fetches anew).
        val before = clubFilter
        hiddenClubs?.let { applyHiddenClubKeys(it) }
        if (clubVisibilityChanged) { clubVisibilityChanged = false; if (clubFilter == before) refreshAsync() }
    }

    fun loadList(filter: String) {
        listPosts = null
        listFailed = null
        if (demo) {
            listPosts = when (filter) {
                "pinned" -> posts.filter { PostActions.isPinned(it) }
                "bm" -> posts.filter { it.bookmarkedByMe == true }
                else -> posts.filter { it.favoriteByMe == true }
            }
            return
        }
        scope.launch {
            try {
                val r = api.postsWhere(filter).posts
                withContext(Dispatchers.Default) { PostMarkdown.warm(r.map { it.text }) }
                listPosts = r
                if (filter == "pinned") pinned = r
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                listFailed = PostActions.errorText(e, "読み込めませんでした")
                listPosts = emptyList()
            }
        }
    }

    init {
        // The open list follows every change (an unpin, an edit, a delete).
        listeners += { id, f -> listPosts = listPosts?.mapNotNull { if (it.id == id || id == -1L) f(it) else it } }
    }

    /** After posting or replying: show it at once (the next refresh confirms it). */
    /** A thread was read: its post in the list shows those replies. */
    fun sawThread(id: Long, replies: List<Post>) {
        val latest = replies.takeLast(LatestReply.SHOWN).map(LatestReply::of)
        if (posts.any { it.id == id && it.latestReplies != null && it.latestReplies != latest })
            posts = posts.map { if (it.id == id) it.copy(latestReplies = latest) else it }
    }

    /** うなる ([whisper]): counts and shows, but the thread stays where it is (the web's). */
    fun didPublish(post: Post, whisper: Boolean = false) {
        if (post.parentId == null) {
            posts = listOf(post) + posts.filterNot { it.id == post.id }
        } else {
            val root = posts.firstOrNull { it.id == post.parentId } ?: return
            if (whisper) {
                posts = posts.map { if (it.id == root.id) it.copy(replyCount = it.replyCount + 1, latestReplies = it.latestReplies?.let { l -> LatestReply.adding(l, post) }) else it }
                return
            }
            posts = listOf(root.copy(replyCount = root.replyCount + 1, lastActivityAt = post.createdAt, latestReplies = root.latestReplies?.let { LatestReply.adding(it, post) })) + posts.filterNot { it.id == root.id }
        }
    }

    fun stop() = scope.cancel()

    /** Tests only: start from these posts. */
    internal fun testPosts(list: List<Post>) { posts = list; hasLoaded = true }
    internal fun testClubs(c: Map<String, String>) { clubs = c }
    internal fun testHiddenClubKeys(h: Set<String>) = applyHiddenClubKeys(h)
    /** Tests only: the timeline's GET is [fetch], no clock, no members' fetch. */
    internal fun testFetch(fetch: suspend (cursor: String?, club: String?) -> PostListResponse) {
        fetchPosts = fetch; clock = { 0L }; warm = {}
    }

    /** Debug only: sample timeline for offline UI checks. */
    /** Demo only (`--ez demo_overlay true`): a post with a YouTube card on top, for 「📺 みんなで見る」 from the timeline. */
    fun demoAddYouTube() {
        if (!demo) return
        posts = listOf(Post(9003, authorName = "coban", club = "chat", createdAt = java.time.Instant.now().minusSeconds(10).toString(),
            text = "この動画みんなで見たい https://www.youtube.com/watch?v=aqz-KE-bpKQ",
            urlPreview = UrlPreview("https://www.youtube.com/watch?v=aqz-KE-bpKQ", title = "（デモ）YouTube の動画", videoId = "aqz-KE-bpKQ",
                siteName = "YouTube"))) + posts
    }

    fun loadDemo(images: String? = null, jukeboxAudio: String? = null, media: String? = null) {
        demo = true
        val now = java.time.Instant.now()
        MemberSearch.demo = listOf("ビーグル", "mazzo", "NORIO TAKAHASHI", "takuto", "coban", "ポンコツ散財王ドリキン").map { MentionMember(it, it) }
            .also(MemberSearch::remember)
        demoMedia = media ?: "http://10.0.2.2:1"
        val many = if (images == null) emptyList() else (10L..70L).map { i ->
            val n = (i % 5).toInt() + 1
            Post(i, authorName = listOf("mazzo", "takuto", "NORIO TAKAHASHI", "coban")[(i % 4).toInt()],
                text = "写真のテスト $i 枚目まで。スクロールの重さを測るための投稿です https://bsm.backspace.fm",
                images = (1..n).map { k -> "$images/photo${(i + k) % 8}.jpg?p=$i-$k" },
                createdAt = now.minusSeconds(i * 600).toString(), replyCount = (i % 6).toInt(),
                reactions = if (i % 2 == 0L) listOf(Reaction("❤️", 3), Reaction("😂", 1)) else null,
                unread = i % 3 == 0L, unreadReplies = if (i % 6 == 5L) 2 else 0)
        }
        val anniversary = if (jukeboxAudio == null) emptyList() else listOf(
            Post(9002, authorName = "ジュークボックス", createdAt = now.minusSeconds(30).toString(), audioUrl = jukeboxAudio, replyCount = 3,
                text = "📅 7 年前の今日の backspace.fm\n#313:Galaxy ＆ 樋口監督ドヤ vs. GoPro 8ドヤ（デモ）"))
        posts = anniversary + demoParity(now, media) + listOf(Post(9001, authorName = "ビーグル", club = "chat", createdAt = now.minusSeconds(60).toString(), text = DEMO_MARKDOWN)) + many + listOf(
            Post(4, authorName = "NORIO TAKAHASHI", text = "https://share.google/BM8clX7MsYzuIrrCf", createdAt = now.minusSeconds(120).toString(), club = "car",
                urlPreview = UrlPreview("https://www.webcg.net/articles/-/50000", title = "ポルシェが未来のミドシップスーパースポーツカー「ミッションS」を発表 【ニュース】 - webCG",
                    description = "ポルシェは未来のミドシップスーパースポーツカーのコンセプトを発表した。",
                    image = "https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png", siteName = "webCG")),
            Post(3, authorName = "mazzo", replyCount = 4, latestReplies = listOf(
                LatestReply(301, "ポンコツ散財王ドリキン", null, "この顔は完全にごはん待ちですね。うちのも毎朝この顔で起こしに来ます。写真もっと見たいです"),
                LatestReply(302, "takuto", null, "かわいい！")), text = "うちの犬が今朝こんな顔してました 🐶 https://bsm.backspace.fm",
                images = listOf("/api/media/demo-1.jpg"), createdAt = now.minusSeconds(300).toString(), club = "pet",
                reactions = listOf(Reaction("❤️", 3, mine = true)), unread = true, unreadReplies = 2),
            Post(2, authorName = "NORIO TAKAHASHI", text = "@ドリキン Android 版入れました。通知もちゃんと来ます",
                images = listOf("/api/media/a.jpg", "/api/media/b.jpg", "/api/media/c.jpg"), createdAt = now.minusSeconds(7200).toString(), club = "apple"),
            Post(1, authorName = "ドリキン", isAuthor = true, replyCount = 12, text = "ビーグルのアプリにタイムラインを追加しています",
                createdAt = now.minusSeconds(7200).toString(), club = "improve"),
        )
        // Every demo post has an author id (☆ お気に入り is about the person); mine is "me".
        posts = posts.map { p -> if (p.authorId != null) p else p.copy(authorId = if (p.isAuthor) "me" else p.authorName) }
        clubs = mapOf("pet" to "ペット部", "apple" to "リンゴ部", "improve" to "機能改善")
        hasLoaded = true
    }

    /** Debug only (`--es demo_ops <what>`): posts for the 段階 3 operations at the top — my pinned
     *  post with photos and a sound, a poll I voted in, a closed one, my own poll (editable) — and
     *  one screen opened: menu | menu_other | edit | delete | picker | poll_edit | club | pins |
     *  pins_empty | bookmarks | compose_poll | compose_mention | compose_media | compose_club |
     *  thread | toast | muted | report | block | profile | none. Nothing is sent: every operation is done here (demo). */
    fun demoOps(open: String?) {
        if (!demo) return
        val now = java.time.Instant.now()
        val m = demoMedia
        fun ago(min: Long) = now.minusSeconds(min * 60).toString()
        fun opts(vararg v: Pair<String, Int>): List<PostPoll.Option> {
            val total = v.sumOf { it.second }
            return v.mapIndexed { i, (l, n) -> PostPoll.Option(i + 1L, l, n, if (total > 0) Math.round(n * 100.0 / total).toInt() else 0) }
        }
        val mine = Post(9201, authorId = "me", authorName = "ドリキン", isAuthor = true, club = "improve", clubManual = true,
            pinnedAt = ago(30), createdAt = ago(35), replyCount = 2,
            text = "段階 3 の操作を確かめる投稿です。長押しでメニュー（🔖・チャットに引用・☆・リアクション・📌・✏️・🗑）。@mazzo さんも見てね",
            images = listOf("$m/parity-wide.jpg", "$m/parity-square.jpg"), audioUrl = "$m/parity-voice.m4a",
            reactions = listOf(Reaction("❤️", 2, reactors = listOf("mazzo", "takuto")), Reaction(":drikin:", 1, reactors = listOf("coban"))))
        val voted = Post(9202, authorId = "mazzo", authorName = "mazzo", createdAt = ago(50), bookmarkedByMe = true, favoriteByMe = true, club = "chat",
            text = "次の B-guru オフ会はどこがいい？",
            poll = PostPoll("次の B-guru オフ会はどこがいい？", now.plusSeconds(5 * 3600 + 20 * 60).toString(), totalVotes = 7, voterCount = 7, myVote = 2,
                options = opts("東京" to 3, "大阪" to 2, "オンライン" to 2)))
        val closed = Post(9203, authorId = "takuto", authorName = "takuto", createdAt = ago(60 * 26),
            text = "好きな backspace.fm のコーナーは？",
            poll = PostPoll("好きな backspace.fm のコーナーは？", now.minusSeconds(2 * 3600).toString(), closed = true, totalVotes = 12, voterCount = 12, myVote = 1,
                options = opts("散財" to 6, "ガジェット" to 4, "おたより" to 2)))
        val myPoll = Post(9204, authorId = "me", authorName = "ドリキン", isAuthor = true, createdAt = ago(10), club = "improve",
            text = "アプリの次の機能はどれがほしい？",
            poll = PostPoll("アプリの次の機能はどれがほしい？", now.plusSeconds(24 * 3600 - 600).toString(), editable = true, totalVotes = 3, voterCount = 3,
                options = opts("プロフィール" to 2, "検索" to 0, "下書き" to 0, "通知の設定" to 1)))
        posts = listOf(mine, voted, closed, myPoll) + posts.filterNot { it.id in setOf(9201L, 9202L, 9203L, 9204L) }
        pinned = listOf(mine)
        clubs = clubs + ("chat" to "雑談")
        EmojiCatalog.loadDemo(mapOf("drikin" to "$m/parity-square.jpg", "beagle" to "$m/parity-wide.jpg", "anim" to "$m/parity-anim.gif"))
        when (open) {
            "menu" -> demoMenu = mine.id
            "menu_other" -> demoMenu = voted.id
            "edit" -> dialog = PostDialog.Edit(mine)
            "delete" -> dialog = PostDialog.Delete(mine)
            "picker" -> dialog = PostDialog.Picker(voted)
            "poll_edit" -> dialog = PostDialog.PollEdit(myPoll)
            "poll_voters" -> dialog = PostDialog.PollVoters(myPoll)
            "club" -> dialog = PostDialog.Club(mine)
            "pins" -> dialog = PostDialog.List("pinned")
            "pins_empty" -> { posts = posts.map { it.copy(pinnedAt = null) }; pinned = emptyList(); dialog = PostDialog.List("pinned") }
            "bookmarks" -> dialog = PostDialog.List("bm")
            "clubs" -> dialog = PostDialog.ClubVisibility
            "muted" -> { blockedUsers = listOf(MutedUser("coban", "coban")); dialog = PostDialog.MutedWords }
            "report" -> ReportBlockRules.of(voted)?.let(::openReport)
            "block" -> askBlock(MutedUser("mazzo", "mazzo"))
            "profile" -> dialog = PostDialog.Profile("mazzo", "mazzo", null)
            "compose_poll" -> dialog = PostDialog.Compose("poll")
            "compose_mention" -> dialog = PostDialog.Compose("mention")
            "compose_media" -> dialog = PostDialog.Compose("media")
            "compose_club" -> dialog = PostDialog.Compose("club")
            "thread" -> openThread = mine.id
            "toast" -> toggleBookmark(mine)
        }
    }

    /** Debug only: one post for each of the web's display rules (TimelineDisplay.kt) — a
     *  501-character text, photos 1/2/3/5 (tall and wide), video, sound, GIF, many reactions,
     *  mentions. `media`: where the photos and clips are served from this Mac (orientation-check.sh
     *  makes them: parity-*.jpg / .gif / .mp4 / .m4a); without it they show as empty boxes. */
    private fun demoParity(now: java.time.Instant, media: String?): List<Post> {
        fun at(min: Long) = now.minusSeconds(40 + min * 60).toString()
        val m = media ?: "http://10.0.2.2:1"
        val wide = "$m/parity-wide.jpg"
        val tall = "$m/parity-tall.jpg"
        val square = "$m/parity-square.jpg"
        val long = buildString {
            append("@mazzo さん、@[NORIO TAKAHASHI] さん、@nobody さん（会員でない名前は普通の文字）。\n")
            while (length < 501) append("長い投稿の折りたたみを確かめるための文章です。Web と同じく 500 文字を超えたら先頭 500 文字で切って「続きを読む」を出します。")
        }.take(501)
        val names = listOf("mazzo", "takuto", "NORIO TAKAHASHI", "coban", "ビーグル", "ドリキン", "ぽん", "たろう", "はなこ", "じろう", "さぶろう", "しろう")
        return listOf(
            Post(9101, authorName = "ビーグル", club = "improve", createdAt = at(1), text = long, replyCount = 2,
                reactions = listOf(Reaction("😂", 2, reactors = listOf("mazzo", "coban")), Reaction("❤️", 15, mine = true, reactors = names),
                    Reaction("👍", 15, reactors = names.reversed()), Reaction("🎉", 1, reactors = listOf("takuto")), Reaction("🙏", 3, reactors = names.take(3)))),
            Post(9102, authorName = "mazzo", club = TimelineRules.CLUB_UNSET, createdAt = at(2), text = "横長 1 枚（切り抜かない・最大幅 360）", images = listOf(wide)),
            Post(9103, authorName = "takuto", createdAt = at(3), text = "縦長 1 枚（高さの上限 480）", images = listOf(tall)),
            Post(9104, authorName = "coban", createdAt = at(4), text = "2 枚は 2 列", images = listOf(wide, tall)),
            Post(9105, authorName = "NORIO TAKAHASHI", createdAt = at(5), text = "3 枚は 3 列", images = listOf(tall, wide, square)),
            Post(9106, authorName = "mazzo", createdAt = at(6), text = "5 枚は 3 列 + 2", images = listOf(wide, tall, square, "$m/parity-anim.gif", wide + "?5")),
            Post(9107, authorName = "ビーグル", createdAt = at(7), text = "動画（▶ で再生）", videoUrl = "$m/parity-clip.mp4"),
            Post(9108, authorName = "takuto", createdAt = at(8), text = "音声", audioUrl = "$m/parity-voice.m4a"),
            Post(9109, authorName = "coban", createdAt = at(9), text = "GIF は動く", images = listOf("$m/parity-anim.gif")),
        )
    }

    companion object {
        fun merge(r: PostReactionToggle, previous: List<Reaction>, toggled: String): List<Reaction> = r.reactions.map { x ->
            val prev = previous.firstOrNull { it.emoji == x.emoji }
            Reaction(x.emoji, x.count, mine = if (x.emoji == toggled) r.added else prev?.mine ?: false, reactors = prev?.reactors ?: emptyList())
        }
    }
}

/** Debug only: a post that uses every kind of Markdown the timeline draws. */
private const val DEMO_MARKDOWN = """## 🐾 ビーグル更新情報（10/14〜10/19）

今週は **101 コミット**・追加 **57,704 行**／削除 **2,661 行**。`baseline-prof.txt` は生成ファイルだわん。

---

### ✨ 今週の新機能

- **ボイスルーム（LiveKit）が動き出した** — Web・iPhone・Mac・Android
- **ルーム（部室）** — 詳しくは [仕様](https://bsm.backspace.fm) を見てね
  - 入れ子の項目
1. 番号付き
2. ~~取り消し~~ と *斜体*

> 引用です
> 2 行目

```
let x = 1
```
@ドリキン さん https://bsm.backspace.fm/#/post/1"""
