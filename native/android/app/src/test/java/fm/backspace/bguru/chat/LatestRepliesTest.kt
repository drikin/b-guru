package fm.backspace.bguru.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The newest replies under a post in the list (オーナー 2026-12-28). */
class LatestRepliesTest {
    @Test fun aNewReplyPushesOutTheOldest() {
        val two = listOf(LatestReply(1), LatestReply(2))
        assertEquals(listOf(2L, 3L), LatestReply.adding(two, Post(3, text = "c")).map { it.id })
        assertEquals(listOf(3L), LatestReply.adding(emptyList(), Post(3, text = "c")).map { it.id })
    }

    @Test fun excerptLikeTheServers() {
        assertEquals("いい ですね @柳家 三之助 さん", LatestReply.excerpt("いい\n\nですね  @[柳家 三之助] さん"))
        assertEquals(LatestReply.MAX_CHARS * 2 + 1, LatestReply.excerpt("🐶".repeat(300)).length)
        assertEquals("いい code リンク", LatestReply.excerpt("**いい** `code` [リンク](https://x.example)"))
        assertEquals("📷 写真", LatestReply.excerpt(" ", images = 1))
        assertEquals("🎬 動画", LatestReply.excerpt("", video = true))
        assertEquals("🎵 音声", LatestReply.excerpt("", audio = true))
    }

    @Test fun olderServersShowNothing() {
        assertNull(ApiJson.decodeFromString<Post>("""{"id":1,"text":"a"}""").latestReplies)
        val p = ApiJson.decodeFromString<Post>("""{"id":1,"text":"a","latest_replies":[{"id":2,"author_name":"n","author_avatar":null,"text":"b"}]}""")
        assertEquals(listOf(LatestReply(2, "n", null, "b")), p.latestReplies)
    }
}
