package fm.backspace.bguru.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import kotlinx.serialization.Serializable

/** A reply as the timeline list shows it under its post: who, and the start of the text (オーナー 2026-12-28; src/lib/latest-replies.ts). */
@Serializable
data class LatestReply(val id: Long, val authorName: String? = null, val authorAvatar: String? = null, val text: String = "") {
    companion object {
        /** How many the list shows (the server sends as many). */
        const val SHOWN = 2
        const val MAX_CHARS = 120
        /** The marks most used: bold, code, links (the server takes them all away). */
        private val MARKS = listOf(Regex("""\*\*([^*]+)\*\*"""), Regex("`([^`]+)`"), Regex("""\[([^\]]+)\]\([^)]*\)"""))
        private val NAMED = Regex("""@\[([^\]\n]+)\](?!\()""")

        /** Close to the server's `replyExcerpt`, for what was just written here. */
        fun excerpt(text: String, images: Int = 0, video: Boolean = false, audio: Boolean = false): String {
            val t = MARKS.fold(NAMED.replace(text) { "@" + it.groupValues[1] }) { s, m -> m.replace(s) { it.groupValues[1] } }.replace(Regex("\\s+"), " ").trim()
            if (t.isNotEmpty()) {
                if (t.codePointCount(0, t.length) <= MAX_CHARS) return t
                return t.substring(0, t.offsetByCodePoints(0, MAX_CHARS)) + "…"
            }
            return if (images > 0) "📷 写真" else if (video) "🎬 動画" else if (audio) "🎵 音声" else ""
        }

        /** A reply just sent: the newest, the oldest shown goes. */
        fun adding(list: List<LatestReply>, p: Post): List<LatestReply> =
            (list.filterNot { it.id == p.id } + of(p)).takeLast(SHOWN)

        fun of(p: Post) = LatestReply(p.id, p.authorName, p.authorAvatar, excerpt(p.text, p.images.size, p.videoUrl != null, p.audioUrl != null))
    }
}

/** Two lines each at most; a tap opens the thread, like the rest of the row. */
@Composable
internal fun LatestRepliesView(replies: List<LatestReply>) {
    val bar = MaterialTheme.colorScheme.outlineVariant
    Column(
        Modifier.padding(top = 2.dp).drawBehind { drawRect(bar, size = Size(2.dp.toPx(), size.height)) }.padding(start = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        replies.forEach { r ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Avatar(r.authorAvatar, r.authorName ?: "", 18.dp)
                Text(
                    buildAnnotatedString {
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(r.authorName ?: "") }
                        append("  ")
                        append(r.text)
                    },
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
