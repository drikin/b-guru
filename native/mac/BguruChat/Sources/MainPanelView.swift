import SwiftUI

/// The menu-bar panel: chat or timeline, switched at the top (⌘1 / ⌘2).
/// The same timeline views as the iPhone / iPad app (native/shared).
struct MainPanelView: View {
    @Bindable var store: ChatStore
    let timeline: TimelineStore
    @Bindable var pin: PinState
    let onClose: () -> Void
    let onSignOut: () -> Void

    private var tab: MainTab {
        get { pin.tab }
        nonmutating set { pin.tab = newValue }
    }

    init(store: ChatStore, timeline: TimelineStore, pin: PinState, onClose: @escaping () -> Void,
         onSignOut: @escaping () -> Void, initialTab: MainTab = .chat) {
        self.store = store
        self.timeline = timeline
        self.pin = pin
        self.onClose = onClose
        self.onSignOut = onSignOut
        pin.tab = initialTab
        store.showChat = { [weak pin] in pin?.tab = .chat }
        store.showTab = { [weak pin] t in pin?.tab = t }
    }

    /// What can be seen (the tab shown, the panel open), for the views inside the tabs.
    @State private var visibility = ScreenVisibility()

    var body: some View {
        // All tabs stay built; switching only shows one and hides the others (instant,
        // and each keeps its scroll place — drikin 2026-10-19「さらにチューニング」).
        // This body never reads the tab: each slot reads it itself, so a switch (or the
        // panel coming and going) re-runs only the slots, not this view and its modifiers.
        ZStack {
            // Each tab in an Equatable wrapper: rebuilding the tabs with a fresh picker /
            // closures redrew every row of all three (measured).
            TabSlot(pin: pin, tab: .chat) {
                ChatTab(store: store, pin: pin, onClose: onClose, onSignOut: onSignOut).equatable()
            }
            TabSlot(pin: pin, tab: .timeline) {
                TimelineTab(store: store, timeline: timeline, pin: pin, onSignOut: onSignOut).equatable()
            }
            // ✉️ DM: a tab of its own right after the chat (the list and a conversation, the whole panel).
            // オーナー 2026-11-08「アプリ版のDMを素直にチャットの右のタブに移動」
            // ルーム・☗・🎮・🍻・📺: tabs of their own (オーナー 2026-12-06), on the left side by side. Built only while
            // shown: the board's / the game's web view would run off screen.
            ForEach([MainTab.room, .shogi, .game, .offkai, .watch], id: \.self) { t in
                // Also while the server has not answered (remembered on it at launch, offline): its page keeps the switch.
                if t.featureEnabled(store) || (store.capabilities == nil && pin.tab == t) { FeatureSlot(store: store, pin: pin, tab: t) }
            }
            if store.dm.enabled {
                TabSlot(pin: pin, tab: .dm) {
                    DMTab(store: store, pin: pin).equatable()
                }
            }
            SplitDivider(pin: pin)
            // 📝 ネタ帳: between ✉️ and 📻, the whole panel (the app is for members only, so no
            // guest view; オーナー 2026-11-14「DM とプレイヤーの間のタブにネタ帳を実装する」).
            if let path = netaPath {
                NetaSlot(store: store, pin: pin, path: path)
            }
            if jukeboxOn {
                JukeboxSlot(store: store, pin: pin)
            }
            // 📜 台本: the rightmost tab, after 📻, the whole panel like 📝 (its own web view and
            // login: NetaTabWeb.script; オーナー 2026-11-14「アプリは1番右のタブに追加」).
            if let path = scriptPath {
                NetaSlot(store: store, pin: pin, path: path, pane: .script, web: .script)
            }
            // 「ネタ帳に送る」 inside the panel (a sheet bigger than the panel drew wrongly).
            if let post = store.netaPost {
                Color.black.opacity(0.35).ignoresSafeArea()
                    .onTapGesture { store.netaPost = nil }
                    .zIndex(2) // above the shown tab (zIndex 1)
                NetaSheet(post: post, store: store) { store.netaPost = nil }
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                    .shadow(radius: 12)
                    .padding(16)
                    .id(post.id)
                    .zIndex(3)
            }
            // カスタム絵文字の登録（ピッカーの「＋ 登録」）もパネルの上に。registering はこの中だけが読む。
            EmojiRegisterOverlay().zIndex(4)
        }
        // ⚑ 通報・⃠ ブロック: laid over the whole panel, whichever tab asked.
        .safetyHost(store, timeline: timeline)
        // No mini player under the chat and the timeline (drikin 2026-10-20): the jukebox
        // tab, the media keys and Control Center play and pause.
        .environment(\.jukebox, jukeboxOn ? store.jukebox : nil)
        // 「チャットに引用」 / 「ネタ帳に送る」 / a post's link in the chat: closures made once
        // (store.showChat, set in init, shows the chat).
        .environment(\.quoteToChat, store.quoteToChat)
        .environment(\.watch, store.watch.enabled ? store.watch : nil)
        .environment(\.sendToNeta, store.sendToNeta)
        .environment(\.openURL, timeline.postLinkAction)
        .environment(\.screenVisibility, visibility)
        .task(id: jukeboxOn) { if jukeboxOn { await store.jukebox.load(path: store.capabilities?.jukeboxPath ?? "/api/agent/jukebox") } }
        .background(PanelTabWatcher(store: store, timeline: timeline, pin: pin, visibility: visibility, jukeboxOn: jukeboxOn))
        .background(PanelFeatureSync(store: store, pin: pin))
        .background {
            Button("") { tab = .timeline }.keyboardShortcut("1", modifiers: .command).hidden()
            Button("") { tab = .chat }.keyboardShortcut("2", modifiers: .command).hidden()
            if store.dm.enabled { Button("") { tab = .dm }.keyboardShortcut("3", modifiers: .command).hidden() }
            if jukeboxOn { Button("") { tab = .jukebox }.keyboardShortcut("4", modifiers: .command).hidden() }
            // 📝 is ⌘5: ⌘4 stays the player it has been since 2026-10-20 (no renumbering).
            if netaPath != nil { Button("") { tab = .neta }.keyboardShortcut("5", modifiers: .command).hidden() }
            // 📜 is ⌘6, the next number (the rightmost tab).
            if scriptPath != nil { Button("") { tab = .script }.keyboardShortcut("6", modifiers: .command).hidden() }
            // The text size (老眼対策): ⌘+ (also ⌘= / ⌘; on a JIS keyboard, where + is ⇧;), ⌘−, ⌘0.
            Button("") { TextScale.shared.larger() }.keyboardShortcut("+", modifiers: .command).hidden()
            Button("") { TextScale.shared.larger() }.keyboardShortcut("=", modifiers: .command).hidden()
            Button("") { TextScale.shared.larger() }.keyboardShortcut(";", modifiers: .command).hidden()
            Button("") { TextScale.shared.smaller() }.keyboardShortcut("-", modifiers: .command).hidden()
            Button("") { TextScale.shared.reset() }.keyboardShortcut("0", modifiers: .command).hidden()
        }
        // Text without a style of its own (and the input fields) at the app's text size too.
        .font(.app(.body))
    }

