package fm.backspace.bguru.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** 会員の検索（2026-12-07「全員の一覧を最初から出さない（補完は可）」）: 照合の形はサーバ（memberSearchKey）と同じ、
 *  答えは 60 秒・50 件まで覚える、答えを待つ間は前に打った短い名前の答えを絞って出す。 */
class MemberSearchLogicTest {
    private fun m(id: String, name: String) = MentionMember(id, name)

    @Test fun keyIgnoresCaseSpaceAndWidth() {
        assertEquals("柳家三之助", MemberSearchLogic.key("柳家　三之助"))
        assertEquals("taro", MemberSearchLogic.key(" Ｔａｒｏ "))
        assertEquals("カタカナ", MemberSearchLogic.key("ｶﾀｶﾅ"))
        assertEquals("noriotakahashi", MemberSearchLogic.key("NORIO TAKAHASHI"))
    }

    @Test fun mergedKeepsFirstWithoutRepeats() {
        val out = MemberSearchLogic.merged(listOf(m("a", "A"), m("b", "B")), listOf(m("b", "B2"), m("c", "C")))
        assertEquals(listOf("a", "b", "c"), out.map { it.userId })
        assertEquals("B", out[1].name)
    }

    @Test fun cacheFreshThenStale() {
        var now = 1_000L
        val c = MemberSearchLogic.Cache { now }
        c.put("ta", listOf(m("1", "takuto")))
        now += 10_000
        assertEquals(true, c.get("ta")?.second)
        now += 51_000
        assertEquals(false, c.get("ta")?.second)
        assertNull(c.get("tb"))
    }

    @Test fun cacheDropsOldestBeyondLimit() {
        val c = MemberSearchLogic.Cache()
        repeat(MemberSearchLogic.MAX_ENTRIES + 5) { c.put("q$it", emptyList()) }
        assertEquals(MemberSearchLogic.MAX_ENTRIES, c.size)
        assertNull(c.get("q0"))
        assertNotNull(c.get("q${MemberSearchLogic.MAX_ENTRIES + 4}"))
    }

    @Test fun interimNarrowsTheShorterAnswer() {
        val c = MemberSearchLogic.Cache()
        c.put("ta", listOf(m("1", "takuto"), m("2", "NORIO TAKAHASHI"), m("3", "taro")))
        assertEquals(listOf("1"), c.interim("taku")?.map { it.userId })
        assertEquals(listOf("2"), c.interim("taka")?.map { it.userId })
        assertNull(c.interim("x"))
    }

    @Test fun mentionCandidatesUseTheSameKey() {
        val list = listOf(m("y", "柳家 三之助"), m("t", "Ｔａｒｏ"))
        assertEquals(listOf("y"), Mention.candidates(list, "柳家三", emptyList()).map { it.userId })
        assertEquals(listOf("t"), Mention.candidates(list, "taro", emptyList()).map { it.userId })
    }
}
