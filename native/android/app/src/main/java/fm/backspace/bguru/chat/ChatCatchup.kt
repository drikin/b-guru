package fm.backspace.bguru.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/** 🐶 チャットの「読んでいない間のまとめ」 (オーナー 2026-12-28, POST /api/agent/chat/catchup): offered at the
 *  「ここから未読」 line when many messages were unread on opening. Only the member who pressed sees it. */
data class ChatCatchup(
    /** Everything after this message is unread (the read cursor when the chat came on screen). */
    val afterId: Long,
    /** The message the 「ここから未読」 line stands above. */
    val markerId: Long,
    val state: State = State.Offer,
) {
    sealed interface State {
        data object Offer : State
        data object Loading : State
        data class Done(val text: String) : State
        data class Failed(val message: String) : State
    }

    companion object {
        const val DEFAULT_MIN = 10
        const val FAILED_TEXT = "まとめを作れませんでした。もう一度試してください"

        /** Nothing for a few messages: reading them is quicker. */
        fun offer(afterId: Long, markerId: Long, unread: Int, min: Int): ChatCatchup? =
            if (unread >= min) ChatCatchup(afterId, markerId) else null

        /** The server's reason when it helps (今日の分は終わり, 作っている途中…), else the plain line. */
        fun failure(status: Int?, message: String?): String =
            if ((status == 429 || status == 409) && !message.isNullOrBlank()) message else FAILED_TEXT
    }
}

@Composable
internal fun CatchupCard(c: ChatCatchup, onLoad: () -> Unit, onClose: () -> Unit) {
    val green = Color(0xFF16A34A)
    Surface(color = green.copy(alpha = 0.10f), shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp)) {
        Column(Modifier.padding(start = 12.dp, top = 2.dp, bottom = 6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (c.state is ChatCatchup.State.Done) {
                    Text("🐶 読んでいない間のまとめ", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                } else {
                    val loading = c.state == ChatCatchup.State.Loading
                    TextButton(onClick = onLoad, enabled = !loading, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                        if (loading) {
                            CircularProgressIndicator(Modifier.size(14.dp), color = green, strokeWidth = 2.dp)
                            Spacer(Modifier.width(6.dp))
                        }
                        Text(if (loading) "🐶 まとめています…" else "🐶 読んでいない間のまとめを見る", color = green, fontWeight = FontWeight.SemiBold)
                    }
                    Spacer(Modifier.weight(1f))
                }
                TextButton(onClick = onClose, modifier = Modifier.semantics { contentDescription = "まとめを閉じる" }) {
                    Text("✕", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            when (val s = c.state) {
                is ChatCatchup.State.Done -> {
                    Text(s.text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(end = 12.dp))
                    Text("AI のまとめです。あなたにだけ見えています。", style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp, end = 12.dp))
                }
                is ChatCatchup.State.Failed -> Text(s.message, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(end = 12.dp))
                else -> {}
            }
        }
    }
}