    private var jukeboxOn: Bool { store.capabilities?.jukeboxEnabled ?? false }
    /// 📝 the entrance path (only app-issued tokens get it).
    private var netaPath: String? { store.capabilities?.netaTabPath }
    /// 📜 the entrance path (only app-issued tokens of paid members get it).
    private var scriptPath: String? { store.capabilities?.scriptTabPath }

}

/// One tab of the panel: shown or kept hidden, from the tab it reads itself. Side by side
/// (PinState.split) the timeline takes the left and the chat the right; the same views move,
/// they are not built again (each keeps its scroll place).
private struct TabSlot<Content: View>: View {
    let pin: PinState
    let tab: MainTab
    @ViewBuilder let content: Content

    var body: some View {
        let side = pin.sideBySide
        let on = tab == .chat ? pin.chatShown : tab == .timeline ? pin.timelineShown : pin.tab == tab
        let width = !side ? nil : tab == .chat ? SplitLayout.chatWidth(pin.width) : SplitLayout.leftWidth(pin.width)
        content
            .frame(width: width)
            .frame(maxWidth: .infinity, alignment: tab == .chat ? .trailing : .leading)
            .shown(on)
    }
}

/// How the panel is shared side by side.
enum SplitLayout {
    /// The chat's part: a little under half, between 360 and 520.
    static func chatWidth(_ panel: CGFloat) -> CGFloat { min(520, max(360, (panel * 0.45).rounded())) }
    /// The left's part (the timeline or a feature).
    static func leftWidth(_ panel: CGFloat) -> CGFloat { panel - chatWidth(panel) - 1 }
}

