import SwiftUI

// MARK: - Which tabs there are, which sit in the switch and which under 「⋯」

/// オーナー 2026-12-06: what was inside the chat (ルーム・☗・🎮・🍻・📺) becomes tabs of their own beside the
/// timeline and 📻 — on the iPad they open on the left with the chat on the right. Eleven do not fit in the
/// switch, so the ones used often sit in it and the rest are under 「⋯」 (オーナーの選択「よく使う＋⋯」). Which
/// ones sit in the switch is the member's own (「タブを並べ替え」, kept on this device).
@MainActor
@Observable
final class TabArrangement {
    static let shared = TabArrangement()
    private static let key = "mainTabBar"
    /// Before anyone arranges them: the tabs the switch had before (nothing moves away), the new ones under 「⋯」.
    nonisolated static let defaultBar: [MainTab] = [.timeline, .chat, .dm, .neta, .jukebox, .script]
    /// The order under 「⋯」 and in the iPhone's pages after the switch's ones.
    static let order: [MainTab] = [.timeline, .chat, .dm, .room, .shogi, .game, .offkai, .watch, .neta, .jukebox, .script]
    /// How many sit in the switch at most (then 「⋯」): the iPhone's title bar, the iPad's left column.
    nonisolated static let phoneMax = 6
    nonisolated static let padMax = 5

    /// The tabs in the switch, in the member's order (those this member does not have are skipped when drawn).
    private(set) var bar: [MainTab]

    init() {
        let saved = UserDefaults.standard.string(forKey: Self.key)?.split(separator: ",").compactMap { MainTab(rawValue: String($0)) }
        bar = saved ?? Self.defaultBar
    }

    func setBar(_ tabs: [MainTab]) {
        var seen = Set<MainTab>()
        bar = tabs.filter { $0 != .clubs && seen.insert($0).inserted }
        UserDefaults.standard.set(bar.map(\.rawValue).joined(separator: ","), forKey: Self.key)
    }

    /// The tabs this member has (on the iPad without 💬, which is always the right column).
    static func available(store: ChatStore, jukeboxOn: Bool, pad: Bool) -> [MainTab] {
        order.filter { t in
            switch t {
            case .timeline: true
            case .chat: !pad
            case .dm: store.dm.enabled
            case .neta: store.capabilities?.netaTabPath != nil
            case .jukebox: jukeboxOn
            case .script: store.capabilities?.scriptTabPath != nil
            case .room: store.room.enabled
            case .shogi: store.shogi.enabled
            case .game: store.minigame.enabled
            case .offkai: store.offkai.enabled
            case .watch: store.watch.enabled
            case .clubs: false
            }
        }
    }

    /// (in the switch, under 「⋯」). The timeline and the chat always sit in the switch.
    func split(_ available: [MainTab], pad: Bool) -> (bar: [MainTab], more: [MainTab]) {
        Self.split(bar, available, pad: pad)
    }

    nonisolated static func split(_ bar: [MainTab], _ available: [MainTab], pad: Bool) -> (bar: [MainTab], more: [MainTab]) {
        let limit = pad ? Self.padMax : Self.phoneMax
        let must: [MainTab] = [.timeline, .chat].filter { available.contains($0) }
        var inBar = must + bar.filter { available.contains($0) && !must.contains($0) }
        inBar = Array(inBar.prefix(limit))
        // In the member's order, the timeline and the chat where they put them (or first).
        let ordered = bar.filter { inBar.contains($0) } + inBar.filter { !bar.contains($0) }
        return (ordered, available.filter { !ordered.contains($0) })
    }

    static func mark(_ t: MainTab) -> String {
        switch t {
        case .timeline: "📰"
        case .chat: "💬"
        case .dm: "✉️"
        case .neta: "📝"
        case .jukebox: "📻"
        case .script: "📜"
        case .clubs: "🏷"
        case .room: "🏠"
        case .shogi: "☗"
        case .game: "🎮"
        case .offkai: "🍻"
        case .watch: "📺"
        }
    }

    static func name(_ t: MainTab) -> String {
        switch t {
        case .timeline: "タイムライン"
        case .chat: "チャット"
        case .dm: "DM"
        case .neta: "ネタ帳"
        case .jukebox: "プレイヤー"
        case .script: "台本"
        case .clubs: "部活"
        case .room: "部室"
        case .shogi: "将棋"
        case .game: "ゲーム"
        case .offkai: "オフ会"
        case .watch: "みんなで見る"
        }
    }
}

