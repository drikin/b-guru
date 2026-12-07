package fm.backspace.bguru.chat

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** The tabs: 📰 💬 ✉️ 📝 📻 📜 (✉️ right after 💬 — 「アプリ版の DM を素直にチャットの右のタブに移動」
 *  drikin 2026-11-08; 📝 ネタ帳 between ✉️ and 📻 — 「アプリはそもそも会員限定なので DM とプレイヤーの間のタブに
 *  ネタ帳を実装する」 2026-11-14; 📜 台本 the rightmost — オーナー「アプリは1番右のタブに追加」 2026-11-14;
 *  ✉️ only with DM on, 📝 only with capabilities.neta.tab, 📻 only with the jukebox on, 📜 only with capabilities.neta.scriptTab).
 *  CLUBS: the phone's club list, a page left of the timeline that is not in the switch
 *  (リュー 2026-11-09「タイムラインからさらに左側にスワイプすると部活一覧が出るようにしても良いかも」→ オーナー「全アプリに作る」).
 *  ROOM / SHOGI / GAME / OFFKAI / WATCH: what was inside the chat (テキスト｜ルーム｜☗｜🎮｜🍻 and 📺), tabs of their own
 *  beside the timeline — on a wide screen on the left, beside the chat (オーナー 2026-12-06「タイムラインとか Podcast Player
 *  の並びにこれらの機能を全部実装してしまった方が、特に画面の広い iPad などでは 2 ペインになって…便利」). By default under 「⋯」.
 *  The names (lower case) are what the arrangement saves — the same as the iPhone's MainTab raw values. */
enum class MainTab {
    TIMELINE, CHAT, DM, NETA, JUKEBOX, SCRIPT, CLUBS, ROOM, SHOGI, GAME, OFFKAI, WATCH;

    /** ルーム・☗・🎮・🍻・📺 (what was inside the chat). */
    val isFeature: Boolean get() = this in MainTabs.FEATURES
}

/** Which tabs there are, which sit in the switch and which under 「⋯」 (mirrors the iPhone's TabArrangement).
 *  Eleven do not fit in the switch, so the ones used often sit in it and the rest are under 「⋯」 (オーナーの選択
 *  「よく使う＋⋯」); which ones sit in the switch is the member's own (「タブを並べ替え」, kept on this device).
 *  Unit-tested: MainTabsTest. */
object MainTabs {
    /** Before anyone arranges them: the tabs the switch had before (nothing moves away), the new ones under 「⋯」. */
    val DEFAULT_BAR = listOf(MainTab.TIMELINE, MainTab.CHAT, MainTab.DM, MainTab.NETA, MainTab.JUKEBOX, MainTab.SCRIPT)
    /** The order under 「⋯」 and in the phone's pages after the switch's ones. */
    val ORDER = listOf(
        MainTab.TIMELINE, MainTab.CHAT, MainTab.DM, MainTab.ROOM, MainTab.SHOGI, MainTab.GAME, MainTab.OFFKAI, MainTab.WATCH,
        MainTab.NETA, MainTab.JUKEBOX, MainTab.SCRIPT,
    )
    val FEATURES = setOf(MainTab.ROOM, MainTab.SHOGI, MainTab.GAME, MainTab.OFFKAI, MainTab.WATCH)
    /** How many sit in the switch at most (then 「⋯」): the phone's title bar, the wide screen's left pane. */
    const val PHONE_MAX = 6
    const val WIDE_MAX = 5

    /** The tabs this member has, in [ORDER]: the timeline always, the chat on a phone (a wide screen has it as
     *  its right pane), the others when [on] holds them. */
    fun available(on: Set<MainTab>, wide: Boolean): List<MainTab> = ORDER.filter {
        when (it) {
            MainTab.TIMELINE -> true
            MainTab.CHAT -> !wide
            else -> it in on
        }
    }

    data class Split(val bar: List<MainTab>, val more: List<MainTab>)

