package fm.backspace.bguru.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/*
 * ⚑ 通報・⃠ ブロック（オーナー 2026-12-28「案どおり作って」。サーバは src/lib/reports.ts・blocks.ts）。
 * 通報は管理者だけに届き、相手には知らせない。ブロックは投稿・チャット・DM・知らせを出さず、1 対 1 の DM は両方向とも止まる。
 * 状態は TimelineStore（どの画面からも同じ 1 つ）、窓は MainScreen の ReportBlockDialogs が出す。
 */

/** 通報するもの。`kind`: post・chat・dm・gdm は `id`、user（プロフィール）は `userId` で送る。 */
data class ReportTarget(
    val kind: String,
    val id: Long,
    val userId: String?,
    val name: String,
    val avatar: String? = null,
    val text: String = "",
    val images: Int = 0,
    val video: Boolean = false,
    val audio: Boolean = false,
    /** もうブロックしている（送ったあとに「ブロック…」を出さない）。 */
    val blocked: Boolean = false,
) {
    val isDM: Boolean get() = kind == "dm" || kind == "gdm"
    /** 窓に出す始めの部分（一覧の行ごとには作らない: 窓を開いたときだけ）。 */
    val excerpt: String by lazy { LatestReply.excerpt(text, images, video, audio) }
}

/** 開いている通報の窓の中身（TimelineStore が持つので、画面を回しても消えない）。 */
class ReportDraft(val target: ReportTarget) {
    var reason by mutableStateOf<String?>(null)
    var detail by mutableStateOf("")
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var sent by mutableStateOf(false)
}

/** ブロックした・外した知らせ（同じ人を続けて変えても、毎回べつのもの）。 */
class BlockChange(val userId: String, val blocked: Boolean)

/** 純粋な決まり（ReportBlockTest）。 */
object ReportBlockRules {
    const val DETAIL_MAX = 500
    /** サーバの BLOCKED_LINE と同じ文。 */
    const val BLOCKED_LINE = "ブロック中の人の発言です"

    /** ビーグル・番組の自動投稿（サーバの SYSTEM_EMAIL）: 通報もブロックもできない。 */
    fun isSystem(name: String?, avatar: String?) = name?.trim() == GDMLogic.BEAGLE_NAME || avatar?.endsWith("/icon-192.png") == true

    fun of(p: Post): ReportTarget? =
        if (p.isAuthor || p.id <= 0 || isSystem(p.authorName, p.authorAvatar)) null
        else ReportTarget("post", p.id, p.authorId, p.authorName ?: "会員", p.authorAvatar,
            p.text, p.images.size, p.videoUrl != null, p.audioUrl != null)

    fun of(row: ChatRow): ReportTarget? {
        val m = row.message
        // kind のあるもの（ビーグル・部室の出入り・☗）は人の発言ではない。
        if (m.isAuthor || m.id <= 0 || row.state != SendState.SENT || m.kind != null || isSystem(m.authorName, m.avatar)) return null
        return ReportTarget("chat", m.id, m.authorId, m.authorName ?: "会員", m.avatar, m.visibleBody, m.images.size, m.videoUrl != null)
    }

    fun of(row: DMRow, peer: DMPeer): ReportTarget? {
        val m = row.message
        if (m.isAuthor || m.id <= 0 || row.state != SendState.SENT || isSystem(peer.name, peer.avatar)) return null
        return ReportTarget("dm", m.id, peer.userId, peer.displayName, peer.avatar, m.body, m.images.size)
    }

    fun of(row: GRow): ReportTarget? {
        val m = row.message
        if (m.isAuthor || m.isSystem || m.isBeagle || m.id <= 0 || row.state != SendState.SENT) return null
        return ReportTarget("gdm", m.id, m.fromId, m.senderName, m.fromAvatar, m.body, m.images.size)
    }

    /** POST {reports} の中身。 */
    fun body(t: ReportTarget, reason: String, detail: String): JsonObject = buildJsonObject {
        put("kind", t.kind)
        if (t.kind == "user") put("user_id", t.userId ?: "") else put("id", t.id)
        put("reason", reason)
        detail.trim().take(DETAIL_MAX).takeIf { it.isNotEmpty() }?.let { put("detail", it) }
    }

    /** だめだった理由: サーバの言葉をそのまま（回数の上限も通報の文で返ってくる）。 */
    fun errorText(e: Throwable, fallback: String): String =
        (e as? ApiError.Http)?.serverMessage?.takeIf { it.isNotBlank() } ?: PostActions.errorText(e, fallback)

