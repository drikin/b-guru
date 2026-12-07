package fm.backspace.bguru.chat

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/*
 * ルーム・☗・🎮・🍻・📺 as tabs of their own (オーナー 2026-12-06; the iPhone's MainTabs.swift): the switch with
 * 「⋯」 and 「タブを並べ替え」, each feature's page (the feature uses the page's whole height), and keeping the tabs
 * and the features in step (FeatureTabSync).
 */

// MARK: - Marks on the tabs

/** Something on this tab wants a look (the dot on the 「⋯」 segment when it is under 「⋯」):
 *  💬 unread, ✉️ unread, ☗ your move (or an offer to you), 🍻 going on, 📺 a video on with the player closed. */
fun tabAttention(t: MainTab, store: ChatStore): Boolean = when (t) {
    MainTab.CHAT -> store.unreadCount > 0
    MainTab.DM -> store.dm.enabled && store.dm.badgeTotal > 0
    MainTab.SHOGI -> store.shogi.enabled && store.shogi.waitingCount > 0
    MainTab.OFFKAI -> store.offkai.enabled && store.offkai.running
    MainTab.WATCH -> store.watch.enabled && store.watch.title != null && !store.watch.open
    else -> false
}

/** People in the club room's voice (the 🏠 count). */
fun roomVoiceCount(room: RoomStore): Int = if (!room.enabled) 0 else room.members.count { it.inRoom && it.listening }

/** For the 「⋯」 menu's items. */
fun tabNote(t: MainTab, store: ChatStore): String = when {
    t == MainTab.SHOGI && tabAttention(t, store) -> "（あなたの番）"
    t == MainTab.OFFKAI && tabAttention(t, store) -> "（開催中）"
    t == MainTab.ROOM && roomVoiceCount(store.room) > 0 -> "（ボイス ${roomVoiceCount(store.room)} 人）"
    t == MainTab.WATCH && store.watch.enabled && store.watch.title != null -> "（再生中）"
    t == MainTab.DM && tabAttention(t, store) -> "（未読 ${store.dm.badgeTotal}）"
    t == MainTab.CHAT && tabAttention(t, store) -> "（未読あり）"
    else -> ""
}

private val BadgeRed = Color(0xFFDC2626)

/** A tab's mark for the screen reader (with what its badge says). */
private fun tabDescription(t: MainTab, store: ChatStore): String = when {
    t == MainTab.DM && store.dm.badgeTotal > 0 -> "DM（未読 ${store.dm.badgeTotal}）"
    t == MainTab.ROOM && roomVoiceCount(store.room) > 0 -> "部室（ボイス ${roomVoiceCount(store.room)} 人）"
    else -> MainTabs.name(t) + tabNote(t, store)
}

/** The little mark at a segment's top right: ✉️ count, 🏠 voice count, a dot for the others (📺's is red). */
@Composable
private fun TabBadge(t: MainTab, store: ChatStore, modifier: Modifier) {
    val dm = store.dm.badgeTotal
    val voice = roomVoiceCount(store.room)
    when {
        t == MainTab.DM && dm > 0 -> CountPill(if (dm > 99) "99+" else "$dm", BadgeRed, modifier)
        t == MainTab.ROOM && voice > 0 -> CountPill("$voice", AccentGreen, modifier)
        tabAttention(t, store) -> Box(modifier.padding(top = 5.dp, end = 3.dp).size(7.dp).background(if (t == MainTab.WATCH) Color.Red else AccentGreen, CircleShape))
    }
}

@Composable
private fun CountPill(text: String, color: Color, modifier: Modifier) {
    Box(
        modifier.padding(top = 2.dp).height(14.dp).widthIn(min = 14.dp).background(color, RoundedCornerShape(50)).padding(horizontal = 3.dp),
        contentAlignment = Alignment.Center,
    ) {
        // lineHeight: the inherited 24 sp would push the digit out of the pill.
        Text(text, color = Color.White, fontSize = 9.sp, lineHeight = 11.sp, maxLines = 1)
    }
}

// MARK: - The switch

/**
 * The switch in place of every page's title (phone), or over the wide screen's left pane: the tabs in it, then
 * 「⋯」 with the rest (it shows the open one's mark while one of those is open) and 「タブを並べ替え…」.
 * [arrangeAvailable]: the tabs 「タブを並べ替え」 lists ([wide]: without 💬, which is the right pane).
 */