/// A feature's tab (ルーム・☗・🎮・🍻・📺): drawn only while shown — the whole panel, or the left side by side.
private struct FeatureSlot: View {
    let store: ChatStore
    let pin: PinState
    let tab: MainTab

    var body: some View {
        if pin.leftShown == tab {
            FeatureTab(store: store, pin: pin, tab: tab)
                .frame(width: pin.sideBySide ? SplitLayout.leftWidth(pin.width) : nil)
                .frame(maxWidth: .infinity, alignment: .leading)
                .zIndex(1)
        }
    }
}

/// A feature's page: the switch on top (not side by side: the chat's switch is the one then), the feature
/// using the page's height below.
private struct FeatureTab: View {
    let store: ChatStore
    let pin: PinState
    let tab: MainTab

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if pin.sideBySide {
                    Text("\(TabArrangement.mark(tab)) \(TabArrangement.name(tab))").font(.app(.headline))
                } else {
                    PanelTabSwitch(store: store, pin: pin, pane: tab)
                }
                Spacer()
                if tab == .room, store.room.mode == .room {
                    Button("出る") { Task { await store.room.toText() } }
                        .accessibilityLabel("部室を出る")
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 10)
            .padding(.bottom, 8)
            Divider()
            // Top-anchored in the page's own size: anything taller runs off the bottom, never over the switch.
            Color.clear
                .overlay(alignment: .top) { content.environment(\.featureFillsPage, true) }
                .clipped()
        }
        .background(.regularMaterial)
        // ☗ wants room for its board: a short panel grows once (as it did above the chat).
        .onAppear { if tab == .shogi { pin.wantsHeight?(820) } }
    }

    @ViewBuilder private var content: some View {
        switch tab {
        case .room:
            if store.room.mode == .room {
                RoomView(room: store.room).padding(.horizontal, 8).padding(.bottom, 8)
            } else {
                RoomDoor(room: store.room)
            }
        case .shogi:
            if store.shogi.open { ShogiScreen(shogi: store.shogi).areaHeight { store.shogi.setAreaHeight($0) } }
        case .game:
            if store.minigame.open { MinigameScreen(minigame: store.minigame).areaHeight { store.minigame.setAreaHeight($0) } }
        case .offkai:
            if store.offkai.open { OffkaiScreen(offkai: store.offkai).areaHeight { store.offkai.setAreaHeight($0) } }
        case .watch:
            if store.watch.open && store.watch.mode == .docked {
                WatchDockView(watch: store.watch).areaHeight { store.watch.setAreaHeight($0) }
            } else {
                ContentUnavailableView {
                    Label("みんなで見る", systemImage: "play.rectangle")
                } actions: {
                    Button("開く") { store.watch.show(.docked) }.buttonStyle(.borderedProminent)
                }
            }
        default:
            EmptyView()
        }
    }
}

private extension View {
    /// The space the feature has (the page's height) — the feature sizes itself from it.
    /// Measured on a frame that never grows with the feature: a feature a little taller than the page made the
    /// frame grow, the measure with it, and the overflow was split above and below — the feature's top row (‹,
    /// the move, ⤢, ⋯) went under the bar (iPad 0.3.16, オーナー 2026-12-07「上の方のメニューが切れてる」).
    func areaHeight(_ set: @escaping (CGFloat) -> Void) -> some View {
        Color.clear
            .overlay(alignment: .top) { self }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { set($0) }
    }
}

