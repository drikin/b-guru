package fm.backspace.bguru.chat

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** What a new post carries besides text and photos (each only when set). */
data class PublishExtra(
    val whisper: Boolean = false,
    val videoUrl: String? = null,
    val audioUrl: String? = null,
    val poll: PollInput? = null,
    val club: String? = null,
)

data class PollInput(val question: String, val options: List<String>, val durationHours: Int)

/** The sound of an edited post: unchanged, taken off, or a new upload. */
sealed interface AudioChange {
    data object Keep : AudioChange
    data object Remove : AudioChange
    data class Set(val url: String) : AudioChange
}

/** What the lists ask for with each post; a thread gets its replies themselves. */
internal const val LIST_INCLUDE = "reactions,read,display,latest_replies"

sealed class ApiError(message: String) : Exception(message) {
    class Unauthorized(val code: String?) : ApiError("unauthorized")
    class Http(val status: Int, val code: String?, val serverMessage: String?) : ApiError("http $status")
    class Transport(cause: String) : ApiError(cause)

    /** Retrying will not help — give the text back instead of offering 再送. */
    val isPermanent: Boolean
        get() = when (this) {
            is Unauthorized -> true
            is Http -> status in 400..499 && status != 408 && status != 429
            is Transport -> false
        }
}

object Net {
    const val BASE = "https://bsm.backspace.fm"
    val USER_AGENT = "BguruChatAndroid/${BuildConfig.VERSION_NAME}"

    /** One shared client: requests ride a warm HTTP/2 connection — the biggest
     *  factor in how fast a send feels. */
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .callTimeout(20, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            chain.proceed(chain.request().newBuilder().header("User-Agent", USER_AGENT).build())
        }
        .build()

    /** The live stream: the server sends a comment every 25 s, so 70 s of
     *  silence means the connection is dead. */
    val stream: OkHttpClient = http.newBuilder()
        .readTimeout(70, TimeUnit.SECONDS)
        .callTimeout(0, TimeUnit.SECONDS)
        .build()

    /** Video and audio in the timeline: a whole film streams over one call, so no overall
     *  limit (the shared client's 20 s would cut it and make the player re-read). */
    val media: OkHttpClient = http.newBuilder()
        .readTimeout(30, TimeUnit.SECONDS)
        .callTimeout(0, TimeUnit.SECONDS)
        .build()
}

suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) = cont.resume(response) { _, _, _ -> response.close() }
        override fun onFailure(call: Call, e: IOException) {
            if (!cont.isCancelled) cont.resumeWithException(ApiError.Transport(e.message ?: "network"))
        }
    })
    cont.invokeOnCancellation { cancel() }
}

private val JSON_TYPE = "application/json".toMediaType()

/** The calls behind the timeline's operations (段階 3) — an interface so the tests can make them
 *  fail and check that what was shown at once is put back (PostOpsTest). */
interface PostOpsApi {
    suspend fun toggleBookmark(postId: Long): Boolean
    suspend fun setBookmark(postId: Long, on: Boolean): Boolean
    suspend fun setFavorite(userId: String, on: Boolean): Boolean
    suspend fun togglePin(id: Long): Boolean
    suspend fun setClub(id: Long, key: String?): String?
    /** 部活の表示・非表示（capabilities `club_visibility`）。 */
    suspend fun hiddenClubs(path: String): Set<String>
    suspend fun setClubHidden(path: String, club: String, hidden: Boolean): Boolean
    /** 全部 OFF（hidden = true）・全部 ON（false）をまとめて。返るのは隠している部活のキー（2026-11-08）。 */
    suspend fun setAllClubsHidden(path: String, hidden: Boolean): Set<String>
    /** NG ワード（capabilities `muted_words`）。置き換えるとサーバがそろえた形が返る。 */
    suspend fun mutedWords(path: String): MutedWordsResponse
    suspend fun setMutedWords(path: String, words: List<String>): List<String>
    /** 人のミュート（capabilities `muted_users`、`:id` 入りのパス）。返るのは今ミュートしているか。 */
    suspend fun setUserMuted(path: String, userId: String, muted: Boolean): Boolean = muted
    /** ⃠ ブロック（capabilities `blocks`、`:id` 入りのパス）。返るのは今ブロックしているか。 */
    suspend fun setUserBlocked(path: String, userId: String, blocked: Boolean): Boolean = blocked
    /** ⚑ 通報（capabilities `reports`）。中身は [ReportBlockRules.body]。 */
    suspend fun report(path: String, body: JsonObject) {}
    /** 部活一覧の自分の順番（capabilities `club_order`）。[] = まだ並べていない。置き換えるとサーバの順番が返る。 */
    suspend fun clubOrder(path: String): List<String> = emptyList()
    suspend fun setClubOrder(path: String, order: List<String>): List<String> = order
    /** 部活ごとの未読数（capabilities `club_unread`）。0 の部活は入っていない。 */
    suspend fun clubUnread(path: String): Map<String, Int> = emptyMap()
    /** 既読にする（capabilities `club_read`）: club = その部活（"__unset__" = 未設定）、null = 全部（直近 30 日、返信も）。 */
    suspend fun markClubRead(path: String, club: String?) {}
    /** 見た投稿をまとめて既読に。true = サーバが受け取った。 */
    suspend fun markPostsRead(ids: List<Long>): Boolean = true
    suspend fun vote(id: Long, optionId: Long): PostPoll?
    suspend fun togglePostReaction(id: Long, emoji: String): PostReactionToggle
}

/** The agent API (/api/agent/...) with this device's Bearer token. */
class ApiClient(val token: String) : PostOpsApi {

    private fun request(method: String, path: String, json: JsonObject? = null, query: Map<String, String> = emptyMap()): Request {
        val url = (Net.BASE + path).toHttpUrl().newBuilder().apply { query.forEach { (k, v) -> addQueryParameter(k, v) } }.build()
        val body = json?.toString()?.toRequestBody(JSON_TYPE)
        return Request.Builder().url(url).header("Authorization", "Bearer $token").method(method, body).build()
    }