@Composable
fun TabSwitch(
    split: MainTabs.Split,
    current: MainTab,
    store: ChatStore,
    arrangement: TabArrangement,
    arrangeAvailable: List<MainTab>,
    wide: Boolean,
    onSelect: (MainTab) -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(50)
    var menu by remember { mutableStateOf(false) }
    var arranging by remember { mutableStateOf(false) }
    val moreOpen = current in split.more
    Box {
        Row(Modifier.height(40.dp).clip(shape).border(1.dp, scheme.outline, shape), verticalAlignment = Alignment.CenterVertically) {
            split.bar.forEachIndexed { i, t ->
                if (i > 0) Box(Modifier.width(1.dp).fillMaxHeight().background(scheme.outline))
                Segment(MainTabs.mark(t), selected = current == t, description = tabDescription(t, store), onClick = { onSelect(t) }) {
                    TabBadge(t, store, Modifier.align(Alignment.TopEnd))
                }
            }
            if (split.more.isNotEmpty()) {
                if (split.bar.isNotEmpty()) Box(Modifier.width(1.dp).fillMaxHeight().background(scheme.outline))
                Segment(
                    if (moreOpen) MainTabs.mark(current) else "⋯",
                    selected = moreOpen,
                    description = if (moreOpen) "${MainTabs.name(current)}（ほかのタブ）" else "ほかのタブ",
                    onClick = { menu = true },
                ) {
                    if (!moreOpen && split.more.any { tabAttention(it, store) }) {
                        Box(Modifier.align(Alignment.TopEnd).padding(top = 5.dp, end = 3.dp).size(7.dp).background(AccentGreen, CircleShape))
                    }
                }
            }
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            split.more.forEach { t ->
                DropdownMenuItem(
                    text = { Text("${MainTabs.mark(t)}  ${MainTabs.name(t)}${tabNote(t, store)}") },
                    onClick = { menu = false; onSelect(t) },
                )
            }
            HorizontalDivider()
            DropdownMenuItem(text = { Text("タブを並べ替え…") }, onClick = { menu = false; arranging = true })
        }
    }
    if (arranging) TabArrangeDialog(arrangement, arrangeAvailable, wide) { arranging = false }
}

@Composable
private fun Segment(label: String, selected: Boolean, description: String, onClick: () -> Unit, badge: @Composable androidx.compose.foundation.layout.BoxScope.() -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Box(
        Modifier.fillMaxHeight().widthIn(min = 34.dp)
            .background(if (selected) AccentGreen.copy(alpha = 0.18f) else Color.Transparent) // the app's green, not Material's default
            .selectable(selected = selected, role = Role.Tab, onClick = onClick)
            .semantics { contentDescription = description }
            .padding(horizontal = 7.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, maxLines = 1, softWrap = false, style = MaterialTheme.typography.labelMedium,
            color = if (selected) AccentGreen else scheme.onSurface)
        // The badge's box: the segment, reaching into its side padding (the badge sits in the top right corner).
        Box(Modifier.matchParentSize().offset(x = 6.dp)) { badge() }
    }
}

/** 「タブを並べ替え」: which tabs sit in the switch (and in what order) and which go under 「⋯」. Saved on 完了 only
 *  (キャンセル keeps the old order, 「最初の並びに戻す」 too until 完了). */
@Composable
private fun TabArrangeDialog(arrangement: TabArrangement, available: List<MainTab>, wide: Boolean, onDismiss: () -> Unit) {
    val limit = if (wide) MainTabs.WIDE_MAX else MainTabs.PHONE_MAX
    val bar = remember { mutableStateListOf<MainTab>().apply { addAll(MainTabs.split(arrangement.bar, available, wide).bar) } }
    val more = MainTabs.ORDER.filter { it in available && it !in bar }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("タブを並べ替え") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("上に出すタブ（${bar.size}/$limit）", style = MaterialTheme.typography.labelLarge, color = AccentGreen)
                bar.forEachIndexed { i, t ->
                    ArrangeRow(t) {
                        SmallAction("↑", "${MainTabs.name(t)} を前へ", enabled = i > 0) { bar.removeAt(i); bar.add(i - 1, t) }
                        SmallAction("↓", "${MainTabs.name(t)} を後ろへ", enabled = i < bar.size - 1) { bar.removeAt(i); bar.add(i + 1, t) }
                        SmallAction("−", "${MainTabs.name(t)} を「⋯」へ", enabled = t !in MainTabs.FIXED) { bar.remove(t) }
                    }
                }
                Text(
                    if (wide) "タイムラインはいつも上に出ます（チャットはいつも右に）。上に出し切れないタブは「⋯」から開きます。"
                    else "タイムラインとチャットはいつも上に出ます。上に出し切れないタブは「⋯」から開きます。",
                    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 4.dp),
                )
                if (more.isNotEmpty()) {
                    Text("「⋯」に入れるタブ", style = MaterialTheme.typography.labelLarge, color = AccentGreen, modifier = Modifier.padding(top = 6.dp))
                    more.forEach { t ->
                        ArrangeRow(t) {
                            SmallAction("＋", "${MainTabs.name(t)} を上に出す", enabled = bar.size < limit) { bar.add(t) }
                        }
                    }
                }
                TextButton(onClick = {
                    // Saved with 完了 (キャンセル keeps the old order).
                    bar.clear(); bar.addAll(MainTabs.split(MainTabs.DEFAULT_BAR, available, wide).bar)
                }, modifier = Modifier.padding(top = 6.dp)) { Text("最初の並びに戻す", color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                // Tabs this device does not have keep their place in the saved order.
                arrangement.save(MainTabs.afterEdit(bar.toList(), arrangement.bar, available))
                onDismiss()
            }) { Text("完了") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("キャンセル") } },
    )
}

