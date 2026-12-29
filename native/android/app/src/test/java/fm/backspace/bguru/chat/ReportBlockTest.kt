package fm.backspace.bguru.chat

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** ⚑ 通報・⃠ ブロック（オーナー 2026-12-28）: 通報できるもの、送る形、ブロックした人の行の外し方。 */
class ReportBlockTest {
    private val R = ReportBlockRules
    private fun caps(posts: String) = ApiJson.decodeFromString<Capabilities>("""{"features":{"posts":{$posts}}}""")
    private val on = caps(""""blocks":"/api/agent/users/:id/block","reports":"/api/agent/reports","report_reasons":[{"key":"spam","label":"迷惑な宣伝・詐欺"}]""")

    // MARK: capabilities

    @Test fun olderServersOfferNothing() {
        assertEquals("/api/agent/users/:id/block", on.blocksPath)
        assertEquals("/api/agent/reports", on.reportsPath)
        assertEquals(listOf(Capabilities.ReportReason("spam", "迷惑な宣伝・詐欺")), on.reportReasons)
        for (c in listOf(caps(""), caps(""""blocks":null,"reports":null,"report_reasons":[]"""), caps(""""blocks":"https://x/:id","reports":"//x""""))) {
            assertNull(c.blocksPath)
            assertNull(c.reportsPath)
        }
        // 理由が無ければ送れないので出さない。
        assertNull(caps(""""reports":"/api/agent/reports"""").reportsPath)
        assertEquals("/api/agent/users/u%2F1/block", ApiClient.mutedUserPath(on.blocksPath!!, "u/1"))
    }

    // MARK: 何を通報できるか

    @Test fun postMenuEndsWithReportForOthersOnly() {
        val theirs = Post(2, authorId = "u1", authorName = "mazzo", text = "見て")
        fun menu(p: Post, c: Capabilities = on) = PostActions.menu(p, c, chatCanSend = false, hasNetaUrls = false)
        assertEquals(PostActions.Item.REPORT, menu(theirs).last())
        assertEquals(PostActions.Item.REPORT, menu(theirs.copy(parentId = 1)).last())
        assertEquals("⚑ 通報…", PostActions.label(PostActions.Item.REPORT, theirs, false))
        for (p in listOf(theirs.copy(isAuthor = true), theirs.copy(id = -1), theirs.copy(authorName = "ビーグル"), theirs.copy(authorAvatar = "/icon-192.png")))
            assertFalse(PostActions.Item.REPORT in menu(p))
        assertFalse(PostActions.Item.REPORT in menu(theirs, caps("")))
    }

    private fun chat(id: Long, who: String, body: String = "b$id", mine: Boolean = false, to: ChatReplyRef? = null, sig: String? = "s$id") =
        ChatRow(ChatMessage(id, authorId = who, authorName = "name-$who", body = body, isAuthor = mine, replyTo = to, sig = sig))

    @Test fun chatReportsHumanStoredMessagesOnly() {
        val r = chat(5, "u1")
        assertEquals(ReportTarget("chat", 5, "u1", "name-u1", null, "b5"), R.of(r))
        assertNull(R.of(chat(5, "me", mine = true)))
        assertNull(R.of(r.copy(state = SendState.PENDING)))
        assertNull(R.of(chat(-1, "u1")))
        for (k in listOf("notice", "shogi", "beagle_ai")) assertNull(R.of(r.copy(message = r.message.copy(kind = k))))
        // 写真だけの発言。
        assertEquals("📷 写真", R.of(r.copy(message = r.message.copy(body = ChatMessage.PHOTO_PLACEHOLDER, images = listOf("/a"))))!!.excerpt)
    }

    @Test fun dmAndGroupReportOthersOnly() {
        val dm = DMRow(DMMessage(7, fromId = "u1", peerId = "u1", body = "やあ"))
        assertEquals("u1", R.of(dm, DMPeer("u1", "mazzo"))!!.userId)
        assertTrue(R.of(dm, DMPeer("u1", "mazzo"))!!.isDM)
        assertNull(R.of(dm.copy(message = dm.message.copy(isAuthor = true)), DMPeer("u1", "mazzo")))
        assertNull(R.of(dm, DMPeer("sys", "ビーグル")))
        val g = GRow(GMessage(8, 1, fromId = "u1", fromName = "mazzo", body = "やあ"))
        assertEquals("gdm", R.of(g)!!.kind)
        for (m in listOf(g.message.copy(isAuthor = true), g.message.copy(isBeagle = true), g.message.copy(kind = "system"), g.message.copy(id = -3)))
            assertNull(R.of(g.copy(message = m)))
    }

    @Test fun reportBody() {
        val t = ReportTarget("dm", 7, "u1", "mazzo")
        assertEquals("""{"kind":"dm","id":7,"reason":"spam"}""", R.body(t, "spam", "  ").toString())
        assertEquals("""{"kind":"user","user_id":"u1","reason":"other","detail":"x"}""", R.body(t.copy(kind = "user", id = 0), "other", " x ").toString())
        assertEquals(500, R.body(t, "spam", "あ".repeat(600))["detail"].toString().length - 2)
        // サーバの言葉をそのまま（回数の上限も）。
        assertEquals("通報が続いています", R.errorText(ApiError.Http(429, "rate_limited", "通報が続いています"), "x"))
        assertEquals("x", R.errorText(ApiError.Http(500, null, null), "x"))
    }

    // MARK: ブロックした人の行を外す

    @Test fun chatDropsTheirMessagesAndQuotes() {
        val rows = listOf(
            chat(1, "u1"), chat(2, "u2"),
            chat(3, "u2", to = ChatReplyRef(1, "name-u1", "b1")),
            chat(4, "u3", to = ChatReplyRef(2, "name-u2", "b2")),
            chat(5, "u3", to = ChatReplyRef(-99, "name-u1", "一覧にもう無い発言")),
        )
        val out = R.chat(rows, "u1", "name-u1")
        assertEquals(listOf(2L, 3L, 4L, 5L), out.map { it.message.id })
        assertTrue(out[1].message.replyTo!!.gone && out[3].message.replyTo!!.gone)
        assertNull(out[1].message.sig) // 次の読み直しで確かめる
        assertEquals(rows[3], out[2])
        assertEquals(rows, R.chat(rows, "u9", null))
    }

    @Test fun groupTurnsTheirsIntoTheServersLine() {
        val m = GMessage(8, 1, fromId = "u1", fromName = "mazzo", body = "本文", createdAt = "t", images = listOf("/a"), reactions = listOf(Reaction("👍", 1)))
        val h = R.group(m, "u1")
        assertTrue(h.isSystem && h.images.isEmpty() && h.reactions.isEmpty() && h.fromName == null)
        assertEquals("ブロック中の人の発言です", h.body)
        assertEquals(m, R.group(m, "u2"))
        // サーバから来る形も同じ小さな行（通報のメニューなし）。
        val s = ApiJson.decodeFromString<GMessage>("""{"id":8,"group_id":1,"kind":"system","from_id":null,"body":"ブロック中の人の発言です","hidden":true}""")
        assertTrue(s.isSystem)
        assertNull(R.of(GRow(s)))
        val list = R.summaries(listOf(GroupSummary(GDMGroup(1), m, 2)), "u1")
        assertEquals("ブロック中の人の発言です", GDMLogic.preview(list[0].lastMessage))
    }

    @Test fun dmThreadSaysBlocked() {
        val r = ApiJson.decodeFromString<DMThreadResponse>("""{"messages":[],"can_send":false,"blocked":true}""")
        assertTrue(r.blocked && !r.canSend)
        assertFalse(ApiJson.decodeFromString<DMThreadResponse>("""{"messages":[]}""").blocked)
    }

    @Test fun dmStoreHidesTheConversationAndTheGroupsLines() {
        val s = DMStore(ApiClient("test")).also { it.loadDemo() }
        s.openConversation(DMPeer("mazzo", "mazzo"))
        s.blockChanged("mazzo", true)
        assertTrue(s.rows.isEmpty() && s.blockedHere && !s.canSendHere)
        assertFalse(s.conversations.any { it.peer.userId == "mazzo" })
        s.blockChanged("mazzo", false)
        assertTrue(s.rows.isNotEmpty() && !s.blockedHere && s.canSendHere)
        s.openGroup(1)
        s.blockChanged("takuto", true)
        assertEquals(1, s.groups.rows.count { it.message.body == ReportBlockRules.BLOCKED_LINE && it.message.isSystem })
        assertFalse(s.groups.rows.any { it.message.fromId == "takuto" })
        s.blockChanged("takuto", false)
        assertTrue(s.groups.rows.any { it.message.fromId == "takuto" })
    }

    // MARK: TimelineStore

    private class Ops : PostOpsApi {
        val calls = mutableListOf<String>()
        var fail: ApiError? = null
        override suspend fun setUserBlocked(path: String, userId: String, blocked: Boolean): Boolean { fail?.let { throw it }; calls += "$path $userId $blocked"; return blocked }
        override suspend fun report(path: String, body: JsonObject) { fail?.let { throw it }; calls += "$path $body" }
        override suspend fun toggleBookmark(postId: Long) = true
        override suspend fun setBookmark(postId: Long, on: Boolean) = on
        override suspend fun setFavorite(userId: String, on: Boolean) = on
        override suspend fun togglePin(id: Long) = true
        override suspend fun setClub(id: Long, key: String?) = key
        override suspend fun hiddenClubs(path: String) = emptySet<String>()
        override suspend fun setClubHidden(path: String, club: String, hidden: Boolean) = hidden
        override suspend fun setAllClubsHidden(path: String, hidden: Boolean) = emptySet<String>()
        override suspend fun mutedWords(path: String) = MutedWordsResponse(blocked = listOf(MutedUser("u1", "mazzo")))
        override suspend fun setMutedWords(path: String, words: List<String>) = words
        override suspend fun vote(id: Long, optionId: Long): PostPoll? = null
        override suspend fun togglePostReaction(id: Long, emoji: String) = PostReactionToggle(true, emptyList())
    }

    private val a = Post(1, authorId = "u1", authorName = "mazzo", text = "a")
    private val b = Post(2, authorId = "u2", authorName = "takuto", text = "b")
    private fun store(ops: Ops) = TimelineStore(ApiClient("test"), ops, Dispatchers.Unconfined).also {
        it.testClubs(mapOf("pet" to "ペット部")); it.testPosts(listOf(a, b)); it.capabilities = on
    }

    @Test fun blockingDropsTheirPostsAndIgnoresAnOlderPage() {
        val ops = Ops()
        val s = store(ops)
        val old = CompletableDeferred<PostListResponse>()
        var asked = 0
        s.testFetch { _, _ -> if (asked++ == 0) old.await() else PostListResponse(listOf(b)) }
        s.refreshAsync() // ブロックする前に出した読み込み
        val told = mutableListOf<Pair<String, Boolean>>()
        s.onBlockChanged = { u, on -> told += u.userId to on }
        val heard = mutableListOf<Post?>()
        s.listen { id, f -> if (id == -1L) { heard += f(a); heard += f(b) } }
        s.askBlock(MutedUser("u1", "mazzo"))
        s.setBlocked(MutedUser("u1", "mazzo"), true)
        assertEquals(listOf("/api/agent/users/:id/block u1 true"), ops.calls)
        assertEquals(listOf(b), s.posts)
        assertEquals(listOf(null, b), heard)
        assertNull(s.blocking)
        assertEquals(listOf("u1" to true), told)
        assertEquals(listOf(MutedUser("u1", "mazzo")), s.blockedUsers)
        old.complete(PostListResponse(listOf(a, b)))
        assertEquals(listOf(b), s.posts)
        s.setBlocked(MutedUser("u1", "mazzo"), false)
        assertTrue(s.blockedUsers.isEmpty() && s.blockChange?.blocked == false)
        assertEquals(3, asked)
    }

    @Test fun failuresKeepEverythingAndSayWhy() {
        val ops = Ops().apply { fail = ApiError.Http(400, "invalid_request", "ビーグルはブロックできません") }
        val s = store(ops)
        s.askBlock(MutedUser("u1", "mazzo"))
        s.setBlocked(MutedUser("u1", "mazzo"), true)
        assertEquals("ビーグルはブロックできません", s.blockError)
        assertNotNull(s.blocking)
        assertEquals(listOf(a, b), s.posts)
        assertFalse(s.blockBusy)

        s.openReport(R.of(a)!!)
        val d = s.reporting!!
        s.sendReport(d) // 理由を選ぶまで送らない
        assertNull(d.error)
        d.reason = "spam"
        s.sendReport(d)
        assertEquals("ビーグルはブロックできません", d.error)
        assertFalse(d.sent || d.busy)
        ops.fail = null
        s.sendReport(d)
        assertTrue(d.sent && d.error == null)
        s.sendReport(d) // 2 度は送らない
        assertEquals(listOf("""/api/agent/reports {"kind":"post","id":1,"reason":"spam"}"""), ops.calls)
    }

    @Test fun theListComesWithTheWords() {
        val s = store(Ops())
        s.capabilities = caps(""""muted_words":"/api/agent/muted-words"""")
        s.loadMutedWords()
        assertEquals(listOf(MutedUser("u1", "mazzo")), s.blockedUsers)
    }
}