extension MainTab {
    /// ルーム・☗・🎮・🍻・📺 (what was inside the chat).
    var isFeature: Bool { [.room, .shogi, .game, .offkai, .watch].contains(self) }

    @MainActor func featureEnabled(_ store: ChatStore) -> Bool {
        switch self {
        case .room: store.room.enabled
        case .shogi: store.shogi.enabled
        case .game: store.minigame.enabled
        case .offkai: store.offkai.enabled
        case .watch: store.watch.enabled
        default: true
        }
    }
}

// MARK: - The switch

/// The switch shown in place of every page's title (iPhone), or over the iPad's left column: the tabs in it,
/// then 「⋯」 with the rest (it shows the open one's mark while one of those is open) and 「タブを並べ替え」.
struct PagePicker: View, @MainActor Equatable {
    let store: ChatStore
    let pager: PagerState
    let jukeboxOn: Bool
    /// iPad: the left column's switch (no 💬: the chat is the right column).
    var leftColumn = false

    static func == (a: Self, b: Self) -> Bool {
        a.store === b.store && a.pager === b.pager && a.jukeboxOn == b.jukeboxOn && a.leftColumn == b.leftColumn
    }

    @State private var arranging = false
    private var arrangement: TabArrangement { .shared }

    /// One segment's width (the marks are one emoji each).
    private static let segment: CGFloat = 42

    private var current: MainTab { leftColumn ? pager.leftTab : pager.tab }

    private func select(_ t: MainTab) {
        withAnimation(.easeOut(duration: 0.2)) {
            if leftColumn { pager.leftTab = t } else { pager.tab = t }
        }
    }

    var body: some View {
        let available = TabArrangement.available(store: store, jukeboxOn: jukeboxOn, pad: leftColumn)
        let (bar, more) = arrangement.split(available, pad: leftColumn)
        let moreOpen = more.contains(current)
        HStack(spacing: 2) {
            ForEach(bar, id: \.self) { t in
                Button { select(t) } label: { segmentLabel(Text(TabArrangement.mark(t)), selected: current == t) }
                    .buttonStyle(.plain)
                    .overlay(alignment: .topTrailing) { TabBadge(tab: t, store: store) }
                    .accessibilityLabel(TabArrangement.name(t))
                    .accessibilityAddTraits(current == t ? .isSelected : [])
            }
            if !more.isEmpty {
                Menu {
                    ForEach(more, id: \.self) { t in
                        Button { select(t) } label: {
                            Text("\(TabArrangement.mark(t))  \(TabArrangement.name(t))\(TabBadge.note(t, store: store))")
                        }
                    }
                    Divider()
                    Button("タブを並べ替え…", systemImage: "arrow.up.arrow.down") { arranging = true }
                } label: {
                    segmentLabel(moreOpen ? Text(TabArrangement.mark(current)) : Text(Image(systemName: "ellipsis")), selected: moreOpen)
                        .overlay(alignment: .topTrailing) {
                            if !moreOpen, more.contains(where: { TabBadge.attention($0, store: store) }) {
                                Circle().fill(Color.accentGreen).frame(width: 7, height: 7).offset(x: -6, y: 4)
                            }
                        }
                }
                .accessibilityLabel(moreOpen ? "\(TabArrangement.name(current))（ほかのタブ）" : "ほかのタブ")
                .accessibilityIdentifier("tab-more")
            }
        }
        .padding(2)
        .background(Capsule().fill(Color.primary.opacity(0.07)))
        .fixedSize()
        .sheet(isPresented: $arranging) {
            TabArrangeSheet(available: available, pad: leftColumn)
        }
    }

    private func segmentLabel(_ text: Text, selected: Bool) -> some View {
        text
            .font(.system(size: 17))
            .frame(width: Self.segment, height: 30)
            .background(Capsule().fill(selected ? Color.primary.opacity(0.14) : .clear))
            .contentShape(Capsule())
    }
}

/// The little marks on a tab: 💬 unread, ✉️ unread count, ☗ your move, 🍻 going on, 🏠 people in the voice,
/// 📺 a video on.
private struct TabBadge: View {
    let tab: MainTab
    let store: ChatStore

    static func attention(_ t: MainTab, store: ChatStore) -> Bool {
        switch t {
        case .chat: store.unreadCount > 0
        case .dm: store.dm.totalUnread > 0
        case .shogi: (store.shogi.attention) > 0
        case .offkai: store.offkai.running != nil
        case .watch: store.watch.title != nil && !store.watch.open
        default: false
        }
    }