/** A 36 dp button for the rows of 「タブを並べ替え」 (TextButton's 58 dp left the names no room). */
@Composable
private fun SmallAction(label: String, description: String, enabled: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.size(36.dp).clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        Text(label, style = MaterialTheme.typography.titleMedium,
            color = if (enabled) AccentGreen else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f))
    }
}

@Composable
private fun ArrangeRow(t: MainTab, actions: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(MainTabs.mark(t), modifier = Modifier.width(30.dp), textAlign = TextAlign.Center)
        Text(MainTabs.name(t), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        actions()
    }
}

// MARK: - The feature tabs' pages

/** A feature's page (ルーム・☗・🎮・🍻・📺): its own title bar with the switch, the feature using the page's height.
 *  Heavy content (the board's / the game's / the player's web view) is drawn only while the feature is open — the
 *  phone composes its neighbouring pages too, and those must not run off screen. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FeatureTabScreen(tab: MainTab, store: ChatStore, tabSwitch: (@Composable () -> Unit)?, visible: Boolean) {
    val context = LocalContext.current
    Scaffold(
        topBar = {
            TopAppBar(
                title = { if (tabSwitch != null) tabSwitch() else Text(MainTabs.name(tab), maxLines = 1) },
                actions = {
                    if (tab == MainTab.ROOM && store.room.roomView) {
                        TextButton(onClick = { store.room.toText() }, modifier = Modifier.semantics { contentDescription = "部室を出る" }) { Text("出る") }
                    }
                },
            )
        },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0),
    ) { padding ->
        BoxWithConstraints(Modifier.fillMaxSize().padding(padding)) {
            val h = maxHeight
            when (tab) {
                MainTab.ROOM ->
                    if (store.room.roomView) RoomPanel(store.room, store.voice, visible, Modifier.fillMaxSize())
                    else RoomDoor(store.room, store.voice)
                MainTab.SHOGI ->
                    if (store.shogi.open) {
                        // Back: from a board to the lobby (then the page's own back, to the chat).
                        BackHandler(enabled = visible && store.shogi.selectedId != null) { store.shogi.select(null) }
                        ShogiPanel(store, visible, h, Modifier.fillMaxSize(), onScreen = visible)
                    } else ClosedFeature(tab) { store.shogi.open = true }
                MainTab.GAME ->
                    if (store.minigame.open) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
                            MinigamePanel(store, active = visible, maxHeight = h, modifier = Modifier.fillMaxWidth())
                        }
                    } else ClosedFeature(tab) { store.minigame.open = true }
                MainTab.OFFKAI ->
                    if (store.offkai.open) {
                        BackHandler(enabled = visible && store.offkai.album != null) { store.offkai.closeAlbum() }
                        OffkaiPanel(store.offkai, Modifier.fillMaxSize())
                    } else ClosedFeature(tab) { store.offkai.open = true }
                MainTab.WATCH ->
                    if (store.watch.open && store.watch.mode == WatchStore.Mode.DOCKED) {
                        // The picture and the page's whole list (the player page lays itself out in the height).
                        WatchPlayerHost(store.watch, Modifier.fillMaxSize())
                    } else ClosedFeature(tab) {
                        store.watch.show(context)
                        store.watch.switchTo(WatchStore.Mode.DOCKED)
                    }
                else -> Unit
            }
        }
    }
}

/** A feature's page while it is closed (it opens with its tab; this is the way back if it was closed there). */
@Composable
private fun ClosedFeature(tab: MainTab, open: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text(MainTabs.mark(tab), fontSize = 48.sp)
        Text(MainTabs.name(tab), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 8.dp, bottom = 14.dp))
        Button(onClick = open) { Text("開く") }
    }
}

