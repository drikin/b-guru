package fm.backspace.bguru.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** ✉️ is a tab right after 💬 (「アプリ版の DM を素直にチャットの右のタブに移動」 2026-11-08);
 *  📝 ネタ帳 between ✉️ and 📻 (「DM とプレイヤーの間のタブにネタ帳を実装する」 2026-11-14);
 *  📜 台本 the rightmost (オーナー「アプリは1番右のタブに追加」 2026-11-14);
 *  ルーム・☗・🎮・🍻・📺 tabs of their own, by default under 「⋯」, the switch arranged by the member (オーナー 2026-12-06). */
class MainTabsTest {
    private val T = MainTab.TIMELINE
    private val C = MainTab.CHAT
    private val D = MainTab.DM
    private val N = MainTab.NETA
    private val J = MainTab.JUKEBOX
    private val S = MainTab.SCRIPT
    private val R = MainTab.ROOM
    private val SH = MainTab.SHOGI
    private val G = MainTab.GAME
    private val O = MainTab.OFFKAI
    private val W = MainTab.WATCH
    private val everything = setOf(D, N, J, S, R, SH, G, O, W)

    private fun phone(on: Set<MainTab>, bar: List<MainTab> = MainTabs.DEFAULT_BAR) =
        MainTabs.split(bar, MainTabs.available(on, wide = false), wide = false)

    private fun wide(on: Set<MainTab>, bar: List<MainTab> = MainTabs.DEFAULT_BAR) =
        MainTabs.split(bar, MainTabs.available(on, wide = true), wide = true)

    @Test fun availableFollowsWhatIsOn() {
        assertEquals(listOf(T, C), MainTabs.available(emptySet(), wide = false))
        assertEquals(listOf(T, C, D, J), MainTabs.available(setOf(D, J), wide = false))
        // The order under 「⋯」: the features after ✉️, before 📝 📻 📜.
        assertEquals(listOf(T, C, D, R, SH, G, O, W, N, J, S), MainTabs.available(everything, wide = false))
        // Wide: no 💬 (it is the right pane).
        assertEquals(listOf(T, D, R, SH, G, O, W, N, J, S), MainTabs.available(everything, wide = true))
        assertEquals(listOf(T), MainTabs.available(emptySet(), wide = true))
    }

    // Before anyone arranges them: the old six in the switch (nothing moves away), the five new ones under 「⋯」.
    @Test fun defaultPhoneSwitchIsTheOldSix() {
        val s = phone(everything)
        assertEquals(listOf(T, C, D, N, J, S), s.bar)
        assertEquals(listOf(R, SH, G, O, W), s.more)
        // Phone pages: the club list, the switch, then 「⋯」 — the chat stays page 2 (the app starts on it).
        assertEquals(listOf(MainTab.CLUBS, T, C, D, N, J, S, R, SH, G, O, W), MainTabs.pages(s))
        assertEquals(2, MainTabs.pages(s).indexOf(C))
    }

    @Test fun tabsThatAreOffAreSkipped() {
        assertEquals(MainTabs.Split(listOf(T, C, D, J), emptyList()), phone(setOf(D, J)))
        assertEquals(MainTabs.Split(listOf(T, C), emptyList()), phone(emptySet()))
        assertEquals(MainTabs.Split(listOf(T, C, S), listOf(SH)), phone(setOf(S, SH)))
        assertEquals(listOf(MainTab.CLUBS, T, C, D, N, J, S), MainTabs.pages(phone(setOf(D, N, J, S))))
    }

    @Test fun phoneLimitIsSixAndTheRestGoUnderMore() {
        val s = phone(everything, bar = listOf(T, C, R, SH, G, O, W, D))
        assertEquals(MainTabs.PHONE_MAX, s.bar.size)
        assertEquals(listOf(T, C, R, SH, G, O), s.bar)
        assertEquals(listOf(D, W, N, J, S), s.more)
    }

    @Test fun timelineAndChatAreAlwaysInThePhoneSwitch() {
        // Saved without them (or with them past the limit): they still sit in the switch, the rest make room.
        val s = phone(everything, bar = listOf(R, SH, G, O, W, D))
        assertTrue(T in s.bar && C in s.bar)
        assertEquals(6, s.bar.size)
        assertEquals(listOf(R, SH, G, O, T, C), s.bar)
        // Moved by the member: where they put them.
        assertEquals(listOf(R, C, T, SH), phone(setOf(R, SH), bar = listOf(R, C, T, SH)).bar)
    }

    @Test fun wideLimitIsFiveWithTheTimelineAndNoChat() {
        val s = wide(everything)
        assertEquals(listOf(T, D, N, J, S), s.bar)
        assertEquals(listOf(R, SH, G, O, W), s.more)
        val w = wide(everything, bar = listOf(R, SH, G, O, W, D))
        assertEquals(MainTabs.WIDE_MAX, w.bar.size)
        assertTrue(T in w.bar)
        assertFalse(C in w.bar || C in w.more)
        assertEquals(listOf(R, SH, G, O, T), w.bar)
    }

    @Test fun savedOrderWithUnknownOrUnavailableTabs() {
        // A newer app's tab name and the club list are skipped; duplicates are kept once.
        assertEquals(listOf(T, R, C, SH), MainTabs.parse("timeline,room,future_tab,chat,room,clubs,shogi"))
        assertEquals(MainTabs.DEFAULT_BAR, MainTabs.parse(null))
        assertEquals(emptyList<MainTab>(), MainTabs.parse(""))
        // Saved tabs this member does not have (the room off, 📻 off): skipped, the others keep their order.
        assertEquals(MainTabs.Split(listOf(T, C, SH, D), listOf(G)), phone(setOf(D, SH, G), bar = listOf(T, C, R, SH, J, D)))
        // Nothing saved that is on: the timeline and the chat anyway.
        assertEquals(MainTabs.Split(listOf(T, C), listOf(D)), phone(setOf(D), bar = MainTabs.parse("")))
        assertEquals("timeline,chat,room", MainTabs.serialize(listOf(T, C, R, C, MainTab.CLUBS)))
        assertEquals(listOf(T, C, R), MainTabs.parse(MainTabs.serialize(listOf(T, C, R))))
    }

    @Test fun savingKeepsTabsThisDeviceDoesNotHaveNow() {
        // Edited on a wide screen (no 💬 there): the chat keeps its place in the saved order for the phone.
        val available = MainTabs.available(setOf(D, R), wide = true)
        assertEquals(listOf(T, R, D, C), MainTabs.afterEdit(listOf(T, R, D), listOf(T, C, D), available))
        // A tab off right now (📻) stays saved too.
        assertEquals(listOf(T, C, R, J), MainTabs.afterEdit(listOf(T, C, R), listOf(T, C, J), MainTabs.available(setOf(R), wide = false)))
    }

    @Test fun featuresAreMarkedAsSuch() {
        assertEquals(setOf(R, SH, G, O, W), MainTab.entries.filter { it.isFeature }.toSet())
        assertEquals(listOf("📰", "💬", "✉️", "📝", "📻", "📜", "🏠", "☗", "🎮", "🍻", "📺"),
            listOf(T, C, D, N, J, S, R, SH, G, O, W).map(MainTabs::mark))
        assertEquals(listOf("タイムライン", "チャット", "DM", "ネタ帳", "プレイヤー", "台本", "部室", "将棋", "ゲーム", "オフ会", "みんなで見る"),
            listOf(T, C, D, N, J, S, R, SH, G, O, W).map(MainTabs::name))
    }
}