    // ブロックした直後に、読み直しを待たず画面から外す。

    fun posts(list: List<Post>, userId: String): List<Post> = list.filterNot { it.authorId == userId }

    /** その人の発言を外し、その人への返信の引用は「消えました」の形に（サーバと同じ）。引用に ID は無いので、
     *  手元の発言の番号か名前で見る。変えた行は sig を消し、次の読み直しで確かめる。 */
    fun chat(rows: List<ChatRow>, userId: String, name: String?): List<ChatRow> {
        val (theirs, rest) = rows.partition { it.message.authorId == userId && !it.message.isAuthor }
        val ids = theirs.map { it.message.id }.toSet()
        return rest.map { r ->
            val to = r.message.replyTo
            if (to != null && !to.gone && (to.id in ids || (!name.isNullOrBlank() && to.authorName == name)))
                r.copy(message = r.message.copy(replyTo = ChatReplyRef(to.id), sig = null))
            else r
        }
    }

    /** グループの発言はサーバと同じ 1 行にする（kind "system" = 小さな行・メニューなし）。 */
    fun group(m: GMessage, userId: String): GMessage =
        if (m.fromId != userId || m.isAuthor || m.isSystem) m
        else GMessage(m.id, m.groupId, "system", body = BLOCKED_LINE, createdAt = m.createdAt)

    fun summaries(list: List<GroupSummary>, userId: String): List<GroupSummary> =
        list.map { s -> s.copy(lastMessage = s.lastMessage?.let { group(it, userId) }) }
}

// MARK: 画面

/** 長押しメニューの「⚑ 通報…」の動き。出せないとき（自分のもの・ビーグル・古いサーバ）は null。 */
@Composable
internal fun reportAction(t: ReportTarget?): (() -> Unit)? {
    val session = App.session(LocalContext.current)
    val timeline = session.timeline
    if (t == null || timeline == null || session.store?.capabilities?.reportsPath == null) return null
    return remember(t, timeline) { { timeline.openReport(t) } }
}

/** メニューの最後の項目。 */
@Composable
internal fun ReportMenuItem(onReport: (() -> Unit)?, close: () -> Unit) {
    if (onReport != null) DropdownMenuItem(text = { Text("⚑ 通報…", color = MaterialTheme.colorScheme.error) }, onClick = { close(); onReport() })
}

@Composable
private fun redButton() = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error, contentColor = MaterialTheme.colorScheme.onError)