/// Opening a feature's tab opens the feature (☗ / 🎮 / 🍻 / 📺; the club room is entered with its door), leaving
/// it closes it (📺 goes on in its own window while a video plays; the club room's voice goes on — オーナー
/// 2026-12-06「話したまま」). A feature opened from elsewhere (a chat card, a notification, ⧉ back from 📺's
/// window) brings its tab up. The same as the iPhone / iPad (FeatureTabSync there).
private struct PanelFeatureSync: View {
    let store: ChatStore
    let pin: PinState

    /// The feature on screen (and on for this member).
    private var active: MainTab? {
        guard let t = pin.leftShown, t.isFeature, t.featureEnabled(store) else { return nil }
        return t
    }

    private func show(_ t: MainTab) {
        guard pin.leftShown != t else { return }
        pin.tab = t
    }

    var body: some View {
        Color.clear
            .onChange(of: active, initial: true) { old, new in
                if let old, old != new { leave(old) }
                if let new { enter(new) }
            }
            .onChange(of: store.shogi.open, initial: true) { _, open in if open { show(.shogi) } }
            .onChange(of: store.minigame.open, initial: true) { _, open in if open { show(.game) } }
            .onChange(of: store.offkai.open, initial: true) { _, open in if open { show(.offkai) } }
            .onChange(of: store.watch.open && store.watch.mode == .docked, initial: true) { _, docked in
                if docked { show(.watch) }
            }
    }

    private func enter(_ t: MainTab) {
        switch t {
        case .shogi: if !store.shogi.open { store.shogi.show() }
        case .game: if !store.minigame.open { store.minigame.show() }
        case .offkai: if !store.offkai.open { store.offkai.show() }
        case .watch:
            if store.watch.open { if store.watch.mode != .docked { store.watch.setMode(.docked) } }
            else { store.watch.show(.docked) }
        default: break
        }
    }

    private func leave(_ t: MainTab) {
        guard pin.leftShown != t else { return }
        switch t {
        case .shogi: store.shogi.close()
        case .game: store.minigame.close()
        case .offkai: store.offkai.close()
        case .watch:
            guard store.watch.open, store.watch.mode == .docked else { return }
            if store.watch.title != nil { store.watch.setMode(.floating) } else { store.watch.close() }
        default: break
        }
    }
}

/// The line between the timeline and the chat, side by side.
private struct SplitDivider: View {
    let pin: PinState
    var body: some View {
        if pin.sideBySide {
            Rectangle().fill(Color(nsColor: .separatorColor))
                .frame(width: 1)
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.trailing, SplitLayout.chatWidth(pin.width))
                .allowsHitTesting(false)
                .zIndex(2)
        }
    }
}

/// The jukebox: built the first time it is opened, then kept like the others.
private struct JukeboxSlot: View {
    let store: ChatStore
    let pin: PinState
    @State private var built = false

    var body: some View {
        let on = pin.tab == .jukebox
        if built || on {
            JukeboxTab(store: store, pin: pin)
                .equatable()
                .shown(on)
                .onAppear { built = true }
        }
    }
}

/// 📝 ネタ帳: the web page is built the first time the tab is opened, then kept (its place and
/// login survive tab switches; NetaTabWeb re-enters after 6 hours). 📜 台本 uses it too
/// (pane .script, web .script).
private struct NetaSlot: View {
    let store: ChatStore
    let pin: PinState
    let path: String
    var pane: MainTab = .neta
    var web: NetaTabWeb = .shared
    @State private var built = false

    var body: some View {
        let on = pin.tab == pane
        if built || on {
            NetaTab(store: store, pin: pin, path: path, pane: pane, web: web)
                .equatable()
                .shown(on)
                .onAppear { built = true }
        }
    }
}

/// What follows the tab and the stores' requests to switch, kept out of the panel's body.
private struct PanelTabWatcher: View {
    let store: ChatStore
    let timeline: TimelineStore
    let pin: PinState
    let visibility: ScreenVisibility
    let jukeboxOn: Bool

