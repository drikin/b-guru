package fm.backspace.bguru.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 🐶 読んでいない間のまとめ・🔕 (オーナー 2026-12-28)。 */
class ChatCatchupTest {
    @Test fun offeredOnlyWhenMuchWasUnread() {
        assertNull(ChatCatchup.offer(4, 5, unread = 9, min = 10))
        assertEquals(ChatCatchup(4, 5), ChatCatchup.offer(4, 5, unread = 10, min = 10))
    }

    @Test fun failureTellsTheReasonOnlyWhenItHelps() {
        assertEquals("今日のまとめはここまでです", ChatCatchup.failure(429, "今日のまとめはここまでです"))
        assertEquals(ChatCatchup.FAILED_TEXT, ChatCatchup.failure(502, "bad gateway"))
        assertEquals(ChatCatchup.FAILED_TEXT, ChatCatchup.failure(null, null))
    }

    @Test fun olderServersOfferNeither() {
        val old = ApiJson.decodeFromString<Capabilities>("""{"scopes":[],"features":{"chat":{"send":true},"posts":{"read":true}}}""")
        assertNull(old.catchupPath)
        assertEquals(false, old.canMuteThreads)
        val now = ApiJson.decodeFromString<Capabilities>("""{"scopes":[],"features":{"chat":{"catchup":"/api/agent/chat/catchup","catchup_min":12},"posts":{"thread_mute":"/api/agent/posts/{id}/mute"}}}""")
        assertEquals("/api/agent/chat/catchup", now.catchupPath)
        assertEquals(12, now.catchupMin)
        assertEquals(true, now.canMuteThreads)
    }
}