    /** The body is read off the caller's thread: the stores call from the main thread, and
     *  `await()` comes back as soon as the headers are in — waiting for the rest of a slow
     *  answer there froze the screen (2026-11-09 のレビュー). */
    private suspend fun send(req: Request, client: OkHttpClient = Net.http): String = withContext(Dispatchers.IO) {
        client.newCall(req).await().use { resp ->
            val text = try { resp.body.string() } catch (e: IOException) { throw ApiError.Transport(e.message ?: "network") }
            if (!resp.isSuccessful) {
                val err = runCatching { ApiJson.decodeFromString<ApiErrorBody>(text) }.getOrNull()
                if (resp.code == 401) throw ApiError.Unauthorized(err?.code)
                throw ApiError.Http(resp.code, err?.code, err?.error)
            }
            text
        }
    }

    /** The last answer of each GET that came with an ETag (by full URL, this token only — one client per
     *  sign-in): sent back as If-None-Match, and a 304 (no body) gives that answer again. Memory only, small. */
    private class Tagged(val etag: String, val body: String)
    private val tagged = object : LinkedHashMap<String, Tagged>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Tagged>?) = size > ETAG_ENTRIES
    }

    /** [send] for a GET, with the ETag cache: the timeline's minute poll, members, club unread… cost a 304
     *  when nothing changed (server 2026-11-25). Servers without ETags: exactly [send]. */
    private suspend fun sendGet(req: Request): String = withContext(Dispatchers.IO) {
        val key = req.url.toString()
        val known = synchronized(tagged) { tagged[key] }
        val r = if (known != null) req.newBuilder().header("If-None-Match", known.etag).build() else req
        Net.http.newCall(r).await().use { resp ->
            if (resp.code == 304 && known != null) return@withContext known.body
            val text = try { resp.body.string() } catch (e: IOException) { throw ApiError.Transport(e.message ?: "network") }
            if (!resp.isSuccessful) {
                val err = runCatching { ApiJson.decodeFromString<ApiErrorBody>(text) }.getOrNull()
                if (resp.code == 401) throw ApiError.Unauthorized(err?.code)
                throw ApiError.Http(resp.code, err?.code, err?.error)
            }
            val etag = resp.header("ETag")
            synchronized(tagged) { if (etag != null && text.length <= ETAG_MAX_BODY) tagged[key] = Tagged(etag, text) else tagged.remove(key) }
            text
        }
    }

    /** The lists (chat 100 件, posts, DM threads, members) come through here: parsed off the main thread too. */
    private suspend inline fun <reified T> get(path: String, query: Map<String, String> = emptyMap()): T {
        val text = sendGet(request("GET", path, query = query))
        return withContext(Dispatchers.Default) { decode(text) }
    }

    private inline fun <reified T> decode(text: String): T =
        try { ApiJson.decodeFromString<T>(text) } catch (e: Exception) { throw ApiError.Transport("decode: ${e.message}") }

    suspend fun capabilities(): Capabilities = get("/api/agent/capabilities")
    suspend fun chat(limit: Int = 100): ChatListResponse = get("/api/agent/chat", mapOf("limit" to "$limit", "include" to "reactions"))
    /** The delta resync: messages after [after], and the [id, sig] of those from [from] to [after] still there. */
    suspend fun chatDelta(after: Long, from: Long): ChatDeltaResponse =
        get("/api/agent/chat", mapOf("include" to "reactions", "after" to "$after", "from" to "$from"))
    /** Only these messages (at most 200 per call; the server ignores the rest). Gone ones are simply not returned. */
    suspend fun chatByIds(ids: List<Long>): List<ChatMessage> =
        ids.chunked(200).flatMap { part ->
            get<ChatListResponse>("/api/agent/chat", mapOf("include" to "reactions", "ids" to part.joinToString(","))).messages
        }
    suspend fun summary(): SummaryResponse = get("/api/agent/summary")
    /** GET /api/agent/members?q=…&limit=… — the members whose name contains [q]. The server never sends everyone
     *  (2026-12-07「全員の一覧を最初から出さない（補完は可）」): MemberSearch asks as the user types. */
    suspend fun searchMembers(q: String, limit: Int = MemberSearchLogic.LIMIT): List<MentionMember> =
        get<MembersResponse>("/api/agent/members", mapOf("q" to q, "limit" to "$limit")).members
    /** GET /api/agent/members?ids=… — these members (at most 100). */
    suspend fun membersByIds(ids: List<String>): List<MentionMember> =
        if (ids.isEmpty()) emptyList() else get<MembersResponse>("/api/agent/members", mapOf("ids" to ids.take(100).joinToString(","))).members
    suspend fun chatMessage(id: Long): ChatMessage = get<ChatSendResponse>("/api/agent/chat/$id").message

    suspend fun post(body: String, clientId: String, images: List<String> = emptyList(), replyTo: Long? = null, video: String? = null): ChatMessage =
        decode<ChatSendResponse>(send(request("POST", "/api/agent/chat", buildJsonObject {
            put("body", body); put("client_id", clientId)
            if (replyTo != null) put("reply_to_id", replyTo)
            if (images.isNotEmpty()) put("images", JsonArray(images.map { JsonPrimitive(it) }))
            if (video != null) put("video_url", video)
        }))).message

    /** 🐶 Ask the server's Beagle to answer my @ビーグル question now (the answer comes on the stream). */
    suspend fun chatCatchup(path: String, afterId: Long): String =
        // The server waits for the AI up to 45 s.
        decode<CatchupResponse>(send(request("POST", path, buildJsonObject { put("after_id", afterId) }),
            Net.http.newBuilder().callTimeout(60, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build())).text

    /** 🔕 Further replies to this post do not notify me (an @mention still does) / do again. */
    suspend fun setThreadMuted(id: Long, muted: Boolean) {
        send(request(if (muted) "POST" else "DELETE", "/api/agent/posts/$id/mute", if (muted) buildJsonObject {} else null))
    }

    suspend fun askBeagle(questionId: Long) {
        send(request("POST", "/api/agent/chat/beagle/ask", buildJsonObject { put("question_id", questionId) }))
    }

    /** Chat photos (JPEGs, already resized). Returns /api/media/… URLs for [post]. */
    suspend fun uploadChatImages(jpegs: List<ByteArray>, path: String = "/api/agent/chat/upload"): List<String> =
        uploadImages(path, jpegs)

    suspend fun edit(id: Long, body: String): ChatMessage =
        decode<ChatSendResponse>(send(request("PATCH", "/api/agent/chat/$id", buildJsonObject { put("body", body) }))).message

    suspend fun toggleReaction(id: Long, emoji: String): ReactionToggleResponse =
        decode(send(request("POST", "/api/agent/chat/$id/reactions", buildJsonObject { put("emoji", emoji) })))

    suspend fun markRead(upTo: Long) {
        send(request("POST", "/api/agent/chat/read", buildJsonObject { put("last_read_id", upTo) }))
    }

    /** FCM registration token for this device. */
    suspend fun registerPush(fcmToken: String, notifyMode: String, quietHours: Boolean, notifyTimeline: Boolean, notifyShogi: Boolean = true, notifySync: Boolean = false) {
        send(request("POST", "/api/agent/devices/push", buildJsonObject {
            put("token", fcmToken); put("environment", "fcm"); put("platform", "android")
            put("notify_mode", notifyMode); put("quiet_hours", quietHours)
            put("notify_timeline", notifyTimeline)
            // ☗ 将棋 pushes (shogi_offer / shogi_turn) go only to apps that say they know them.
            put("notify_shogi", notifyShogi)
            // read_sync / voice_handoff (docs/device-sync-spec.md): only to apps that know them (older Android
            // apps would show an unknown kind as a plain notification).
            put("notify_sync", notifySync)
        }))
    }

    suspend fun unregisterPush(fcmToken: String) {
        runCatching { send(request("DELETE", "/api/agent/devices/push", buildJsonObject { put("token", fcmToken) })) }
    }

    // MARK: voice room

    suspend fun voiceState(): VoiceStateResponse = get("/api/agent/voice")

    suspend fun voiceToken(): VoiceTokenResponse =
        decode(send(request("POST", "/api/agent/voice/token", buildJsonObject {})))

    suspend fun voiceReport(userId: String, reason: String) {
        send(request("POST", "/api/agent/voice/report", buildJsonObject { put("user_id", userId); put("reason", reason) }))
    }

    /** Returns whether the mic was on (and is now off). */
    suspend fun voiceMute(userId: String): Boolean =
        decode<VoiceMuteResponse>(send(request("POST", "/api/agent/voice/mute", buildJsonObject { put("user_id", userId) }))).muted ?: false

    suspend fun voiceKick(userId: String, ban: Boolean) {
        send(request("POST", "/api/agent/voice/kick", buildJsonObject { put("user_id", userId); put("ban", ban) }))
    }

    // MARK: club room (ルーム)

    suspend fun room(path: String = "/api/agent/room"): RoomStateResponse = get(path)

    /** POST { action: "enter" | "text" | "move" | "voice" | "react", … }. */
    suspend fun roomAction(body: JsonObject, path: String = "/api/agent/room"): RoomActionResponse =
        decode(send(request("POST", path, body)))

    // MARK: ☗ 将棋 (docs/shogi-spec.md) — GET needs read, POST needs chat

    /** One call under `base` (capabilities' shogi path). Every status comes back with the parsed
     *  body: a 409 carries the newest `game`. Throws on 401 (Unauthorized) and transport errors. */
    suspend fun shogi(method: String, path: String, body: JsonObject? = null, base: String = "/api/agent/shogi", query: Map<String, String> = emptyMap()): Pair<Int, ShogiReply?> {
        val req = request(method, "$base/$path", if (method == "GET") null else (body ?: buildJsonObject {}), query)
        Net.http.newCall(req).await().use { resp ->
            val text = resp.body.string()
            val parsed = runCatching { ApiJson.decodeFromString<ShogiReply>(text) }.getOrNull()
            if (resp.code == 401) throw ApiError.Unauthorized(parsed?.code)
            return resp.code to parsed
        }
    }

    /** 🧩 練習問題 (puzzles/…): the status and the raw JSON body (no game in it). */
    suspend fun shogiPuzzle(method: String, path: String, body: JsonObject? = null, base: String = "/api/agent/shogi"): Pair<Int, JsonObject?> {
        val req = request(method, "$base/puzzles/$path", if (method == "GET") null else (body ?: buildJsonObject {}), emptyMap())
        Net.http.newBuilder().callTimeout(30, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build().newCall(req).await().use { resp ->
            val text = resp.body.string()
            val parsed = runCatching { ApiJson.parseToJsonElement(text) as? JsonObject }.getOrNull()
            if (resp.code == 401) throw ApiError.Unauthorized(null)
            return resp.code to parsed
        }
    }

    /** 🔍 盤で振り返り: GET games/{id}/review (only mine, ended games). */
    suspend fun shogiReview(id: Long, base: String = "/api/agent/shogi"): Pair<Int, JsonObject?> {
        val req = request("GET", "$base/games/$id/review", null, emptyMap())
        Net.http.newBuilder().callTimeout(30, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build().newCall(req).await().use { resp ->
            val text = resp.body.string()
            val parsed = runCatching { ApiJson.parseToJsonElement(text) as? JsonObject }.getOrNull()
            if (resp.code == 401) throw ApiError.Unauthorized(null)
            return resp.code to parsed
        }
    }

    suspend fun shogiGames(base: String = "/api/agent/shogi") = shogi("GET", "games", base = base, query = mapOf("status" to "open,offered,active,ended"))
    suspend fun shogiGame(id: Long, base: String = "/api/agent/shogi") = shogi("GET", "games/$id", base = base)
    suspend fun shogiCreate(mode: String, inviteeUserId: String?, rematchOf: Long?, base: String = "/api/agent/shogi", opponent: String? = null) =
        shogi("POST", "games", buildJsonObject {
            put("mode", mode)
            if (opponent != null) put("opponent", opponent)
            if (inviteeUserId != null) put("invitee_user_id", inviteeUserId)
            if (rematchOf != null) put("rematch_of", rematchOf)
        }, base)
    /** accept / decline / cancel / resign / watch. */
    suspend fun shogiAction(id: Long, action: String, base: String = "/api/agent/shogi") = shogi("POST", "games/$id/$action", base = base)
    suspend fun shogiMove(id: Long, usi: String, expectedPly: Int, clientMoveId: String, base: String = "/api/agent/shogi") =
        shogi("POST", "games/$id/move", buildJsonObject {
            put("usi", usi); put("expected_ply", expectedPly); put("client_move_id", clientMoveId)
        }, base)

    // MARK: 🎮 散財ダッシュ (docs/minigame-spec.md) — GET needs read, POST needs chat

    /** One call under `base`; every status comes back with the body as JSON (errors are `{ error, code }`),
     *  which the app hands to the game as it is. Throws on 401 and transport errors. */
    suspend fun minigame(method: String, path: String, body: JsonObject? = null, base: String = "/api/agent/minigame", query: Map<String, String> = emptyMap()): Pair<Int, JsonObject?> {
        val req = request(method, "$base/$path", if (method == "GET") null else (body ?: buildJsonObject {}), query)
        Net.http.newBuilder().callTimeout(30, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build().newCall(req).await().use { resp ->
            val text = resp.body.string()
            val parsed = runCatching { ApiJson.parseToJsonElement(text) as? JsonObject }.getOrNull()
            if (resp.code == 401) throw ApiError.Unauthorized(null)
            return resp.code to parsed
        }
    }

    // MARK: 🍻 オフ会 (docs/offkai-spec.md) — `base` is capabilities' offkai path; GET needs read, POST / DELETE chat

    suspend fun offkaiState(base: String, before: Long? = null): OffkaiState =
        get(base, if (before != null) mapOf("before" to "$before") else emptyMap())
    /** 409 `busy` when another one is on (ApiError.Http). */
    suspend fun offkaiStart(base: String, title: String): OffkaiEvent? =
        decode<OffkaiEventReply>(send(request("POST", base, buildJsonObject { put("title", title) }))).event
    suspend fun offkaiEnd(base: String): OffkaiEvent? =
        decode<OffkaiEventReply>(send(request("POST", "$base/end", buildJsonObject {}))).event
    /** Speak (the last one to press wins) or stop. Speaking gives a key that may publish the mic. */
    suspend fun offkaiSpeak(base: String, on: Boolean): OffkaiTokenReply =
        decode(send(request("POST", "$base/speak", buildJsonObject { put("on", on) })))
    suspend fun offkaiToken(base: String): OffkaiTokenReply =
        decode(send(request("POST", "$base/token", buildJsonObject {})))
    suspend fun offkaiEvent(base: String, id: Long): OffkaiEvent? = get<OffkaiEventReply>("$base/$id").event
    /** The album, oldest first; `after` = the last photo id already shown. */
    suspend fun offkaiPhotos(base: String, id: Long, after: Long? = null): OffkaiPhotosReply =
        get("$base/$id/photos", if (after != null) mapOf("after" to "$after") else emptyMap())
    suspend fun offkaiDeletePhoto(base: String, photoId: Long) { send(request("DELETE", "$base/photos/$photoId")) }

    /** Up to 4 JPEGs (already resized, EXIF gone) as multipart `images` + `caption`. */
    suspend fun offkaiUpload(base: String, jpegs: List<ByteArray>, caption: String): List<OffkaiPhoto> {
        val body = MultipartBody.Builder().setType(MultipartBody.FORM).apply {
            jpegs.forEachIndexed { i, b -> addFormDataPart("images", "photo$i.jpg", b.toRequestBody("image/jpeg".toMediaType())) }
            if (caption.isNotBlank()) addFormDataPart("caption", caption)
        }.build()
        val req = Request.Builder().url(Net.BASE + "$base/photos").header("Authorization", "Bearer $token").post(body).build()
        Net.http.newBuilder().callTimeout(120, TimeUnit.SECONDS).writeTimeout(120, TimeUnit.SECONDS).build().newCall(req).await().use {
            val text = it.body.string()
            if (!it.isSuccessful) {
                val err = runCatching { ApiJson.decodeFromString<ApiErrorBody>(text) }.getOrNull()
                if (it.code == 401) throw ApiError.Unauthorized(err?.code)
                throw ApiError.Http(it.code, err?.code, err?.error)
            }
            return decode<OffkaiPhotosReply>(text).photos
        }
    }

    // MARK: ✉️ 簡易 DM (src/lib/dm.ts) — `base` is capabilities' dm path

    suspend fun dmConversations(base: String = "/api/agent/dm"): DMListResponse = get(base)
    suspend fun dmThread(userId: String, base: String = "/api/agent/dm", limit: Int = 200): DMThreadResponse =
        get("$base/${userId.encodedPath()}", mapOf("limit" to "$limit"))
    /** [images] = URLs from [uploadChatImages] to the DM upload path (docs/dm-photos-spec.md); [body] may be "" with photos. */
    suspend fun dmSend(userId: String, body: String, clientId: String, base: String = "/api/agent/dm", images: List<String> = emptyList()): DMMessage =
        decode<DMSendResponse>(send(request("POST", "$base/${userId.encodedPath()}", buildJsonObject {
            put("body", body); put("client_id", clientId)
            if (images.isNotEmpty()) put("images", JsonArray(images.map { JsonPrimitive(it) }))
        }))).message
    /** Returns the total unread across all conversations. */
    suspend fun dmMarkRead(userId: String, lastReadId: Long, base: String = "/api/agent/dm"): Int =
        decode<DMReadResponse>(send(request("POST", "$base/${userId.encodedPath()}/read", buildJsonObject { put("last_read_id", lastReadId) }))).unreadCount
    /** One DM (for a notification): the message and the other person. */
    suspend fun dmMessage(id: Long, base: String = "/api/agent/dm"): DMMessageResponse = get("$base/messages/$id")
    /** ✏️ My DM's text (docs/dm-chat-parity-spec.md); "" is allowed when it has photos. */
    suspend fun dmEdit(id: Long, body: String, base: String = "/api/agent/dm"): DMMessage =
        decode<DMSendResponse>(send(request("PATCH", "$base/messages/$id", buildJsonObject { put("body", body) }))).message
    /** 😀 Toggle my reaction on a DM (same emoji values as the chat). */
    suspend fun dmToggleReaction(id: Long, emoji: String, base: String = "/api/agent/dm"): ReactionToggleResponse =
        decode(send(request("POST", "$base/messages/$id/reactions", buildJsonObject { put("emoji", emoji) })))

    // MARK: 👥 グループ DM (src/lib/gdm-api.ts) — `base` is capabilities' gdm path

    suspend fun gdmGroups(base: String = "/api/agent/gdm"): GDMListResponse = get(base)
    /** [public] 🌐 = a public DM (the name is required, [memberIds] may be empty). */
    suspend fun gdmCreate(memberIds: List<String>, name: String?, base: String = "/api/agent/gdm", public: Boolean = false): GDMGroup =
        decode<GDMGroupResponse>(send(request("POST", base, buildJsonObject {
            if (!name.isNullOrBlank()) put("name", name)
            put("member_ids", JsonArray(memberIds.map { JsonPrimitive(it) }))
            if (public) put("public", true)
        }))).group
    /** 🌐 Join a public DM (its past messages stay readable; nothing old becomes unread). */
    suspend fun gdmJoin(groupId: Long, base: String = "/api/agent/gdm"): GDMGroup =
        decode<GDMGroupResponse>(send(request("POST", "$base/$groupId/join", buildJsonObject { }))).group
    /** 🗄 Archive / bring back a public DM (any member). */
    suspend fun gdmSetArchived(groupId: Long, archived: Boolean, base: String = "/api/agent/gdm"): GDMGroup =
        decode<GDMGroupResponse>(send(request("PATCH", "$base/$groupId", buildJsonObject { put("archived", archived) }))).group
    suspend fun gdmThread(groupId: Long, base: String = "/api/agent/gdm", limit: Int = 200): GDMThreadResponse =
        get("$base/$groupId", mapOf("limit" to "$limit"))
    /** `name`: "" clears it (the title goes back to the members' names). */
    suspend fun gdmRename(groupId: Long, name: String, base: String = "/api/agent/gdm"): GDMGroup =
        decode<GDMGroupResponse>(send(request("PATCH", "$base/$groupId", buildJsonObject {
            if (name.isBlank()) put("name", JsonNull) else put("name", name)
        }))).group
    suspend fun gdmSetMuted(groupId: Long, muted: Boolean, base: String = "/api/agent/gdm"): GDMGroup =
        decode<GDMGroupResponse>(send(request("PATCH", "$base/$groupId", buildJsonObject { put("muted", muted) }))).group
    suspend fun gdmSetBeagle(groupId: Long, on: Boolean, base: String = "/api/agent/gdm"): GDMGroup =
        decode<GDMGroupResponse>(send(request("PATCH", "$base/$groupId", buildJsonObject { put("beagle", on) }))).group
    suspend fun gdmSend(groupId: Long, body: String, clientId: String, base: String = "/api/agent/gdm", images: List<String> = emptyList()): GMessage =
        decode<GDMSendResponse>(send(request("POST", "$base/$groupId/messages", buildJsonObject {
            put("body", body); put("client_id", clientId)
            if (images.isNotEmpty()) put("images", JsonArray(images.map { JsonPrimitive(it) }))
        }))).message
    suspend fun gdmMarkRead(groupId: Long, lastReadId: Long, base: String = "/api/agent/gdm"): GDMReadResponse =
        decode(send(request("POST", "$base/$groupId/read", buildJsonObject { put("last_read_id", lastReadId) })))
    suspend fun gdmAddMembers(groupId: Long, userIds: List<String>, base: String = "/api/agent/gdm"): GDMGroup =
        decode<GDMGroupResponse>(send(request("POST", "$base/$groupId/members", buildJsonObject {
            put("user_ids", JsonArray(userIds.map { JsonPrimitive(it) }))
        }))).group
    /** Myself: leave. Someone else: remove them (the creator only). */
    suspend fun gdmRemoveMember(groupId: Long, userId: String, base: String = "/api/agent/gdm") {
        send(request("DELETE", "$base/$groupId/members/${userId.encodedPath()}"))
    }
    /** The group's photo (a JPEG already resized on the phone, EXIF gone) as multipart `photo`. */
    suspend fun gdmSetPhoto(groupId: Long, jpeg: ByteArray, base: String = "/api/agent/gdm"): GDMGroup {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("photo", "group.jpg", jpeg.toRequestBody("image/jpeg".toMediaType()))
            .build()
        val req = Request.Builder().url(Net.BASE + "$base/$groupId/photo").header("Authorization", "Bearer $token").post(form).build()
        return decode<GDMGroupResponse>(send(req)).group
    }
    /** 👤 My icon: one JPEG (shrunk on the device) as multipart `image` → the new avatar path. */
    suspend fun setMyAvatar(jpeg: ByteArray): MyAvatarResponse {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("image", "avatar.jpg", jpeg.toRequestBody("image/jpeg".toMediaType()))
            .build()
        val req = Request.Builder().url(Net.BASE + "/api/agent/profile/avatar").header("Authorization", "Bearer $token").post(form).build()
        return decode(send(req))
    }
    /** 👤 Back to Gravatar. */
    suspend fun removeMyAvatar(): MyAvatarResponse = decode(send(request("DELETE", "/api/agent/profile/avatar")))
    suspend fun gdmRemovePhoto(groupId: Long, base: String = "/api/agent/gdm"): GDMGroup =
        decode<GDMGroupResponse>(send(request("DELETE", "$base/$groupId/photo"))).group
    /** One message (for a notification): the message and its group. */
    suspend fun gdmMessage(id: Long, base: String = "/api/agent/gdm"): GDMMessageResponse = get("$base/messages/$id")
    /** ✏️ My group message's text (docs/dm-chat-parity-spec.md). */
    suspend fun gdmEdit(id: Long, body: String, base: String = "/api/agent/gdm"): GMessage =
        decode<GDMSendResponse>(send(request("PATCH", "$base/messages/$id", buildJsonObject { put("body", body) }))).message
    /** 😀 Toggle my reaction on a group message. */
    suspend fun gdmToggleReaction(id: Long, emoji: String, base: String = "/api/agent/gdm"): ReactionToggleResponse =
        decode(send(request("POST", "$base/messages/$id/reactions", buildJsonObject { put("emoji", emoji) })))

    private fun String.encodedPath(): String = java.net.URLEncoder.encode(this, "UTF-8").replace("+", "%20")

    // MARK: jukebox

    /** The whole catalogue as text (it is cached on disk as is). */
    suspend fun jukeboxText(path: String = "/api/agent/jukebox"): String = send(request("GET", path))

    // MARK: ネタ帳

    /** POST { url, title, description? }. Every status comes back (201 / 409 / 4xx …) with
     *  the parsed body — the caller words the result. Throws only on transport errors. */
    suspend fun sendNeta(url: String, title: String, description: String, path: String = "/api/agent/neta"): Pair<Int, NetaResponse?> {
        val req = request("POST", path, buildJsonObject {
            put("url", url); put("title", title)
            if (description.isNotBlank()) put("description", description)
        })
        Net.http.newCall(req).await().use { resp ->
            val text = resp.body.string()
            return resp.code to runCatching { ApiJson.decodeFromString<NetaResponse>(text) }.getOrNull()
        }
    }

    /** GET {path}?url= — a link's title and description to fill the 「ネタ帳に送る」 dialog
     *  (lib/neta-urlinfo.ts, 2026-11-16). null on any failure: the dialog just stays as it was. */
    suspend fun netaUrlInfo(url: String, path: String): NetaUrlInfo? = runCatching {
        Net.http.newCall(request("GET", path, query = mapOf("url" to url))).await().use { resp ->
            if (resp.code != 200) null else ApiJson.decodeFromString<NetaUrlInfo>(resp.body.string())
        }
    }.getOrElse { if (it is kotlinx.coroutines.CancellationException) throw it else null }

    // MARK: timeline

    /** `club`: only that club's root posts (部活で絞り込む, 2026-11-09); null = all. */
    suspend fun posts(cursor: String? = null, limit: Int = 30, club: String? = null): PostListResponse =
        get("/api/agent/posts", postsQuery(cursor, limit, club))

    suspend fun thread(id: Long): ThreadResponse = get("/api/agent/posts/$id", mapOf("include" to "reactions,read,display"))

    suspend fun clubs(): List<ClubInfo> = get<ClubsResponse>("/api/agent/clubs").clubs

    /** A post or a reply (POST /api/agent/publish). Only the fields the draft uses are sent:
     *  an older server sees exactly what it saw before (text, images, parent_id). */
    suspend fun publish(text: String, images: List<String>, parentId: Long?, extra: PublishExtra = PublishExtra()): Post =
        decode<PublishResponse>(send(request("POST", "/api/agent/publish", publishBody(text, images, parentId, extra)))).post

    /** 👤 A member's profile header. */
    suspend fun profile(userId: String): MemberProfile =
        get<MemberProfileResponse>("/api/agent/users/" + java.net.URLEncoder.encode(userId, "UTF-8")).profile

    /** 👤 That member's posts (root posts, newest activity first), as the timeline shows them. */
    suspend fun postsBy(userId: String, cursor: String? = null): PostListResponse =
        get("/api/agent/posts", buildMap {
            put("author_user_id", userId); put("limit", "30"); put("include", LIST_INCLUDE)
            if (cursor != null) put("cursor", cursor)
        })

    /** The list with one filter: `pinned=1` (pins now, oldest pin first), `bm=1`, `fav=1`. */
    suspend fun postsWhere(filter: String, cursor: String? = null, limit: Int = 30): PostListResponse =
        get("/api/agent/posts", buildMap {
            put("limit", "$limit"); put("include", LIST_INCLUDE); put(filter, "1")
            if (cursor != null) put("cursor", cursor)
        })

    /** PATCH own post. App keys: text + images (the new list) + audio; `textOnly` (write keys): text only. */
    suspend fun editPost(id: Long, text: String, images: List<String>?, audio: AudioChange, textOnly: Boolean) {
        send(request("PATCH", "/api/agent/posts/$id", editBody(text, images, audio, textOnly)))
    }

    suspend fun deletePost(id: Long) { send(request("DELETE", "/api/agent/posts/$id")) }

    /** Toggle; returns whether it is pinned now. */
    override suspend fun togglePin(id: Long): Boolean = decode<PinResponse>(send(request("POST", "/api/agent/posts/$id/pin", buildJsonObject {}))).pinned

    /** key null = 「ラベルなし」. */
    override suspend fun setClub(id: Long, key: String?): String? =
        decode<ClubChangeResponse>(send(request("PATCH", "/api/agent/posts/$id/club", buildJsonObject {
            if (key == null) put("club", JsonNull) else put("club", key)
        }))).club

    override suspend fun vote(id: Long, optionId: Long): PostPoll? =
        decode<PollResponse>(send(request("POST", "/api/agent/posts/$id/poll/vote", buildJsonObject { put("option_id", optionId) }))).poll

    /** Who voted for what (only the poll's author may ask; others get 403). */
    suspend fun pollVoters(id: Long): List<PollVoterGroup> =
        decode<PollVotersResponse>(send(request("GET", "/api/agent/posts/$id/poll/voters", null))).options

    /** The answers in order: id = an existing option, null = a new one. */
    suspend fun editPoll(id: Long, options: List<Pair<Long?, String>>): PostPoll? =
        decode<PollResponse>(send(request("PUT", "/api/agent/posts/$id/poll", pollEditBody(options)))).poll

    override suspend fun toggleBookmark(postId: Long): Boolean =
        decode<BookmarkResponse>(send(request("POST", "/api/agent/bookmarks", buildJsonObject { put("post_id", postId) }))).bookmarked

    /** Idempotent (servers that say `bookmarks_set`): `{ post_id, bookmarked }`. */
    override suspend fun setBookmark(postId: Long, on: Boolean): Boolean =
        decode<BookmarkResponse>(send(request("POST", "/api/agent/bookmarks", buildJsonObject { put("post_id", postId); put("bookmarked", on) }))).bookmarked

    /** Idempotent: POST adds, DELETE removes. Returns the new state. */
    override suspend fun setFavorite(userId: String, on: Boolean): Boolean =
        decode<FavoriteResponse>(send(request(if (on) "POST" else "DELETE", "/api/agent/favorites", buildJsonObject { put("user_id", userId) }))).favorited

    override suspend fun hiddenClubs(path: String): Set<String> = get<HiddenClubsResponse>(path).hidden.toSet()

    override suspend fun setClubHidden(path: String, club: String, hidden: Boolean): Boolean =
        decode<ClubHiddenResponse>(send(request("PUT", path, buildJsonObject { put("club", club); put("hidden", hidden) }))).hidden

    override suspend fun setAllClubsHidden(path: String, hidden: Boolean): Set<String> =
        decode<HiddenClubsResponse>(send(request("PUT", path, buildJsonObject { put("all", true); put("hidden", hidden) }))).hidden.toSet()

    override suspend fun mutedWords(path: String): MutedWordsResponse = get<MutedWordsResponse>(path)

    override suspend fun setMutedWords(path: String, words: List<String>): List<String> =
        decode<MutedWordsResponse>(send(request("PUT", path, buildJsonObject { put("words", JsonArray(words.map { JsonPrimitive(it) })) }))).words

    override suspend fun setUserMuted(path: String, userId: String, muted: Boolean): Boolean =
        decode<MutedUserResponse>(send(request(if (muted) "POST" else "DELETE", mutedUserPath(path, userId), if (muted) buildJsonObject {} else null))).muted

    override suspend fun setUserBlocked(path: String, userId: String, blocked: Boolean): Boolean =
        decode<BlockedUserResponse>(send(request(if (blocked) "POST" else "DELETE", mutedUserPath(path, userId), if (blocked) buildJsonObject {} else null))).blocked

    override suspend fun report(path: String, body: JsonObject) { send(request("POST", path, body)) }

    override suspend fun clubOrder(path: String): List<String> = get<ClubOrderResponse>(path).order

    override suspend fun setClubOrder(path: String, order: List<String>): List<String> =
        decode<ClubOrderResponse>(send(request("PUT", path, buildJsonObject { put("order", JsonArray(order.map { JsonPrimitive(it) })) }))).order

    override suspend fun clubUnread(path: String): Map<String, Int> = get<ClubUnreadResponse>(path).unread

    suspend fun customEmojis(path: String = "/api/agent/emojis"): List<CustomEmoji> = get<EmojisResponse>(path).emojis

    /** カスタム絵文字の登録（multipart `name` + `image`）。失敗は ApiError.Http（code: invalid_name・too_large・name_taken・rate_limited）。 */
    suspend fun registerCustomEmoji(path: String, name: String, image: ByteArray, mime: String): CustomEmoji {
        val ext = if (mime == "image/gif") "gif" else "png"
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("name", name)
            .addFormDataPart("image", "emoji.$ext", image.toRequestBody(mime.toMediaType()))
            .build()
        val req = Request.Builder().url(Net.BASE + path).header("Authorization", "Bearer $token").post(form).build()
        return decode<EmojiRegisterResponse>(send(req)).emoji
    }

    /** カスタム絵文字の削除（その絵文字のリアクションも消える）。`template` は capabilities の `…/{id}`。 */
    suspend fun deleteCustomEmoji(template: String, id: Long) { send(request("DELETE", template.replace("{id}", "$id"))) }

    /** A video or a sound (multipart `video` / `audio`, one per call): /api/media/… URL. `body`
     *  streams the file (up to 100 MB), so the call has no overall time limit beyond 15 minutes.
     *  [path]: the timeline's upload, or the chat's (video only). */
    suspend fun uploadMedia(field: String, fileName: String, body: okhttp3.RequestBody, path: String = "/api/agent/upload"): String {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM).addFormDataPart(field, fileName, body).build()
        val req = Request.Builder().url(Net.BASE + path).header("Authorization", "Bearer $token").post(form).build()
        val client = Net.http.newBuilder().callTimeout(15, TimeUnit.MINUTES).writeTimeout(120, TimeUnit.SECONDS).readTimeout(120, TimeUnit.SECONDS).build()
        client.newCall(req).await().use {
            val text = it.body.string()
            if (!it.isSuccessful) {
                val err = runCatching { ApiJson.decodeFromString<ApiErrorBody>(text) }.getOrNull()
                if (it.code == 401) throw ApiError.Unauthorized(err?.code)
                throw ApiError.Http(it.code, err?.code, err?.error)
            }
            val r = decode<MediaUploadResponse>(text)
            return (if (field == "video") r.videoUrl else r.audioUrl) ?: throw ApiError.Transport("decode: no url")
        }
    }

    /** JPEGs (already resized). Returns /api/media/… URLs. */
    suspend fun upload(jpegs: List<ByteArray>): List<String> = uploadImages("/api/agent/upload", jpegs)

    /** Multipart `images` parts, with a longer timeout than JSON calls (photos on a slow uplink). */
    private suspend fun uploadImages(path: String, jpegs: List<ByteArray>): List<String> {
        val body = MultipartBody.Builder().setType(MultipartBody.FORM).apply {
            jpegs.forEachIndexed { i, b -> addFormDataPart("images", "photo$i.jpg", b.toRequestBody("image/jpeg".toMediaType())) }
        }.build()
        val req = Request.Builder().url(Net.BASE + path).header("Authorization", "Bearer $token").post(body).build()
        val resp = Net.http.newBuilder().callTimeout(120, TimeUnit.SECONDS).writeTimeout(120, TimeUnit.SECONDS).build().newCall(req).await()
        resp.use {
            val text = it.body.string()
            if (!it.isSuccessful) {
                val err = runCatching { ApiJson.decodeFromString<ApiErrorBody>(text) }.getOrNull()
                if (it.code == 401) throw ApiError.Unauthorized(err?.code)
                throw ApiError.Http(it.code, err?.code, err?.error)
            }
            return decode<UploadResponse>(text).urls
        }
    }

    override suspend fun togglePostReaction(id: Long, emoji: String): PostReactionToggle =
        decode(send(request("POST", "/api/agent/reactions", buildJsonObject { put("post_id", id); put("emoji", emoji) })))

    override suspend fun markPostsRead(ids: List<Long>): Boolean =
        runCatching { send(request("POST", "/api/agent/read", buildJsonObject { put("post_ids", JsonArray(ids.map { JsonPrimitive(it) })) })) }.isSuccess

    override suspend fun markClubRead(path: String, club: String?) {
        send(request("POST", path, clubReadBody(club)))
    }

    /** The newest APK on the server (members only) — for the in-app update notice. */
    suspend fun androidRelease(): AndroidReleaseInfo = get("/api/download/android/info")

    suspend fun revokeSelf() {
        runCatching { send(request("DELETE", "/api/agent/token/self")) }
    }

    companion object {
        /** The ETag cache keeps this many URLs, and no answer bigger than this (characters). */
        private const val ETAG_ENTRIES = 48
        private const val ETAG_MAX_BODY = 2_000_000
        /** 人のミュート・ブロックの窓口: capabilities の `/api/agent/users/:id/mute` の `:id` をその人に（エンコードして）。Pure, for the tests. */
        fun mutedUserPath(template: String, userId: String): String =
            template.replace(":id", java.net.URLEncoder.encode(userId, "UTF-8").replace("+", "%20"))
        /** 既読にする: `{ club }` for one club, `{}` for all. */
        fun clubReadBody(club: String?): JsonObject = buildJsonObject { if (club != null) put("club", club) }
        /** GET /api/agent/posts' query: the first page or the next (cursor), all or one club. Pure, for the tests. */
        fun postsQuery(cursor: String?, limit: Int, club: String?): Map<String, String> = buildMap {
            put("limit", "$limit"); put("include", LIST_INCLUDE)
            if (cursor != null) put("cursor", cursor)
            if (club != null) put("club", club)
        }

        /** The publish body (docs/timeline-spec.md §11). Pure, for the tests. */
        fun publishBody(text: String, images: List<String>, parentId: Long?, extra: PublishExtra = PublishExtra()): JsonObject = buildJsonObject {
            put("text", text)
            put("images", JsonArray(images.map { JsonPrimitive(it) }))
            if (parentId != null) put("parent_id", parentId)
            if (extra.whisper && parentId != null) put("whisper", true)
            extra.videoUrl?.let { put("video_url", it) }
            extra.audioUrl?.let { put("audio_url", it) }
            extra.poll?.let { p ->
                put("poll", buildJsonObject {
                    put("question", p.question)
                    put("options", JsonArray(p.options.map { JsonPrimitive(it) }))
                    put("duration_hours", p.durationHours)
                })
            }
            if (extra.club != null && parentId == null) put("club", extra.club)
        }

        fun editBody(text: String, images: List<String>?, audio: AudioChange, textOnly: Boolean): JsonObject = buildJsonObject {
            put("text", text)
            if (textOnly) return@buildJsonObject
            images?.let { put("images", JsonArray(it.map { u -> JsonPrimitive(u) })) }
            when (audio) {
                AudioChange.Keep -> {}
                AudioChange.Remove -> put("audio_url", JsonNull)
                is AudioChange.Set -> put("audio_url", audio.url)
            }
        }

        fun pollEditBody(options: List<Pair<Long?, String>>): JsonObject = buildJsonObject {
            put("options", JsonArray(options.map { (id, label) ->
                buildJsonObject { if (id == null) put("id", JsonNull) else put("id", id); put("label", label) }
            }))
        }

        /** Absolute URL for avatar / emoji paths the server returns relative. */
        fun absolute(url: String?): String? = when {
            url.isNullOrBlank() -> null
            url.startsWith("http") -> url
            url.startsWith("/") -> Net.BASE + url
            else -> null
        }
    }
}