    /** (in the switch, under 「⋯」). The timeline and the chat always sit in the switch; at most [PHONE_MAX] /
     *  [WIDE_MAX]; saved tabs this member does not have are skipped. */
    fun split(bar: List<MainTab>, available: List<MainTab>, wide: Boolean): Split {
        val limit = if (wide) WIDE_MAX else PHONE_MAX
        val must = listOf(MainTab.TIMELINE, MainTab.CHAT).filter { it in available }
        val inBar = (must + bar.filter { it in available && it !in must }).distinct().take(limit)
        // In the member's order, the timeline and the chat where they put them (or first).
        val ordered = bar.filter { it in inBar }.distinct() + inBar.filter { it !in bar }
        return Split(ordered, available.filter { it !in ordered })
    }

    /** Phone pages: the club list (left of the timeline), the switch's tabs, then those under 「⋯」 — a swipe goes
     *  through all of them. */
    fun pages(split: Split): List<MainTab> = listOf(MainTab.CLUBS) + split.bar + split.more

    /** What the arrangement keeps: no club list, each tab once. */
    fun normalize(tabs: List<MainTab>): List<MainTab> = tabs.filter { it != MainTab.CLUBS }.distinct()

    /** The saved switch (comma-separated names; unknown names are skipped — a newer app's tab); null: [DEFAULT_BAR]. */
    fun parse(saved: String?): List<MainTab> {
        if (saved == null) return DEFAULT_BAR
        return normalize(saved.split(',').mapNotNull { s -> MainTab.entries.firstOrNull { it.name.lowercase() == s.trim() } })
    }

    fun serialize(bar: List<MainTab>): String = normalize(bar).joinToString(",") { it.name.lowercase() }

    /** 「完了」 in 「タブを並べ替え」: the edited switch, then the saved tabs this device does not have now (they keep
     *  their place for when they come back, e.g. the chat on a phone after the wide screen). */
    fun afterEdit(edited: List<MainTab>, saved: List<MainTab>, available: List<MainTab>): List<MainTab> =
        normalize(edited + saved.filter { it !in available })

    /** The tabs 「タブを並べ替え」 never takes out of the switch. */
    val FIXED = setOf(MainTab.TIMELINE, MainTab.CHAT)

    fun mark(t: MainTab): String = when (t) {
        MainTab.TIMELINE -> "📰"
        MainTab.CHAT -> "💬"
        MainTab.DM -> "✉️"
        MainTab.NETA -> "📝"
        MainTab.JUKEBOX -> "📻"
        MainTab.SCRIPT -> "📜"
        MainTab.CLUBS -> "🏷️"
        MainTab.ROOM -> "🏠"
        MainTab.SHOGI -> "☗"
        MainTab.GAME -> "🎮"
        MainTab.OFFKAI -> "🍻"
        MainTab.WATCH -> "📺"
    }

    fun name(t: MainTab): String = when (t) {
        MainTab.TIMELINE -> "タイムライン"
        MainTab.CHAT -> "チャット"
        MainTab.DM -> "DM"
        MainTab.NETA -> "ネタ帳"
        MainTab.JUKEBOX -> "プレイヤー"
        MainTab.SCRIPT -> "台本"
        MainTab.CLUBS -> "部活"
        MainTab.ROOM -> "部室"
        MainTab.SHOGI -> "将棋"
        MainTab.GAME -> "ゲーム"
        MainTab.OFFKAI -> "オフ会"
        MainTab.WATCH -> "みんなで見る"
    }
}

/** The member's switch, kept on this device (SharedPreferences). Compose state: the switch and the pages follow it. */
class TabArrangement(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** The tabs in the switch, in the member's order (those this member does not have are skipped when drawn). */
    var bar by mutableStateOf(MainTabs.parse(prefs.getString(KEY, null))); private set

    fun save(tabs: List<MainTab>) {
        bar = MainTabs.normalize(tabs)
        prefs.edit().putString(KEY, MainTabs.serialize(bar)).apply()
    }

    private companion object {
        const val PREFS = "main_tabs"
        const val KEY = "bar"
    }
}