/** The club room before entering: who is in its voice, and the door. */
@Composable
private fun RoomDoor(room: RoomStore, voice: VoiceStore) {
    val actions = rememberRoomActions(room, voice)
    val n = roomVoiceCount(room)
    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text("🏠", fontSize = 54.sp)
        Text("部室", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(top = 10.dp))
        if (n > 0) Text("ボイスに $n 人", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
        Spacer(Modifier.height(16.dp))
        Button(onClick = actions.enter) { Text("部室に入る") }
        room.notice?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 10.dp))
        }
    }
}

// MARK: - Keeping the tabs and the features in step

/**
 * Opening a tab opens its feature (☗ / 🎮 / 🍻 / 📺; the club room is entered with its door), leaving it closes it
 * (📺 goes on in its small window while a video plays; the club room's voice goes on — オーナー 2026-12-06「話したまま」).
 * A feature opened from elsewhere (a chat card, a notification, ⤓ on 📺's small window) brings its tab up: its open
 * state drives the switch, so a notification moves the pager once (a move to the chat first and then to the tab froze
 * the iPhone app).
 * [shown]: the tab on screen (the settled page on a phone, the left pane on a wide screen); [target]: where the
 * switch is going (a phone's page before it settles); [show]: bring a tab up.
 */
@Composable
fun FeatureTabSync(store: ChatStore, shown: MainTab, target: () -> MainTab, show: (MainTab) -> Unit) {
    val context = LocalContext.current
    val targetNow by rememberUpdatedState(target)
    val showNow by rememberUpdatedState(show)
    var previous by remember { mutableStateOf<MainTab?>(null) }
    LaunchedEffect(shown) {
        previous?.takeIf { it != shown }?.let { leave(store, it, targetNow()) }
        enter(store, shown, context)
        previous = shown
    }
    // Also an open made before this was in place (a notification tapped at launch).
    val shogiOpen = store.shogi.enabled && store.shogi.open
    val gameOpen = store.minigame.enabled && store.minigame.open
    val offkaiOpen = store.offkai.enabled && store.offkai.open
    val watchDocked = store.watch.open && store.watch.mode == WatchStore.Mode.DOCKED
    val roomTick = store.roomTabTick
    LaunchedEffect(shogiOpen) { if (shogiOpen && targetNow() != MainTab.SHOGI) showNow(MainTab.SHOGI) }
    LaunchedEffect(gameOpen) { if (gameOpen && targetNow() != MainTab.GAME) showNow(MainTab.GAME) }
    LaunchedEffect(offkaiOpen) { if (offkaiOpen && targetNow() != MainTab.OFFKAI) showNow(MainTab.OFFKAI) }
    LaunchedEffect(watchDocked) { if (watchDocked && targetNow() != MainTab.WATCH) showNow(MainTab.WATCH) }
    // 🎧「この端末で続ける」 to the club room: its tab.
    LaunchedEffect(roomTick) { if (roomTick > 0 && store.room.enabled && targetNow() != MainTab.ROOM) showNow(MainTab.ROOM) }
}

private fun enter(store: ChatStore, t: MainTab, context: android.content.Context) {
    when (t) {
        MainTab.SHOGI -> if (store.shogi.enabled && !store.shogi.open) store.shogi.open = true
        MainTab.GAME -> if (store.minigame.enabled && !store.minigame.open) store.minigame.open = true
        MainTab.OFFKAI -> if (store.offkai.enabled && !store.offkai.open) store.offkai.open = true
        MainTab.WATCH -> if (store.watch.enabled) {
            if (store.watch.open) store.watch.switchTo(WatchStore.Mode.DOCKED) else store.watch.show(context)
        }
        else -> Unit
    }
}

private fun leave(store: ChatStore, t: MainTab, target: MainTab) {
    // Opened again meanwhile (a ☗ card tapped while the swipe away was settling): it stays.
    if (target == t) return
    when (t) {
        MainTab.SHOGI -> store.shogi.open = false
        MainTab.GAME -> store.minigame.open = false
        MainTab.OFFKAI -> store.offkai.open = false
        MainTab.WATCH -> {
            val w = store.watch
            if (!w.open || w.mode != WatchStore.Mode.DOCKED) return
            if (w.title != null) w.switchTo(WatchStore.Mode.FLOATING) else w.close()
        }
        else -> Unit
    }
}