    /// The tab shown, while the panel can be seen: the timeline's read marks and polling,
    /// the room's map and the record's turning follow this.
    private func updateVisibility() {
        let seen = pin.windowVisible
        // room: the club room's map and ☗'s clock — beside the chat or on a feature's tab.
        visibility.set(timeline: seen && pin.timelineShown, chat: seen && pin.chatShown,
                       jukebox: seen && pin.tab == .jukebox, room: seen && (pin.chatShown || pin.leftShown?.isFeature == true))
        // ✉️ read marks (and no notification for what is on screen) only while the DM tab shows.
        let dmShown = seen && pin.tab == .dm
        if store.dm.appVisible != dmShown { store.dm.appVisible = dmShown }
        if dmShown, store.dm.route == nil { store.dm.showList() }
        // Every minute only while the timeline can be seen (the tab stays built when hidden,
        // so appearing / disappearing said nothing about that).
        // Web 版のタイムラインのときは Web が自分で新着を取る。
        if visibility.timeline && !AppSettings.shared.webTimeline { timeline.startPolling() } else { timeline.stopPolling() }
    }

    var body: some View {
        Color.clear
            .onAppear { updateVisibility() }
            .onChange(of: pin.windowVisible) { _, seen in
                updateVisibility()
                // 📝 back on screen after a long while: NetaTabWeb enters again (6 h; the login lasts 12 h).
                if seen && pin.tab == .neta { NetaTabWeb.shared.shown() }
                if seen && pin.tab == .script { NetaTabWeb.script.shown() }
            }
            .onChange(of: pin.split) { _, _ in updateVisibility() }
            .onChange(of: pin.leftTab) { _, _ in updateVisibility() }
            .onChange(of: jukeboxOn) { _, on in if !on && pin.tab == .jukebox { pin.tab = .chat } }
            // A name in the chat, a notification, …: DMStore.open → the ✉️ tab shows it.
            .onChange(of: store.dm.openRequest, initial: true) { _, n in if n > 0 { pin.tab = .dm } }
            // A chat notification (ChatStore.reveal): the chat tab, then the list goes to the message.
            .onChange(of: store.revealRequest, initial: true) { _, n in if n > 0 { pin.tab = .chat } }
            .onChange(of: pin.tab) { _, t in
                updateVisibility()
                if t == .jukebox { pin.wantsHeight?(780) }
                if t == .neta { NetaTabWeb.shared.shown() }
                if t == .script { NetaTabWeb.script.shown() }
            }
            // The panel opens on the tab it was left on (PanelMemory); the chat's input gets
            // the caret only when the chat is the tab shown (ChatPanel.focusComposer).
            .onChange(of: store.capabilities) { _, caps in
                // Remembered on a feature's tab that is not on for this member (any more).
                if pin.tab.isFeature, caps != nil, !pin.tab.featureEnabled(store) { pin.tab = .chat }
                if pin.leftTab.isFeature, caps != nil, !pin.leftTab.featureEnabled(store) { pin.leftTab = .timeline }
                // Remembered on the jukebox, but the jukebox is not on for this member (any more).
                if pin.tab == .jukebox, caps != nil, !(caps?.jukeboxEnabled ?? false) { pin.tab = .chat }
                // Remembered on ✉️, but DM is not on for this member.
                if pin.tab == .dm, caps != nil, !(caps?.features?.dm?.enabled ?? false) { pin.tab = .chat }
                // Remembered on 📝, but this token has no ネタ帳 tab (an older token / server).
                if pin.tab == .neta, caps != nil, caps?.netaTabPath == nil { pin.tab = .chat }
                // The same for 📜 (not a paid member any more, an older token / server).
                if pin.tab == .script, caps != nil, caps?.scriptTabPath == nil { pin.tab = .chat }
            }
            // A feature switched off while its tab shows (the server's switch).
            .onChange(of: pin.tab.isFeature && !pin.tab.featureEnabled(store)) { _, off in
                if off, store.capabilities != nil { pin.tab = .chat }
            }
            // Side by side the left may be a feature while 💬 is the tab: back to the timeline there.
            .onChange(of: pin.leftTab.isFeature && !pin.leftTab.featureEnabled(store)) { _, off in
                if off, store.capabilities != nil { pin.leftTab = .timeline }
            }
            .onChange(of: timeline.openThread, initial: true) { _, id in
                guard let id else { return }
                pin.tab = .timeline
                // Web 版のタイムラインでは Web の #/post/<id> で開く（ネイティブの画面は作っていない）。
                if AppSettings.shared.webTimeline {
                    WebTimeline.shared.open(post: id)
                    timeline.openThread = nil
                }
            }
            .onChange(of: AppSettings.shared.webTimeline) { _, _ in updateVisibility() }
            .onAppear {
                WebTimeline.shared.onOpenChat = { [weak pin, weak store] mention, game in
                    // ☗ a game: its tab comes up by itself (PanelFeatureSync); two switches at once froze the iPhone.
                    if let game, store?.shogi.enabled == true { store?.shogi.openGame(game) } else { pin?.tab = .chat }
                    if let mention { store?.pendingQuote = mention }
                }
            }
    }
}