    /// For the 「⋯」 menu's items.
    static func note(_ t: MainTab, store: ChatStore) -> String {
        switch t {
        case .shogi where store.shogi.attention > 0: "（あなたの番）"
        case .offkai where store.offkai.running != nil: "（開催中）"
        case .room where !store.room.inVoice.isEmpty: "（ボイス \(store.room.inVoice.count) 人）"
        case .watch where store.watch.title != nil: "（再生中）"
        default: ""
        }
    }

    var body: some View {
        switch tab {
        case .dm where store.dm.totalUnread > 0:
            let n = store.dm.totalUnread
            Text(n > 99 ? "99+" : "\(n)")
                .font(.system(size: 11, weight: .bold)).monospacedDigit()
                .foregroundStyle(.white)
                .padding(.horizontal, 4).padding(.vertical, 1)
                .background(Capsule().fill(Color.red))
                .fixedSize()
                .offset(x: 2, y: -5)
                .allowsHitTesting(false)
        case .room where !store.room.inVoice.isEmpty:
            Text("\(store.room.inVoice.count)")
                .font(.system(size: 10, weight: .bold)).monospacedDigit()
                .foregroundStyle(.white)
                .padding(.horizontal, 4).padding(.vertical, 1)
                .background(Capsule().fill(Color.accentGreen))
                .fixedSize()
                .offset(x: 2, y: -5)
                .allowsHitTesting(false)
        default:
            if Self.attention(tab, store: store) {
                Circle().fill(tab == .watch ? Color.red : Color.accentGreen).frame(width: 7, height: 7)
                    .offset(x: -6, y: 4)
                    .allowsHitTesting(false)
            }
        }
    }
}

/// 「タブを並べ替え」: which tabs sit in the switch (and in what order) and which go under 「⋯」.
private struct TabArrangeSheet: View {
    let available: [MainTab]
    let pad: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var bar: [MainTab] = []
    @State private var more: [MainTab] = []

    private var limit: Int { pad ? TabArrangement.padMax : TabArrangement.phoneMax }
    private static let fixed: Set<MainTab> = [.timeline, .chat]

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(bar, id: \.self) { t in
                        row(t)
                            .deleteDisabled(Self.fixed.contains(t))
                    }
                    .onMove { bar.move(fromOffsets: $0, toOffset: $1) }
                    .onDelete { idx in
                        let gone = idx.map { bar[$0] }
                        bar.remove(atOffsets: idx)
                        more = TabArrangement.order.filter { available.contains($0) && !bar.contains($0) }
                        _ = gone
                    }
                } header: {
                    Text("上に出すタブ（\(bar.count)/\(limit)）")
                } footer: {
                    Text("タイムラインとチャットはいつも上に出ます。上に出し切れないタブは「⋯」から開きます。")
                }
                Section("「⋯」に入れるタブ") {
                    ForEach(more, id: \.self) { t in
                        Button {
                            guard bar.count < limit else { return }
                            bar.append(t)
                            more.removeAll { $0 == t }
                        } label: {
                            HStack {
                                row(t)
                                Spacer()
                                Image(systemName: "plus.circle.fill")
                                    .foregroundStyle(bar.count < limit ? Color.accentGreen : Color.secondary)
                            }
                        }
                        .disabled(bar.count >= limit)
                        .accessibilityLabel("\(TabArrangement.name(t)) を上に出す")
                    }
                }
                Section {
                    Button("最初の並びに戻す", role: .destructive) {
                        // Saved with 完了 (キャンセル keeps the old order).
                        let split = TabArrangement.split(TabArrangement.defaultBar, available, pad: pad)
                        bar = split.bar
                        more = split.more
                    }
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("タブを並べ替え")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完了") {
                        // Tabs this device does not have keep their place in the saved order.
                        let others = TabArrangement.shared.bar.filter { !available.contains($0) }
                        TabArrangement.shared.setBar(bar + others)
                        dismiss()
                    }
                }
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() } }
            }
        }
        .onAppear(perform: load)
    }

    private func load() {
        let split = TabArrangement.shared.split(available, pad: pad)
        bar = split.bar
        more = split.more
    }

    private func row(_ t: MainTab) -> some View {
        HStack(spacing: 10) {
            Text(TabArrangement.mark(t)).frame(width: 28)
            Text(TabArrangement.name(t)).foregroundStyle(Color.primary)
        }
    }
}

// MARK: - The feature tabs' pages

/// A feature's page (ルーム・☗・🎮・🍻・📺): its own title bar with the switch, the feature using the page's height.
struct FeatureTabScreen: View {
    let tab: MainTab
    let store: ChatStore
    var tabPicker: PagePicker? = nil

