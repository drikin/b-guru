package fm.backspace.bguru.chat

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** ☗ 将棋 (docs/shogi-spec.md) — the same model as the web's lib/shogi-client.ts. Main thread.
 *  The server is the referee: a move shows on the board at once (the board keeps it as
 *  「送信中」) and is settled by the reply or the stream; a 409 brings the newest game back. */
class ShogiStore(private val api: ApiClient, context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("shogi", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** On for this member (capabilities.features.shogi.enabled). */
    var enabled by mutableStateOf(false); private set
    /** May start / accept / play (the chat scope). */
    var canPlay by mutableStateOf(false); private set
    /** 🐶 ビーグルと対局 (practice) is on (capabilities.shogi.beagle). */
    var beagle by mutableStateOf(false); private set
    var basePath = "/api/agent/shogi"; private set
    /** 🧩 練習問題（詰将棋・手筋）. Not a game: open any time. */
    val puzzles by lazy { ShogiPuzzleStore(api, { basePath }, { demo }) }
    /** 🔍 盤で振り返り: my turning points of an ended game. */
    val reviews by lazy { ShogiReviewStore(api, { basePath }, { demo }) }
    var boardUrl = "/shogi-board/index.html"; private set

    var me by mutableStateOf<String?>(null); private set
    /** May accept my own open game (a test game against myself; GET games' me.self_play). */
    var selfPlay by mutableStateOf(false); private set
    var games by mutableStateOf<List<ShogiGame>>(emptyList()); private set
    /** 「☗ 将棋」 is the selected mode at the top of the chat. */
    var open by mutableStateOf(false)
    /** The game on the board (null = the lobby). */
    var selectedId by mutableStateOf<Long?>(null); private set
    var detail by mutableStateOf<ShogiGame?>(null); private set
    var busy by mutableStateOf(false); private set
    var notice by mutableStateOf<String?>(null)
    /** Server clock − this device's clock. */
    var skew by mutableLongStateOf(0L); private set
    /** Bumped when a notification / the chat card asks for the shogi screen (MainScreen shows the chat page). */
    var revealTick by mutableIntStateOf(0); private set

    /** ビーグルの実況: the newest per game (stream `shogi_commentary` + GET games/{id}). Shown in the board's band. */
    var commentaries by mutableStateOf<Map<Long, ShogiCommentary>>(emptyMap()); private set
    /** capabilities.features.shogi.commentary (informational: any commentary that arrives is shown). */
    var commentaryOn by mutableStateOf(false); private set

    fun commentaryFor(id: Long): ShogiCommentary? = commentaries[id]

    var confirmMove by mutableStateOf(prefs.getBoolean("confirmMove", false)); private set
    var moveHints by mutableStateOf(prefs.getBoolean("moveHints", true)); private set

    /** The chat is in the foreground (its stream is up): only then do we send the watch signal. */
    var foreground = false

    /** Debug only: local sample games, nothing goes out. */
    var demo = false; private set

    fun configure(caps: Capabilities?) {
        val on = caps?.shogiEnabled == true
        enabled = on
        canPlay = caps?.canPlayShogi == true
        beagle = caps?.shogiBeagle == true
        commentaryOn = caps?.shogiCommentary == true
        caps?.let { basePath = it.shogiPath; boardUrl = it.shogiBoardUrl }
        if (!on) { open = false; selectedId = null; detail = null; games = emptyList(); commentaries = emptyMap(); return }
        load()
    }

    val selected: ShogiGame?
        get() = selectedId?.let { id -> detail?.takeIf { it.id == id } ?: games.firstOrNull { it.id == id } }

    fun myColorIn(g: ShogiGame) = ShogiLogic.myColor(g, me)

    /** Things waiting for me: offers to me + my games where it is my turn (the ☗ badge). */
    val waitingCount: Int
        get() = games.count { (it.status == "offered" && it.invitee?.userId == me) || (it.isActive && myColorIn(it) == it.turn) }

    val liveCount: Int get() = games.count { it.isActive }

    // MARK: loading

    fun load() {
        if (demo || !enabled) return
        scope.launch {
            try {
                val (status, r) = api.shogiGames(basePath)
                if (status == 404) { enabled = false; open = false; return@launch }
                if (status != 200 || r == null) return@launch
                me = r.me?.userId ?: me
                selfPlay = r.me?.selfPlay == true
                val list = r.games ?: emptyList()
                games = list.map { g -> games.firstOrNull { it.id == g.id && it.moves != null }?.let { old -> g.copy(moves = old.moves, kifUrl = old.kifUrl) } ?: g }
                list.firstOrNull()?.let { skew = ShogiLogic.skewOf(it.serverNow, System.currentTimeMillis(), skew) }
                selectedId?.let { loadDetail(it) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // offline: keep what we have; the stream's `ready` loads again
            }
        }
    }

    private fun loadDetail(id: Long) {
        if (demo) return
        scope.launch {
            try {
                val (status, r) = api.shogiGame(id, basePath)
                val g = r?.game
                if (status != 200 || g == null) {
                    if (selectedId == id) { detail = null; notice = r?.error ?: "対局が見つかりません" }
                    return@launch
                }
                if (selectedId != id) return@launch
                detail = g
                games = ShogiLogic.upsert(games, g)
                // The newest commentary (opened mid-game, reloaded, reconnected); older servers send none.
                ShogiLogic.latestCommentary(g)?.let { commentaries = ShogiLogic.mergeCommentary(commentaries, it) }
                skew = ShogiLogic.skewOf(g.serverNow, System.currentTimeMillis(), skew)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) { }
        }
    }

    /** The stream's `event: shogi`. */
    fun apply(data: String) {
        val e = ShogiLogic.parseEvent(data) ?: return
        applyGame(e.action, e.game!!)
    }

    /** The stream's `event: shogi_commentary` (only members with ビーグルの実況 get it). */
    fun applyCommentary(data: String) {
        val c = ShogiLogic.parseCommentaryEvent(data) ?: return
        commentaries = ShogiLogic.mergeCommentary(commentaries, c)
    }

    private fun applyGame(action: String, g: ShogiGame) {
        val before = games.firstOrNull { it.id == g.id }
        games = ShogiLogic.upsert(games, g)
        skew = ShogiLogic.skewOf(g.serverNow, System.currentTimeMillis(), skew)
        if (action == "offer" && g.invitee?.userId == me) {
            notice = "${g.creator.name} さんから対局の申し込みが届きました"
        }
        // My offer was accepted: open that board (if the lobby is what is showing).
        if (g.isActive && before != null && !before.isActive && myColorIn(g) != null && selectedId == null) {
            notice = "対局が始まりました"
            select(g.id)
            return
        }
        val d = detail
        if (d != null && d.id == g.id) {
            val merged = ShogiLogic.mergeDetail(d, g)
            if (merged != null) detail = merged else loadDetail(g.id)
        }
    }

    // MARK: navigation

    fun select(id: Long?) {
        if (id != selectedId) reviews.open = false
        selectedId = id
        detail = detail?.takeIf { it.id == id }
        if (id != null) {
            if (demo) detail = games.firstOrNull { it.id == id }
            else loadDetail(id)
        }
    }

    /** From the chat card or a notification: the shogi screen at that game. */
    fun openGame(id: Long) {
        open = true
        select(id)
        revealTick++
    }

    fun setSettings(confirm: Boolean = confirmMove, hints: Boolean = moveHints) {
        confirmMove = confirm
        moveHints = hints
        prefs.edit().putBoolean("confirmMove", confirm).putBoolean("moveHints", hints).apply()
    }

    // MARK: actions

    private fun act(work: suspend () -> Pair<Int, ShogiReply?>, onOk: (Int, ShogiGame?) -> Unit = { _, _ -> }) {
        if (busy) return
        busy = true
        notice = null
        scope.launch {
            try {
                val (status, r) = work()
                r?.game?.let { applyGame("state", it) }
                if (status == 409 && r?.code == "busy") {
                    // One game at a time, site-wide: someone else's open / offered / active game is up.
                    val g = r.game
                    if (g != null) select(g.id)
                    notice = if (g != null) r.error ?: "対局は 1 局ずつです" else "対局は 1 局ずつです。募集中の対局を受けるか、対局中なら観戦してください"
                } else if (status >= 400) notice = r?.error ?: "うまくいきませんでした"
                else onOk(status, r?.game)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Unauthorized) {
                notice = "ログインし直してください"
            } catch (_: Exception) {
                notice = "通信できませんでした"
            } finally {
                busy = false
            }
        }
    }

    /** The one game on the site (docs/shogi-spec.md: one at a time, first come first served):
     *  open, offered or active. While there is one, nobody can start another. */
    val liveGame: ShogiGame?
        get() = ShogiLogic.liveGame(games)

    fun create(mode: String, inviteeUserId: String? = null, rematchOf: Long? = null, inviteeName: String? = null) {
        if (demo && liveGame != null) { notice = "対局は 1 局ずつです（デモ）"; select(liveGame!!.id); return }
        if (demo) { demoCreate(mode, inviteeUserId, inviteeName, rematchOf); return }
        act({ api.shogiCreate(mode, inviteeUserId, rematchOf, basePath) }) { _, g ->
            notice = if (g?.status == "offered") "${g.invitee?.name ?: "相手"} さんに申し込みました" else "募集しました（15 分）"
        }
    }

    /** ビーグル戦: starts at once (no offer / accept), active from the reply; opens its board.
     *  `rematchOf`: もう一局 (sides swapped). */
    fun startBeagle(mode: String, rematchOf: Long? = null) {
        if (demo) { demoBeagle(mode, rematchOf); return }
        act({ api.shogiCreate(mode, null, rematchOf, basePath, opponent = "beagle") }) { _, g ->
            if (g != null) { notice = "ビーグルとの対局が始まりました（先後は振り駒）"; select(g.id) }
        }
    }

    fun accept(id: Long) {
        if (demo) { demoAccept(id); return }
        act({ api.shogiAction(id, "accept", basePath) }) { _, _ -> select(id) }
    }

    fun decline(id: Long) = if (demo) demoEnd(id, "closed", "declined") else act({ api.shogiAction(id, "decline", basePath) })
    fun cancel(id: Long) = if (demo) demoEnd(id, if (games.firstOrNull { it.id == id }?.isActive == true) "ended" else "closed", if (games.firstOrNull { it.id == id }?.isActive == true) "aborted" else "cancelled") else act({ api.shogiAction(id, "cancel", basePath) })
    fun resign(id: Long) = if (demo) demoResign(id) else act({ api.shogiAction(id, "resign", basePath) })

    /** ☗ コーチの 💡 ヒント (POST games/{id}/hint, ビーグル戦の自分の番). The answer comes back as the
     *  commentary band (source coach) over the stream; only a failure is shown here. */
    fun hint(id: Long) {
        val g = games.firstOrNull { it.id == id } ?: return
        if (demo) {
            commentaries = ShogiLogic.mergeCommentary(commentaries, ShogiCommentary(g.id, g.ply, g.lastMove?.label ?: "",
                "まだ玉が薄いわん。攻める前に、金銀で玉を囲うのが先だわん", evalCp = null, source = "coach", at = Instant.now().toString()))
            return
        }
        scope.launch {
            val r = try { api.shogiAction(id, "hint", basePath) } catch (e: CancellationException) { throw e } catch (e: ApiError.Unauthorized) { notice = "ログインし直してください"; return@launch } catch (_: Exception) { null }
            if (r == null) notice = "通信できませんでした。もう一度押してください"
            else if (r.first >= 400) notice = r.second?.error ?: "ヒントを出せませんでした"
        }
    }

    /** The board sent a move. Expected ply = the ply the board was showing. Sent once more with
     *  the same client_move_id if the reply is lost (the server never plays it twice). */
    fun move(id: Long, usi: String, label: String, expectedPly: Int) {
        if (demo) { demoMove(id, usi, label); return }
        val clientMoveId = UUID.randomUUID().toString().replace("-", "")
        scope.launch {
            var reply: Pair<Int, ShogiReply?>? = null
            for (attempt in 0..1) {
                try {
                    reply = api.shogiMove(id, usi, expectedPly, clientMoveId, basePath)
                    break
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ApiError.Unauthorized) {
                    notice = "ログインし直してください"; break
                } catch (_: Exception) { }
            }
            val r = reply
            if (r == null) {
                notice = "通信できませんでした。もう一度指してください"
                // Puts the board back (a state message drops the board's 「送信中」 move).
                refreshBoard()
                loadDetail(id)
                return@launch
            }
            r.second?.game?.let { applyGame("state", it) }
            if (r.first >= 400) {
                notice = r.second?.error ?: "その手は指せませんでした"
                refreshBoard()
                loadDetail(id)
            }
        }
    }

    /** Bumped to make the board take the state again (after a refused move). */
    var boardEpoch by mutableIntStateOf(0); private set
    private fun refreshBoard() { boardEpoch++ }

    /** 観戦中の合図 (every 30 s while watching; players do not send it). */
    fun watch(id: Long) {
        if (demo || !foreground) return
        scope.launch {
            runCatching { api.shogiAction(id, "watch", basePath) }.getOrNull()?.second?.spectators?.let { n ->
                games = games.map { if (it.id == id) it.copy(spectators = n) else it }
                detail = detail?.let { if (it.id == id) it.copy(spectators = n) else it }
            }
        }
    }

    fun close() = scope.cancel()

    // MARK: demo (`--ez demo true`): nothing leaves the device

    /** `scenario` (`--es demo_shogi_game`): play (me vs mazzo, default) / watch / offer / open / none. */
    fun loadDemo(meId: String, meName: String, scenario: String = "play") {
        demo = true
        enabled = true
        canPlay = true
        beagle = true
        selfPlay = true
        me = meId
        val now = Instant.now()
        val iso = { ms: Long -> now.minusMillis(ms).toString() }
        fun p(id: String, name: String) = ShogiPlayer(id, name)
        val mine = listOf("7g7f", "3c3d", "2g2f", "8c8d")
        val watched = listOf("7g7f", "3c3d", "8h2b+", "3a2b", "B*4e")
        fun sfenAfter(moves: List<String>) = moves.fold(ShogiLogic.INITIAL_SFEN) { s, m -> ShogiLogic.applyUsi(s, m) ?: s }
        val labels = mapOf("8c8d" to "△8四歩", "B*4e" to "▲4五角打")
        val all = listOf(
            ShogiGame(12, "active", "blitz", creator = p("mazzo", "mazzo"), black = p(meId, meName), white = p("mazzo", "mazzo"),
                sfen = sfenAfter(mine), ply = 4, turn = "black", lastMove = ShogiLastMove("8c8d", labels["8c8d"]!!),
                clocks = ShogiClocks(571_000, 583_000, 30_000, 600_000), turnStartedAt = iso(4_000), serverNow = now.toString(),
                spectators = 3, createdAt = iso(120_000), startedAt = iso(110_000),
                moves = mine.mapIndexed { i, u -> ShogiMove(i + 1, u, "", sfenAfter(mine.take(i + 1))) }),
            ShogiGame(13, "active", "slow", creator = p("takuto", "takuto"), black = p("takuto", "takuto"), white = p("coban", "coban"),
                sfen = sfenAfter(watched), ply = 5, turn = "white", lastMove = ShogiLastMove("B*4e", labels["B*4e"]!!),
                turnStartedAt = iso(3_600_000), serverNow = now.toString(), spectators = 5, createdAt = iso(86_400_000), startedAt = iso(86_000_000)),
            ShogiGame(14, "offered", "slow", creator = p("NORIO", "NORIO TAKAHASHI"), invitee = p(meId, meName),
                serverNow = now.toString(), createdAt = iso(600_000), deadlineAt = now.plusSeconds(80_000).toString()),
            ShogiGame(15, "open", "blitz", creator = p("ちい", "ちい"), serverNow = now.toString(), createdAt = iso(60_000),
                deadlineAt = now.plusSeconds(840).toString()),
            ShogiGame(9, "ended", "blitz", creator = p(meId, meName), black = p("coban", "coban"), white = p(meId, meName),
                sfen = sfenAfter(watched), ply = 87, result = "white", endReason = "resign", serverNow = now.toString(),
                createdAt = iso(7_200_000), endedAt = iso(5_000_000)),
        )
        // One live game at a time (site-wide): the scenario picks which.
        val live = when (scenario) { "watch" -> 13L; "offer" -> 14L; "open" -> 15L; "none" -> -1L; else -> 12L }
        games = all.filter { it.isEnded || it.id == live }
        // ビーグルの実況 on the two games in play (the band under the board).
        commentaryOn = true
        commentaries = mapOf(
            12L to ShogiCommentary(12, 4, "△8四歩", "☖mazzoさんは飛車先を伸ばしたわん。☗ドリキンさんの次は2五歩が自然だわん。",
                evalCp = 35.0, best = ShogiLastMove("2f2e", "▲2五歩"), source = "ai", at = now.toString()),
            13L to ShogiCommentary(13, 5, "▲4五角打", "☗takutoさんの角打ちで両取りの形だわん！☖cobanさんは受けが難しいわん。",
                evalCp = 820.0, best = ShogiLastMove("8b8a", "△8一飛"), source = "ai", highlight = "reversal", at = now.toString()),
        )
    }

    /** The game the demo's chat card shows (the live one when it is in play). */
    val demoCardGame: Long? get() = games.firstOrNull { it.isActive }?.id

    private fun demoMove(id: Long, usi: String, label: String) {
        val g = games.firstOrNull { it.id == id } ?: return
        val next = ShogiLogic.applyUsi(g.sfen, usi) ?: run { refreshBoard(); return }
        val c = g.clocks?.let { cl ->
            val left = ShogiLogic.clockNow(g, 0, System.currentTimeMillis())
            if (g.turn == "black") cl.copy(blackMs = left?.blackMs ?: cl.blackMs) else cl.copy(whiteMs = left?.whiteMs ?: cl.whiteMs)
        }
        val ng = g.copy(sfen = next, ply = g.ply + 1, turn = if (g.turn == "black") "white" else "black",
            lastMove = ShogiLastMove(usi, label), clocks = c, turnStartedAt = Instant.now().toString(), serverNow = Instant.now().toString(),
            moves = (g.moves ?: emptyList()) + ShogiMove(g.ply + 1, usi, label, next))
        games = ShogiLogic.upsert(games, ng)
        if (detail?.id == id) detail = ng
        demoCommentary(ng, label)
    }

    /** Demo: the server's order — the template's text at once, the AI's text for the same move a little later. */
    private fun demoCommentary(g: ShogiGame, label: String) {
        val ply = g.ply
        val prev = commentaries[g.id]?.evalCp ?: 0.0
        val ev = prev + if (ply % 2 == 1) 60.0 else -40.0
        val mark = label.ifBlank { "${ply}手目" }
        commentaries = ShogiLogic.mergeCommentary(commentaries, ShogiCommentary(g.id, ply, label, "${mark}。形勢はほぼ互角だわん。",
            evalCp = ev, source = "template", at = Instant.now().toString()))
        scope.launch {
            kotlinx.coroutines.delay(1_500)
            commentaries = ShogiLogic.mergeCommentary(commentaries, ShogiCommentary(g.id, ply, label,
                "${mark}は落ち着いた一手だわん。ここから駒がぶつかりそうだわん（デモ）。", evalCp = ev, source = "ai", at = Instant.now().toString()))
        }
    }

    /** Demo: an active game against the beagle (it does not move in the demo: it keeps 「考え中」). */
    private fun demoBeagle(mode: String, rematchOf: Long?) {
        if (rematchOf == null && liveGame != null) { notice = "対局は 1 局ずつです（デモ）"; select(liveGame!!.id); return }
        val id = (games.maxOfOrNull { it.id } ?: 0L) + 1
        val meP = ShogiPlayer(me ?: "me", "ドリキン")
        val dog = ShogiPlayer("beagle", ShogiLogic.BEAGLE_NAME, "/icon-192.png")
        val prev = rematchOf?.let { r -> games.firstOrNull { it.id == r } }
        val meBlack = prev?.let { it.black?.userId != me } ?: true
        val now = Instant.now().toString()
        val g = ShogiGame(id, "active", mode, creator = meP, invitee = dog, black = if (meBlack) meP else dog, white = if (meBlack) dog else meP,
            clocks = if (mode == "blitz") ShogiClocks(600_000, 600_000, 30_000, 600_000) else null,
            turnStartedAt = now, serverNow = now, createdAt = now, startedAt = now, rematchOf = rematchOf, moves = emptyList())
        games = listOf(g) + games
        notice = "ビーグルとの対局が始まりました（デモ: ビーグルは指しません）"
        select(id)
    }

    private fun demoEnd(id: Long, status: String, reason: String, result: String? = null) {
        val g = games.firstOrNull { it.id == id } ?: return
        val ng = g.copy(status = status, endReason = reason, result = result, endedAt = Instant.now().toString())
        games = ShogiLogic.upsert(games, ng)
        if (detail?.id == id) detail = ng
    }

    private fun demoResign(id: Long) {
        val g = games.firstOrNull { it.id == id } ?: return
        demoEnd(id, "ended", "resign", if (myColorIn(g) == "black") "white" else "black")
    }

    private fun demoAccept(id: Long) {
        val g = games.firstOrNull { it.id == id } ?: return
        val meP = ShogiPlayer(me ?: "me", g.invitee?.name ?: "ドリキン")
        // My own open game (self-play test): I am both sides.
        val other = if (g.creator.userId == me) g.creator else meP
        val ng = g.copy(status = "active", black = g.creator, white = other, sfen = ShogiLogic.INITIAL_SFEN, ply = 0, turn = "black",
            clocks = if (g.mode == "blitz") ShogiClocks(600_000, 600_000, 30_000, 600_000) else null,
            turnStartedAt = Instant.now().toString(), startedAt = Instant.now().toString(), moves = emptyList())
        games = ShogiLogic.upsert(games, ng)
        select(id)
    }

    private fun demoCreate(mode: String, inviteeId: String?, inviteeName: String?, rematchOf: Long?) {
        val id = (games.maxOfOrNull { it.id } ?: 0L) + 1
        val meP = ShogiPlayer(me ?: "me", "ドリキン")
        val g = ShogiGame(id, if (inviteeId != null) "offered" else "open", mode, creator = meP,
            invitee = inviteeId?.let { ShogiPlayer(it, inviteeName ?: it) }, rematchOf = rematchOf,
            createdAt = Instant.now().toString(), serverNow = Instant.now().toString())
        games = listOf(g) + games
        notice = if (inviteeId != null) "${inviteeName ?: "相手"} さんに申し込みました（デモ: 送っていません）" else "募集しました（デモ: 送っていません）"
        if (rematchOf != null) select(null)
    }
}


// MARK: 🧩 練習問題（詰将棋・手筋）

data class ShogiPuzzle(val id: String, val kind: String, val n: Int, val tier: Int, val sfen: String, val side: String, val prompt: String)
data class ShogiPuzzleStats(val solved: Int, val streak: Int, val tier: Int)

/** The puzzles (src/lib/shogi-coach/puzzle-run.ts): GET puzzles/next, POST puzzles/{id}/move { moves } (all my moves
 *  from the start), /hint, /answer. Not a game: open any time. The answer and hints come in the board's coach band. */
class ShogiPuzzleStore(private val api: ApiClient, private val base: () -> String, private val demo: () -> Boolean) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    enum class Phase { LOADING, PLAY, BUSY, DONE, FAILED }

    var open by mutableStateOf(false)
    var puzzle by mutableStateOf<ShogiPuzzle?>(null); private set
    var stats by mutableStateOf<ShogiPuzzleStats?>(null); private set
    var sfen by mutableStateOf(""); private set
    var last by mutableStateOf<ShogiLastMove?>(null); private set
    var moves by mutableStateOf<List<String>>(emptyList()); private set
    var text by mutableStateOf(""); private set
    var phase by mutableStateOf(Phase.LOADING); private set
    /** Bumped when the board must get the position again (a wrong move is taken back). */
    var epoch by mutableIntStateOf(0); private set

    fun show() {
        open = true
        if (puzzle == null || phase == Phase.FAILED) next()
    }

    private fun str(o: JsonObject?, k: String) = (o?.get(k) as? JsonPrimitive)?.contentOrNull
    private fun int(o: JsonObject?, k: String) = (o?.get(k) as? JsonPrimitive)?.intOrNull
    private fun statsOf(o: JsonObject?) = (o?.get("stats") as? JsonObject)?.let { ShogiPuzzleStats(int(it, "solved") ?: 0, int(it, "streak") ?: 0, int(it, "tier") ?: 1) }

    private suspend fun call(method: String, path: String, body: JsonObject? = null): Pair<Int, JsonObject?> =
        try { api.shogiPuzzle(method, path, body, base()) } catch (e: CancellationException) { throw e } catch (_: Exception) { 0 to null }

    fun next() {
        phase = Phase.LOADING
        if (demo()) {
            start(ShogiPuzzle("demo", "tsume", 1, 1, DEMO_SFEN, "black", "🧩 1手詰め（先手）。王手の連続で玉を詰ませるわん"), ShogiPuzzleStats(0, 0, 1))
            return
        }
        scope.launch {
            val (status, o) = call("GET", "next")
            val p = o?.get("puzzle") as? JsonObject
            if (status != 200 || p == null) {
                text = if (status == 0) "通信できませんでした" else str(o, "error") ?: "問題を読み込めませんでした"
                phase = Phase.FAILED
                return@launch
            }
            start(ShogiPuzzle(str(p, "id") ?: "", str(p, "kind") ?: "tsume", int(p, "n") ?: 1, int(p, "tier") ?: 1,
                str(p, "sfen") ?: "", str(p, "side") ?: "black", str(p, "prompt") ?: ""), statsOf(o))
        }
    }

    private fun start(p: ShogiPuzzle, s: ShogiPuzzleStats?) {
        puzzle = p; stats = s; sfen = p.sfen; last = null; moves = emptyList(); text = p.prompt; phase = Phase.PLAY; epoch++
    }

    fun play(usi: String) {
        val p = puzzle ?: return
        if (phase != Phase.PLAY) { epoch++; return }
        val all = moves + usi
        phase = Phase.BUSY
        if (demo()) {
            if (usi == "G*5b") { moves = all; last = ShogiLastMove(usi, "▲5二金打"); text = "⭕ 詰みだわん！ 1手詰め、正解"; phase = Phase.DONE }
            else { text = "❌ その王手だと逃げられてしまうわん。もう一度"; phase = Phase.PLAY; epoch++ }
            return
        }
        scope.launch {
            val (status, o) = call("POST", "${p.id}/move", buildJsonObject { putJsonArray("moves") { all.forEach { add(JsonPrimitive(it)) } } })
            val result = str(o, "result")
            if (status != 200 || result == null) {
                text = if (status == 0) "通信できませんでした。もう一度指してください" else str(o, "error") ?: "答え合わせができませんでした"
                phase = Phase.PLAY; epoch++
                return@launch
            }
            text = str(o, "text") ?: ""
            val lm = (o?.get("last_move") as? JsonObject)?.let { ShogiLastMove(str(it, "usi") ?: "", str(it, "label") ?: "") }
            when (result) {
                "continue" -> { moves = all; sfen = str(o, "sfen") ?: sfen; last = lm; phase = Phase.PLAY }
                "solved" -> { moves = all; sfen = str(o, "sfen") ?: sfen; last = lm; statsOf(o)?.let { stats = it }; phase = Phase.DONE }
                else -> phase = Phase.PLAY
            }
            epoch++
        }
    }

    fun hint() {
        val p = puzzle ?: return
        if (phase != Phase.PLAY) return
        if (demo()) { text = "💡 持ち駒の金を打つ王手から始めるわん"; return }
        scope.launch {
            val (status, o) = call("POST", "${p.id}/hint", buildJsonObject { putJsonArray("moves") { moves.forEach { add(JsonPrimitive(it)) } } })
            text = if (status == 200) str(o, "text") ?: "" else str(o, "error") ?: "ヒントを出せませんでした"
        }
    }

    fun answer() {
        val p = puzzle ?: return
        if (phase != Phase.PLAY) return
        if (demo()) { text = "答えは ▲5二金打 まで、詰みだわん"; phase = Phase.DONE; return }
        scope.launch {
            val (status, o) = call("POST", "${p.id}/answer", buildJsonObject { putJsonArray("moves") { moves.forEach { add(JsonPrimitive(it)) } } })
            val t = str(o, "text")
            if (status == 200 && t != null) { text = t; phase = Phase.DONE }
        }
    }

    /** The coach band (🎓) under the board. */
    val commentary: ShogiCommentary?
        get() = if (text.isEmpty()) null else ShogiCommentary(gameId = 0, ply = moves.size, moveLabel = "", text = text, evalCp = null, source = "coach", at = "")

    companion object {
        const val DEMO_SFEN = "4k4/9/4P4/9/9/9/9/9/K8 b G 1"
        val TIER_NAMES = listOf("", "入門", "初級", "中級", "上級")
    }
}

// MARK: 🔍 盤で振り返り

data class ShogiReviewMoment(
    val ply: Int,
    val side: String,
    val played: ShogiLastMove,
    val best: ShogiLastMove?,
    val sfenBefore: String,
    val lastBefore: ShogiLastMove?,
    val sfenPlayed: String,
    val sfenBest: String?,
    val textPlayed: String,
    val textBest: String?,
)

/** My turning points of an ended game on the board (the web's ReviewView.tsx): one moment at a time, the position
 *  before / after my move / after the better move. Read only (GET games/{id}/review). */
class ShogiReviewStore(private val api: ApiClient, private val base: () -> String, private val demo: () -> Boolean) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    enum class Show { BEFORE, PLAYED, BEST }

    var open by mutableStateOf(false)
    var gameId by mutableStateOf<Long?>(null); private set
    var moments by mutableStateOf<List<ShogiReviewMoment>?>(null); private set
    var summary by mutableStateOf(""); private set
    var failure by mutableStateOf<String?>(null); private set
    var index by mutableIntStateOf(0); private set
    var show by mutableStateOf(Show.PLAYED)

    private fun str(o: JsonObject?, k: String) = (o?.get(k) as? JsonPrimitive)?.contentOrNull
    private fun move(o: JsonObject?, k: String) = (o?.get(k) as? JsonObject)?.let { ShogiLastMove(str(it, "usi") ?: "", str(it, "label") ?: "") }

    /** Loads every time it opens (a game between people is reviewed after it ends: 「作っているところ」 changes). */
    fun show(id: Long) {
        open = true
        gameId = id; moments = null; failure = null; index = 0; show = Show.PLAYED
        if (demo()) { moments = listOf(DEMO); summary = "分かれ目は 1 か所だわん。「次の場面」で順に見よう"; return }
        scope.launch {
            val (status, o) = try { api.shogiReview(id, base()) } catch (e: CancellationException) { throw e } catch (_: Exception) { 0 to null }
            if (gameId != id) return@launch
            val r = o?.get("review") as? JsonObject
            if (status != 200 || r == null) {
                failure = if (status == 0) "通信できませんでした" else str(o, "error") ?: "振り返りを読み込めませんでした"
                return@launch
            }
            summary = str(r, "summary") ?: ""
            moments = (r["moments"] as? JsonArray).orEmpty().mapNotNull { e ->
                val m = e as? JsonObject ?: return@mapNotNull null
                val played = move(m, "played") ?: return@mapNotNull null
                ShogiReviewMoment(
                    ply = (m["ply"] as? JsonPrimitive)?.intOrNull ?: 0, side = str(m, "side") ?: "black", played = played, best = move(m, "best"),
                    sfenBefore = str(m, "sfen_before") ?: return@mapNotNull null, lastBefore = move(m, "last_before"),
                    sfenPlayed = str(m, "sfen_played") ?: return@mapNotNull null, sfenBest = str(m, "sfen_best"),
                    textPlayed = str(m, "text_played") ?: "", textBest = str(m, "text_best"),
                )
            }
        }
    }

    val moment: ShogiReviewMoment? get() = moments?.getOrNull(index)

    fun go(delta: Int) {
        val n = moments?.size ?: return
        index = (index + delta).coerceIn(0, (n - 1).coerceAtLeast(0)); show = Show.PLAYED
    }

    /** The position, the marked move and the words for what is shown. */
    fun view(): Triple<String, ShogiLastMove?, String>? {
        val m = moment ?: return null
        return when {
            show == Show.BEFORE -> Triple(m.sfenBefore, m.lastBefore, "📍 ${m.ply}手目の前の局面だわん。自分ならどう指す？")
            show == Show.BEST && m.sfenBest != null -> Triple(m.sfenBest, m.best, m.textBest ?: m.textPlayed)
            else -> Triple(m.sfenPlayed, m.played, m.textPlayed)
        }
    }

    companion object {
        val DEMO = ShogiReviewMoment(
            ply = 1, side = "black", played = ShogiLastMove("5g5f", "▲5六歩"), best = ShogiLastMove("7g7f", "▲7六歩"),
            sfenBefore = "lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1", lastBefore = null,
            sfenPlayed = "lnsgkgsnl/1r5b1/ppppppppp/9/9/4P4/PPPP1PPPP/1B5R1/LNSGKGSNL w - 2",
            sfenBest = "lnsgkgsnl/1r5b1/ppppppppp/9/9/2P6/PP1PPPPPP/1B5R1/LNSGKGSNL w - 2",
            textPlayed = "📍 1手目 ▲5六歩（−3.0）。「良かった手」で▲7六歩を見てみよう",
            textBest = "💡 1手目は ▲7六歩 が良かったわん（指したのは ▲5六歩）",
        )
    }
}
