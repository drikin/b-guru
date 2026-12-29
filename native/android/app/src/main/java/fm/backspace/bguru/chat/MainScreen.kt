package fm.backspace.bguru.chat

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlin.math.abs

/** Phone: the club list, then the switch's tabs, then those under 「⋯」 as pages — swipe left/right or use the
 *  switch at the top (like the iPhone app). Tablet / wide window (≥ 840 dp): the left pane shows the tab chosen in
 *  its switch (the timeline, ✉️, 📝, 📻, 📜 or ルーム・☗・🎮・🍻・📺), the right pane is always the chat (like the
 *  iPad — オーナー 2026-12-06). The jukebox's mini player is not shown under the timeline and the chat (drikin 2026-10-20). */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun MainScreen(store: ChatStore, timeline: TimelineStore, jukebox: JukeboxStore?, onSignOut: () -> Unit) {
    val wide = LocalConfiguration.current.screenWidthDp >= 840
    val jb = jukebox?.takeIf { store.capabilities?.jukeboxEnabled == true }
    val context = LocalContext.current
    val arrangement = remember(context.applicationContext) { TabArrangement(context) }

    // Foreground ↔ background: connect / pause (after a grace) the live connection, ☗ and 📺. Here, not in the chat
    // page: the phone pager drops pages 2 away, so going to the background from 📻, 📜 or a feature tab left the
    // connection and the network watch running (2026-12-07 review).
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    androidx.compose.runtime.DisposableEffect(lifecycle, store) {
        val obs = androidx.lifecycle.LifecycleEventObserver { _, e ->
            when (e) {
                androidx.lifecycle.Lifecycle.Event.ON_START -> store.start()
                androidx.lifecycle.Lifecycle.Event.ON_STOP -> store.pause()
                else -> Unit
            }
        }
        lifecycle.addObserver(obs)
        onDispose { lifecycle.removeObserver(obs) }
    }

    // ✉️ DM is a tab right after 💬 (drikin 2026-11-08): the list and the conversations live on that page.
    val dm = store.dm.takeIf { it.enabled }
    // 📝 ネタ帳 between ✉️ and 📻 (2026-11-14): only when the server gives this token the entrance.
    val netaPath = store.capabilities?.netaTab
    // 📜 台本 the rightmost (オーナー「アプリは1番右のタブに追加」2026-11-14): only when the server gives this token its entrance.
    val scriptPath = store.capabilities?.scriptTab
    // What this member has (each feature only when on for them).
    val on = buildSet {
        if (dm != null) add(MainTab.DM)
        if (netaPath != null) add(MainTab.NETA)
        if (jb != null) add(MainTab.JUKEBOX)
        if (scriptPath != null) add(MainTab.SCRIPT)
        if (store.room.enabled) add(MainTab.ROOM)
        if (store.shogi.enabled) add(MainTab.SHOGI)
        if (store.minigame.enabled) add(MainTab.GAME)
        if (store.offkai.enabled) add(MainTab.OFFKAI)
        if (store.watch.enabled) add(MainTab.WATCH)
    }
    val tabs = Tabs(store, timeline, jb, dm, netaPath, scriptPath, arrangement, onSignOut)

    CompositionLocalProvider(LocalWatch provides store.watch.takeIf { it.enabled }) {
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f)) {
            if (wide) WidePanes(store, timeline, jb, dm, tabs, MainTabs.available(on, wide = true), onSignOut)
            else Pages(store, timeline, jb, dm, tabs, MainTabs.available(on, wide = false))
        }
        // No mini player under the timeline and the chat (drikin 2026-10-20): the jukebox
        // tab and the playback notification play and pause.
    }
    // 📺 floating over every page (a 「みんなで見る」 on the timeline opens it here; leaving the 📺 tab with a video
    // on moves the player here).
    if (store.watch.open && store.watch.mode == WatchStore.Mode.FLOATING) WatchFloating(store.watch)
    // ⚑ 通報・⃠ ブロックの確認: どの画面からでも同じ窓（ReportBlock.kt）。
    ReportBlockDialogs(timeline, store.capabilities)
    }
}