    var body: some View {
        NavigationStack {
            content
                .environment(\.featureFillsPage, true)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .navigationTitle(TabArrangement.name(tab))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if let tabPicker { ToolbarItem(placement: .principal) { tabPicker } }
                    if tab == .room, store.room.mode == .room {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("出る") { Task { await store.room.toText() } }
                                .accessibilityLabel("部室を出る")
                        }
                    }
                }
                .pageKeyboardAvoidanceOff()
        }
    }

    @ViewBuilder private var content: some View {
        switch tab {
        case .room:
            if store.room.mode == .room {
                RoomView(room: store.room).padding(.horizontal, 8).padding(.bottom, 8)
            } else {
                RoomDoor(room: store.room)
            }
        // Drawn only while open (its tab on screen, FeatureTabSync): the iPhone lays every page out, and the game's /
        // the board's web view lives as long as its view — kept, it would run (and load) off screen.
        case .shogi:
            if store.shogi.open {
                ShogiScreen(shogi: store.shogi)
                    .frame(maxWidth: 760)
                    .areaHeight { store.shogi.setAreaHeight($0) }
            }
        case .game:
            if store.minigame.open {
                MinigameScreen(minigame: store.minigame)
                    .frame(maxWidth: 760)
                    .areaHeight { store.minigame.setAreaHeight($0) }
            }
        case .offkai:
            if store.offkai.open {
                OffkaiScreen(offkai: store.offkai)
                    .frame(maxWidth: 760)
                    .areaHeight { store.offkai.setAreaHeight($0) }
            }
        case .watch:
            if store.watch.open {
                WatchDockView(watch: store.watch)
                    .areaHeight { store.watch.setAreaHeight($0) }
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

/// The club room before entering: who is in its voice, and the door.
private struct RoomDoor: View {
    let room: RoomStore

    var body: some View {
        VStack(spacing: 14) {
            Spacer()
            Text("🏠").font(.system(size: 54))
            Text("部室").font(.title3.weight(.semibold))
            if !room.inVoice.isEmpty {
                Text("ボイスに \(room.inVoice.count) 人").font(.callout).foregroundStyle(.secondary)
            }
            Button {
                Task { await room.enter() }
            } label: {
                Label("部室に入る", systemImage: "door.left.hand.open").padding(.horizontal, 8)
            }
            .buttonStyle(.borderedProminent)
            .disabled(room.entering)
            if let notice = room.notice {
                Text(notice).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            Spacer()
        }
        .padding()
        .frame(maxWidth: .infinity)
    }
}

private extension View {
    /// The space the feature has (the page's height) — the feature sizes itself from it.
    func areaHeight(_ set: @escaping (CGFloat) -> Void) -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { set($0) }
    }
}

// MARK: - Keeping the tabs and the features in step

/// Opening a tab opens its feature (☗ / 🎮 / 🍻 / 📺; the club room is entered with its door), leaving it
/// closes it (📺 goes on in its small window while a video plays; the club room's voice goes on — オーナー
/// 2026-12-06「話したまま」). A feature opened from elsewhere (a chat card, a notification, ⤢ on 📺's small
/// window) brings its tab up.
struct FeatureTabSync: View {
    let store: ChatStore
    let pager: PagerState
    let paged: Bool

    /// The tab on screen: the settled page (iPhone) or the left column (iPad).
    private var shown: MainTab { paged ? pager.settledTab : pager.leftTab }

    /// Where the switch is going (iPhone: before the page has settled).
    private var target: MainTab { paged ? pager.tab : pager.leftTab }

    private func show(_ t: MainTab) {
        if paged { pager.tab = t } else { pager.leftTab = t }
    }

    var body: some View {
        Color.clear
            .onChange(of: shown) { old, new in
                leave(old)
                enter(new)
            }
            // initial: a notification tapped at launch may open one before this is in place.
            .onChange(of: store.shogi.open, initial: true) { _, open in if open, target != .shogi { show(.shogi) } }
            .onChange(of: store.minigame.open, initial: true) { _, open in if open, target != .game { show(.game) } }
            .onChange(of: store.offkai.open, initial: true) { _, open in if open, target != .offkai { show(.offkai) } }
            .onChange(of: store.watch.open && store.watch.mode == .docked, initial: true) { _, docked in
                if docked, target != .watch { show(.watch) }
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
        // Opened again meanwhile (a ☗ card tapped while the swipe away was settling): it stays.
        guard target != t else { return }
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