/// The switch shown at the top of every tab (shared screens take it as their picker).
typealias MainTabPicker = PanelTabSwitch

/// The switch at the top of every tab: 📰 💬 ✉️ 📝 📻 📜 and 「⋯」 with the rest (ルーム・☗・🎮・🍻・📺 until the member
/// puts them in the switch — オーナー 2026-12-06「よく使う＋⋯」; the same arrangement as the iPhone / iPad's,
/// kept on this Mac). Reads the tab and the unread count itself, so only it redraws when they change.
struct PanelTabSwitch: View {
    let store: ChatStore
    @Bindable var pin: PinState
    /// The tab this switch sits on.
    var pane: MainTab = .chat

    private var arrangement: TabArrangement { .shared }

    /// The tabs this member has, in the order they are listed.
    static func available(_ store: ChatStore) -> [MainTab] {
        TabArrangement.available(store: store, jukeboxOn: store.capabilities?.jukeboxEnabled ?? false, pad: false)
    }

    var body: some View {
        let (bar, more) = arrangement.split(Self.available(store), limit: TabFit.macMax)
        if pin.split {
            // Side by side: one switch (over the chat) — 📰💬 both, a feature on the left with 💬, or a whole-panel tab.
            if pane != .timeline && !pane.isFeature {
                HStack(spacing: 4) {
                    PanelTabs(selection: Binding(get: { splitSelection }, set: { pick($0) }), items: [
                        (.chat, store.unreadCount > 0 ? "📰💬●" : "📰💬", "タイムラインとチャット（⌘1 / ⌘2）"),
                    ] + bar.filter { $0 != .timeline && $0 != .chat }.map(item))
                    moreMenu(more)
                }
                .fixedSize()
            }
        } else {
            HStack(spacing: 4) {
                PanelTabs(selection: $pin.tab, items: bar.map(item))
                moreMenu(more)
            }
            .fixedSize()
        }
    }

    /// Side by side, the segment lit: 📰💬 for the timeline with the chat, the feature on the left, or the tab.
    private var splitSelection: MainTab {
        let t = pin.tab
        if t == .chat || t == .timeline { return pin.leftTab == .timeline ? .chat : pin.leftTab }
        return t
    }

    private func pick(_ t: MainTab) {
        if t == .chat, pin.split {
            pin.leftTab = .timeline
            pin.tab = .chat
        } else {
            pin.tab = t
        }
    }

    private func item(_ t: MainTab) -> (MainTab, String, String) {
        switch t {
        case .timeline: return (.timeline, "📰", "タイムライン（⌘1）")
        case .chat: return (.chat, store.unreadCount > 0 ? "💬●" : "💬", "チャット（⌘2）")
        case .dm:
            // ✉️ with the unread count (1:1 and groups together).
            let n = store.dm.totalUnread
            return (.dm, n > 0 ? "✉️ \(n > 99 ? "99+" : "\(n)")" : "✉️", n > 0 ? "DM、未読 \(n) 件（⌘3）" : "DM（⌘3）")
        case .jukebox: return (.jukebox, "📻", "プレイヤー（⌘4）")
        case .neta: return (.neta, "📝", "ネタ帳（⌘5）")
        case .script: return (.script, "📜", "台本（⌘6）")
        case .room where !store.room.inVoice.isEmpty:
            return (.room, "🏠 \(store.room.inVoice.count)", "部室（ボイス \(store.room.inVoice.count) 人）")
        default:
            // ☗ your move, 🍻 on now, 📺 playing in its window: a dot, as the chat's ● (iOS: TabBadge).
            return (t, TabArrangement.mark(t) + (t.attention(store) ? "●" : ""), TabArrangement.name(t) + t.note(store))
        }
    }