/** 通報の窓と、ブロックの確認（MainScreen が出す。チャット・DM・タイムラインのどこからでも同じ）。 */
@Composable
fun ReportBlockDialogs(timeline: TimelineStore, capabilities: Capabilities?) {
    SideEffect { timeline.capabilities = capabilities } // タイムラインの画面が出ていないとき（広い画面の DM など）も
    timeline.reporting?.let { ReportSheet(timeline, it, capabilities) }
    timeline.blocking?.let { BlockDialog(timeline, it) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ReportSheet(timeline: TimelineStore, d: ReportDraft, capabilities: Capabilities?) {
    val t = d.target
    val grey = MaterialTheme.colorScheme.onSurfaceVariant
    fun close() { timeline.reporting = null }
    ModalBottomSheet(onDismissRequest = ::close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        // 全体が送れる（横向きでキーボードが出ていても、下のボタンまで届く）。
        Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (d.sent) {
                Text("通報を送りました", style = MaterialTheme.typography.titleMedium)
                Text("管理者が確認します。", style = MaterialTheme.typography.bodyMedium)
                val user = t.userId?.takeIf { it.isNotBlank() && !t.blocked && capabilities?.blocksPath != null }?.let { MutedUser(it, t.name, t.avatar) }
                if (user != null) {
                    Text("この人をブロックすることもできます。", style = MaterialTheme.typography.bodyMedium)
                    Button(onClick = { close(); timeline.askBlock(user) }, colors = redButton(), modifier = Modifier.fillMaxWidth()) {
                        Text("${t.name} をブロック…", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                TextButton(onClick = ::close, modifier = Modifier.fillMaxWidth()) { Text("閉じる") }
                return@Column
            }
            Column {
                Text("通報する", style = MaterialTheme.typography.titleMedium)
                Text("管理者だけが見ます。相手には知らせません。", style = MaterialTheme.typography.bodySmall, color = grey)
            }
            Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f), RoundedCornerShape(10.dp)).padding(10.dp)) {
                Text(t.name, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (t.excerpt.isNotEmpty()) Text(t.excerpt, style = MaterialTheme.typography.bodySmall, color = grey, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
            if (t.isDM) Text("この 1 通だけが管理者に見えます。内容から、だれが通報したか相手に分かることがあります。", style = MaterialTheme.typography.bodySmall, color = grey)
            Column {
                capabilities?.reportReasons.orEmpty().forEach { r ->
                    val on = d.reason == r.key
                    Row(Modifier.fillMaxWidth().selectable(selected = on, enabled = !d.busy, role = Role.RadioButton) { d.reason = r.key }.padding(vertical = 12.dp, horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(r.label, Modifier.weight(1f))
                        if (on) Text("✓", color = AccentGreen, fontWeight = FontWeight.Bold)
                    }
                    HorizontalDivider()
                }
            }
            OutlinedTextField(
                value = d.detail,
                onValueChange = { d.detail = it.take(ReportBlockRules.DETAIL_MAX) },
                placeholder = { Text("くわしく（なくても送れます）") },
                enabled = !d.busy,
                minLines = 2,
                maxLines = 5,
                modifier = Modifier.fillMaxWidth(),
            )
            d.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            Column {
                Button(onClick = { timeline.sendReport(d) }, enabled = d.reason != null && !d.busy, colors = redButton(), modifier = Modifier.fillMaxWidth()) {
                    Text(if (d.busy) "送信中…" else "通報を送る")
                }
                TextButton(onClick = ::close, enabled = !d.busy, modifier = Modifier.fillMaxWidth()) { Text("キャンセル") }
            }
        }
    }
}

private val BLOCK_POINTS = listOf(
    "この人の投稿・チャット・DM が見えなくなり、知らせも来ません",
    "1 対 1 の DM は、お互いに送れなくなります。この人からグループに入れられることもありません",
    "この人からは、あなたの投稿とチャットは見えたままです",
    "相手には知らせません（DM が送れないことで気づく場合はあります）",
)

@Composable
private fun BlockDialog(timeline: TimelineStore, u: MutedUser) {
    val busy = timeline.blockBusy
    val context = LocalContext.current
    AlertDialog(
        onDismissRequest = { if (!busy) timeline.askBlock(null) },
        title = { Text("${u.name} をブロックしますか？", style = MaterialTheme.typography.titleLarge) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                BLOCK_POINTS.forEach { p ->
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { Text("・"); Text(p) }
                }
                Text("「NG ワード・ミュート・ブロック」でいつでも外せます。")
                timeline.blockError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            }
        },
        dismissButton = { TextButton(onClick = { timeline.askBlock(null) }, enabled = !busy) { Text("キャンセル") } },
        confirmButton = {
            Button(onClick = { Push.clearDMNotification(context, u.userId); timeline.setBlocked(u, true) }, enabled = !busy, colors = redButton()) {
                Text(if (busy) "ブロック中…" else "ブロックする")
            }
        },
    )
}

/** プロフィールの 🔇 の下: 「ブロック…」（ブロック中なら「ブロック中（外す）」、確認なし）と「通報…」。本人・ビーグル・古いサーバでは出さない。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ProfileReportBlock(timeline: TimelineStore, p: MemberProfile) {
    val caps = timeline.capabilities
    if (p.isSelf || ReportBlockRules.isSystem(p.name, p.avatar)) return
    val blocked = p.blocked
    val canBlock = blocked != null && caps?.blocksPath != null
    val canReport = caps?.reportsPath != null
    if (!canBlock && !canReport) return
    val red = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)
    val user = MutedUser(p.userId, p.name, p.avatar)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        if (canBlock) OutlinedButton(onClick = { if (blocked == true) timeline.setBlocked(user, false) else timeline.askBlock(user) }, enabled = !timeline.blockBusy, colors = red) {
            Text(if (blocked == true) "ブロック中（外す）" else "ブロック…")
        }
        if (canReport) OutlinedButton(onClick = { timeline.openReport(ReportTarget("user", 0, p.userId, p.name, p.avatar, blocked = blocked == true)) }, colors = red) { Text("通報…") }
        if (timeline.blockBusy) CircularProgressIndicator(Modifier.padding(4.dp), strokeWidth = 2.dp)
    }
    timeline.blockError?.takeIf { timeline.blocking == null }?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
}