/** What both layouts need to draw a tab's page. */
private class Tabs(
    val store: ChatStore,
    val timeline: TimelineStore,
    val jb: JukeboxStore?,
    val dm: DMStore?,
    val netaPath: String?,
    val scriptPath: String?,
    val arrangement: TabArrangement,
    val onSignOut: () -> Unit,
) {
    /** One tab's page (not the chat, not the club list). [visible]: the page is the one on screen. */
    @Composable
    fun Page(t: MainTab, switch: (@Composable () -> Unit)?, visible: Boolean) {
        when (t) {
            MainTab.TIMELINE -> TimelineScreen(timeline, store.capabilities, tabSwitch = switch, onReconnect = onSignOut, visible = visible)
            // B-guru post links in DMs open the thread in the app too (like the chat).
            MainTab.DM -> if (dm != null) PostLinksInApp(timeline) { DMPage(dm, store.recentAuthorMembers, visible = visible, tabSwitch = switch) }
            // The WebView is the store's: leaving the page (and the pager dropping it) never reloads the page.
            MainTab.NETA -> if (netaPath != null) NetaTabScreen(store.netaTab, netaPath, switch, visible = visible)
            MainTab.JUKEBOX -> if (jb != null) {
                val v by rememberUpdatedState(visible)
                JukeboxScreen(jb, store.capabilities, switch, visible = { v }, onOpenThread = { timeline.openThread = it })
            }
            // 📜: the same machinery as 📝, its own store (its own WebView, login and 6 h clock).
            MainTab.SCRIPT -> if (scriptPath != null) NetaTabScreen(store.scriptTab, scriptPath, switch, visible = visible, title = "台本")
            MainTab.ROOM, MainTab.SHOGI, MainTab.GAME, MainTab.OFFKAI, MainTab.WATCH ->
                PostLinksInApp(timeline) { FeatureTabScreen(t, store, switch, visible) }
            MainTab.CHAT, MainTab.CLUBS -> Unit
        }
    }
}

/** Wide: the left pane (its switch has no 💬) and the chat on the right, always. */
@Composable
private fun WidePanes(store: ChatStore, timeline: TimelineStore, jb: JukeboxStore?, dm: DMStore?, tabs: Tabs, available: List<MainTab>, onSignOut: () -> Unit) {
    var left by rememberSaveable { mutableStateOf(MainTab.TIMELINE) }
    LaunchedEffect(jb?.showTab) { if (jb?.showTab == true) { left = MainTab.JUKEBOX; jb.showTab = false; jb.revealTick++ } }
    // ✉️ from a notification / a name in the chat: the DM pane.
    LaunchedEffect(dm?.showPage) { if (dm?.showPage == true) { left = MainTab.DM; dm.showPage = false } }
    // A post's thread (a notification, a link in the chat): the timeline (it opens the thread).
    LaunchedEffect(timeline.openThread) { if (timeline.openThread != null) left = MainTab.TIMELINE }
    // Demo (`--es demo_tab`): that tab on the left.
    LaunchedEffect(store.demoPage) { store.demoPage?.let { t -> if (t in available) left = t; store.demoPage = null } }
    // A tab that went away (DM / ネタ帳 / the jukebox / 台本 / a feature turned off): back to the timeline.
    if (left !in available) left = MainTab.TIMELINE
    FeatureTabSync(store, shown = left, target = { left }, show = { if (it != MainTab.CHAT && it in available) left = it })

    val split = MainTabs.split(tabs.arrangement.bar, available, wide = true)
    val switch: (@Composable () -> Unit)? = if (available.size < 2) null else {
        { TabSwitch(split, left, store, tabs.arrangement, available, wide = true) { left = it } }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // A feature gets the larger part (the board, the map, the game); the timeline and the others 420 dp as before.
        val feature = left.isFeature
        val chatWidth = minOf(420.dp, maxWidth * 0.5f)
        Row(Modifier.fillMaxSize()) {
            Box(if (feature) Modifier.weight(1f).fillMaxHeight() else Modifier.width(420.dp).fillMaxHeight()) {
                tabs.Page(left, switch, visible = true)
            }
            VerticalDivider()
            Box(if (feature) Modifier.width(chatWidth).fillMaxHeight() else Modifier.weight(1f).fillMaxHeight()) {
                PostLinksInApp(timeline) { ChatScreen(store, onSignOut = onSignOut, tabSwitch = null) }
            }
        }
    }
}