    /// The selection, as the segments see it (side by side 📰💬 stands for both).
    private var lit: MainTab { pin.split ? splitSelection : pin.tab }

    /// 「⋯」: the tabs not in the switch (its mark becomes the open one's while one of those is open), and which
    /// ones sit in the switch.
    private func moreMenu(_ more: [MainTab]) -> some View {
        let open = more.first { $0 == lit }
        // Something to notice under 「⋯」 (☗ your move, 🍻 on now, 🏠 voices, 📺 playing): a dot on it.
        let notice = open == nil && more.contains { $0.attention(store) }
        return Menu {
            ForEach(more, id: \.self) { t in
                Button("\(TabArrangement.mark(t))  \(TabArrangement.name(t))\(t.note(store))") { pick(t) }
            }
            if !more.isEmpty { Divider() }
            Menu("切り替えに出すタブ") {
                let shown = arrangement.split(Self.available(store), limit: TabFit.macMax).bar
                ForEach(Self.available(store).filter { $0 != .timeline && $0 != .chat }, id: \.self) { t in
                    Toggle("\(TabArrangement.mark(t))  \(TabArrangement.name(t))", isOn: Binding(
                        get: { shown.contains(t) },
                        set: { on in
                            // The whole saved order: tabs not on yet (📝 / 📻 before the server answers) stay in it.
                            var b = arrangement.bar
                            if on { if !b.contains(t) { b.append(t) } } else { b.removeAll { $0 == t } }
                            arrangement.setBar(b)
                        }))
                    .disabled(!shown.contains(t) && shown.count >= TabFit.macMax)
                }
                Divider()
                Button("最初の並びに戻す") { arrangement.setBar(TabFit.defaultBar) }
            }
        } label: {
            Text((open.map(TabArrangement.mark) ?? "⋯") + (notice ? "●" : ""))
                .font(.app(size: 12, weight: open == nil ? .regular : .semibold))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .padding(.horizontal, 6)
        .frame(height: 24)
        .background(RoundedRectangle(cornerRadius: 6).fill(open == nil ? Color.primary.opacity(0.07) : Color.accentColor.opacity(0.35)))
        .help(open.map { "\(TabArrangement.name($0))（ほかのタブ）" } ?? "ほかのタブ")
        .accessibilityLabel(open.map { "\(TabArrangement.name($0))（ほかのタブ）" } ?? "ほかのタブ")
        .accessibilityIdentifier("tab-more")
    }
}

/// ✉️ DM: the list and a conversation, the whole panel (no ✕: it is a tab; ← / ‹ go back to the list).
private struct DMTab: View, @MainActor Equatable {
    let store: ChatStore
    let pin: PinState
    static func == (a: Self, b: Self) -> Bool { a.store === b.store && a.pin === b.pin }
    var body: some View {
        DMScreen(dm: store.dm, tabPicker: AnyView(PanelTabSwitch(store: store, pin: pin, pane: .dm)))
            .environment(\.dmPresentation, .tab)
    }
}

/// The tabs, rebuilt only when what they show changes (Equatable by identity).
private struct ChatTab: View, @MainActor Equatable {
    let store: ChatStore
    let pin: PinState
    let onClose: () -> Void
    let onSignOut: () -> Void
    static func == (a: Self, b: Self) -> Bool { a.store === b.store && a.pin === b.pin }
    var body: some View {
        ChatView(store: store, pin: pin, onClose: onClose, onSignOut: onSignOut,
                 tabPicker: PanelTabSwitch(store: store, pin: pin))
    }
}

private struct TimelineTab: View, @MainActor Equatable {
    let store: ChatStore
    let timeline: TimelineStore
    let pin: PinState
    let onSignOut: () -> Void
    static func == (a: Self, b: Self) -> Bool { a.store === b.store && a.timeline === b.timeline && a.pin === b.pin }
    var body: some View {
        if AppSettings.shared.webTimeline {
            WebTimelineScreen(tabPicker: PanelTabSwitch(store: store, pin: pin, pane: .timeline))
                .background(.regularMaterial)
                // ネイティブの一覧は出さないが、新着の知らせ・ビーグルの材料に一度だけ読む。
                .task { if timeline.posts.isEmpty { await timeline.refresh() } }
        } else {
            TimelineScreen(timeline: timeline, capabilities: store.capabilities,
                           tabPicker: PanelTabSwitch(store: store, pin: pin, pane: .timeline), onReconnect: onSignOut)
                .background(.regularMaterial)
        }
    }
}

private struct JukeboxTab: View, @MainActor Equatable {
    let store: ChatStore
    let pin: PinState
    static func == (a: Self, b: Self) -> Bool { a.store === b.store && a.pin === b.pin }
    var body: some View {
        JukeboxScreen(jukebox: store.jukebox, path: store.capabilities?.jukeboxPath ?? "/api/agent/jukebox",
                      tabPicker: PanelTabSwitch(store: store, pin: pin, pane: .jukebox))
            .background(.regularMaterial)
    }
}

/// 📝 ネタ帳: the tab switch on top, the page (/neta/app, its own views and light/dark) below.
/// 📜 台本 is the same with pane .script and web .script (/neta/app/script).
private struct NetaTab: View, @MainActor Equatable {
    let store: ChatStore
    let pin: PinState
    let path: String
    var pane: MainTab = .neta
    var web: NetaTabWeb = .shared
    static func == (a: Self, b: Self) -> Bool { a.store === b.store && a.pin === b.pin && a.path == b.path && a.pane == b.pane && a.web === b.web }
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                PanelTabSwitch(store: store, pin: pin, pane: pane)
                Spacer()
                // 元記事をどこで開くか（2026-11-27、既定はこの中）。
                Menu { NetaLinksToggle() } label: { Image(systemName: "gearshape") }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .help("ネタ帳の設定")
                // No ⌘R here: the hidden tabs stay built and the web timeline's ↻ already has it.
                Button { web.reload() } label: { Image(systemName: "arrow.clockwise") }
                    .buttonStyle(.borderless)
                    .help("再読み込み")
            }
            .padding(.horizontal, 12)
            .padding(.top, 10)
            .padding(.bottom, 8)
            Divider()
            NetaTabView(path: path, web: web)
                .overlay { NetaReaderOverlay(reader: web.reader) }
        }
        .background(.regularMaterial)
        // The page follows the app's text size (⌘+ / ⌘− / ⌘0), like the web timeline.
        .onChange(of: TextScale.shared.scale) { _, s in web.setZoom(s) }
    }
}

/// A segmented switch whose segments are as wide as their labels.
private struct PanelTabs: View {
    @Binding var selection: MainTab
    let items: [(MainTab, String, String)]

    var body: some View {
        HStack(spacing: 2) {
            ForEach(items, id: \.0) { tab, label, help in
                let on = selection == tab
                Button { selection = tab } label: {
                    Text(label)
                        .font(.app(size: 12, weight: on ? .semibold : .regular))
                        .foregroundStyle(on ? Color.white : Color.primary)
                        .padding(.horizontal, 10)
                        .frame(height: 20)
                        .background(RoundedRectangle(cornerRadius: 5).fill(on ? Color.accentColor : Color.clear))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(help)
                .accessibilityLabel(help)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .background(RoundedRectangle(cornerRadius: 7).fill(Color.primary.opacity(0.07)))
        .fixedSize()
    }
}

private extension View {
    /// On screen, or kept built but invisible and untouchable. Not .disabled: that
    /// reached every row and redrew them all on each switch (measured). The chat drops
    /// the keyboard itself, and the timeline's shortcuts check that it is showing.
    func shown(_ on: Bool) -> some View {
        opacity(on ? 1 : 0)
            .allowsHitTesting(on)
            .accessibilityHidden(!on)
            .zIndex(on ? 1 : 0)
    }
}