@Composable
private fun Pages(store: ChatStore, timeline: TimelineStore, jb: JukeboxStore?, dm: DMStore?, tabs: Tabs, available: List<MainTab>) {
    // 🏷️ then the switch's tabs then 「⋯」's: every page is looked up by its tab, never by a number
    // (the app still starts on 💬; the switch has no segment for the club list).
    val split = MainTabs.split(tabs.arrangement.bar, available, wide = false)
    val pages = MainTabs.pages(split)
    val pagesNow by rememberUpdatedState(pages)
    val pager = rememberPagerState(initialPage = pages.indexOf(MainTab.CHAT)) { pagesNow.size }
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    fun go(t: MainTab) { val i = pagesNow.indexOf(t); if (i >= 0) scope.launch { pager.animateScrollToPage(i) } }
    // The tab on screen once the pager has settled (kept by tab, so a change in the pages — a feature turned on or
    // off, 「タブを並べ替え」 — keeps it, or falls back to the chat when it went away).
    var settledTab by rememberSaveable { mutableStateOf(MainTab.CHAT) }
    LaunchedEffect(pager) { snapshotFlow { pager.settledPage }.collect { i -> pagesNow.getOrNull(i)?.let { settledTab = it } } }
    LaunchedEffect(pages) {
        if (settledTab !in pages) settledTab = MainTab.CHAT
        val want = pages.indexOf(settledTab)
        if (want >= 0 && pager.currentPage != want) pager.scrollToPage(want)
    }
    val clubsPage = pages.indexOf(MainTab.CLUBS)
    val timelinePage = pages.indexOf(MainTab.TIMELINE)
    val chatPage = pages.indexOf(MainTab.CHAT)
    val dmPage = pages.indexOf(MainTab.DM)
    // Switching pages hides the keyboard.
    LaunchedEffect(pager.currentPage) { focus.clearFocus() }
    // Back on the club list: to the timeline. Back on a feature's page: to the chat (the feature closes as it is left).
    androidx.activity.compose.BackHandler(enabled = pager.currentPage == clubsPage) { go(MainTab.TIMELINE) }
    androidx.activity.compose.BackHandler(enabled = pages.getOrNull(pager.currentPage)?.isFeature == true) { go(MainTab.CHAT) }
    // ルーム・☗・🎮・🍻・📺: their tab follows their open state, and back (FeatureTabs.kt). A notification for one moves
    // the pager once, straight to its tab.
    FeatureTabSync(store, shown = settledTab, target = { pagesNow.getOrNull(pager.targetPage) ?: settledTab }, show = { go(it) })
    // A "reply to your post" notification: show the timeline (it opens the thread).
    // (Launched in `scope`: the timeline clears openThread at once, which would cancel a
    // scroll running inside this effect.)
    LaunchedEffect(timeline.openThread) { if (timeline.openThread != null) go(MainTab.TIMELINE) }
    // 「チャットに引用」 from a post's menu: show the chat (it takes the quote, then clears it).
    LaunchedEffect(ChatQuote.pending) { if (ChatQuote.pending != null) go(MainTab.CHAT) }
    // Demo (`--es demo_tab`): start on that page.
    LaunchedEffect(store.demoPage, pages) {
        store.demoPage?.let { t -> pages.indexOf(t).takeIf { it >= 0 }?.let { settledTab = t; pager.scrollToPage(it) }; store.demoPage = null }
    }
    // ✉️ from a notification / a name in the chat / the demo: the DM page (the conversation opens there).
    LaunchedEffect(dm?.showPage, dmPage) { if (dm?.showPage == true && dmPage >= 0) { dm.showPage = false; go(MainTab.DM) } }
    // A chat notification / 🎧 音声をこの端末で続ける to the plain voice room: the chat page.
    LaunchedEffect(store.chatRevealTick) { if (store.chatRevealTick > 0) go(MainTab.CHAT) }
    // The playback notification / the mini player: show the jukebox.
    LaunchedEffect(jb?.showTab, pages) {
        val i = pages.indexOf(MainTab.JUKEBOX)
        if (jb?.showTab == true && i >= 0) { pager.animateScrollToPage(i); jb.showTab = false; jb.revealTick++ }
    }

    // 📰 タイムライン ・ 💬 チャット ・ ✉️ DM ・ 📝 ネタ帳 ・ 📻 プレイヤー ・ 📜 台本 (and 「⋯」) — the same order and marks
    // in every app (drikin 2026-10-20, ✉️ 2026-11-08, 📝 2026-11-14, 📜 1 番右 2026-11-14, ⋯ 2026-12-06).
    val switch: @Composable () -> Unit = {
        TabSwitch(split, pages.getOrNull(pager.currentPage) ?: MainTab.CHAT, store, tabs.arrangement, available, wide = false) { go(it) }
    }
    // The chat page is at least partly on screen (swiping to or from it counts): its ☗ cards' clocks run only then.
    val chatOnScreen by remember(pager, chatPage) { derivedStateOf { abs(pager.currentPage + pager.currentPageOffsetFraction - chatPage) < 1f } }
    // The neighbours stay composed from the start: deferring them saved ~30 ms of the first
    // frame but added one 150–220 ms frame right after launch (measured 2026-10-20).
    // Inside a thread or a DM conversation a sideways swipe never switches tabs (like the iPhone;
    // back is the system's edge gesture) — drikin 2026-11-21.
    val deep = (pager.currentPage == timelinePage && timeline.threadShown) ||
        (pager.currentPage == dmPage && dm?.isDeep == true)
    // (No page keys: a keyed pager hit a Compose crash once, 「LayoutNode not found in RectList」, while animating.)
    HorizontalPager(pager, Modifier.fillMaxSize(), beyondViewportPageCount = 1, userScrollEnabled = !deep) { page ->
        val t = pagesNow.getOrNull(page) ?: return@HorizontalPager
        val visible = pager.currentPage == page
        when (t) {
            MainTab.CLUBS -> ClubListPage(timeline, visible = visible, onPicked = { go(MainTab.TIMELINE) })
            MainTab.CHAT -> PostLinksInApp(timeline) { ChatScreen(store, onSignOut = tabs.onSignOut, tabSwitch = switch, visible = visible, onScreen = chatOnScreen) }
            else -> tabs.Page(t, switch, visible)
        }
    }
}

/** A tapped link to a B-guru post (`https://bsm.backspace.fm/#/post/<id>`) opens that
 *  thread in the app (the timeline shows it); every other link goes to the browser. */
@Composable
private fun PostLinksInApp(timeline: TimelineStore, content: @Composable () -> Unit) {
    val default = LocalUriHandler.current
    val handler = remember(default, timeline) {
        object : UriHandler {
            override fun openUri(uri: String) {
                val id = postIdFromUrl(uri)
                if (id != null) timeline.openThread = id else default.openUri(uri)
            }
        }
    }
    CompositionLocalProvider(LocalUriHandler provides handler, content = content)
}
