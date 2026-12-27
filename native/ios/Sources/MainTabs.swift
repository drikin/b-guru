import SwiftUI

// MARK: - The switch

/// The switch shown in place of every page's title (iPhone), or over the iPad's left column: the tabs in it,
/// then 「⋯」 with the rest (it shows the open one's mark while one of those is open) and 「タブを並べ替え」.
struct PagePicker: View, @MainActor Equatable {
    let store: ChatStore
    let pager: PagerState
    let jukeboxOn: Bool
    /// The title bar's width (the iPhone's page, the iPad's left column): how many tabs fit in the switch.
    let width: CGFloat
    /// iPad: the left column's switch (no 💬: the chat is the right column).
    var leftColumn = false

    static func == (a: Self, b: Self) -> Bool {
        a.store === b.store && a.pager === b.pager && a.jukeboxOn == b.jukeboxOn && a.width == b.width && a.leftColumn == b.leftColumn
    }

    @State private var arranging = false
    private var arrangement: TabArrangement { .shared }

    private var current: MainTab { leftColumn ? pager.leftTab : pager.tab }

    private func select(_ t: MainTab) {
        withAnimation(.easeOut(duration: 0.2)) {
            if leftColumn { pager.leftTab = t } else { pager.tab = t }
        }
    }

    var body: some View {
        let available = TabArrangement.available(store: store, jukeboxOn: jukeboxOn, pad: leftColumn)
        let (bar, more, segment) = TabFit.fit(arrangement.bar, available, width: width, pad: leftColumn)
        let moreOpen = more.contains(current)
        HStack(spacing: TabFit.gap) {
            ForEach(bar, id: \.self) { t in
                Button { select(t) } label: { segmentLabel(Text(TabArrangement.mark(t)), selected: current == t, width: segment) }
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
                    segmentLabel(moreOpen ? Text(TabArrangement.mark(current)) : Text(Image(systemName: "ellipsis")), selected: moreOpen, width: segment)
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
        .padding(TabFit.gap)
        .background(Capsule().fill(Color.primary.opacity(0.07)))
        .fixedSize()
        .sheet(isPresented: $arranging) {
            TabArrangeSheet(available: available, pad: leftColumn, width: width)
        }
    }

    private func segmentLabel(_ text: Text, selected: Bool, width: CGFloat) -> some View {
        text
            .font(.system(size: 17))
            .frame(width: width, height: 30)
            .background(Capsule().fill(selected ? Color.primary.opacity(0.14) : .clear))
            .contentShape(Capsule())
    }
}

/// The little marks on a tab: 💬 unread, ✉️ unread count, ☗ your move, 🍻 going on, 🏠 people in the voice,
/// 📺 a video on.
private struct TabBadge: View {
    let tab: MainTab
    let store: ChatStore

    /// The 🏠 count is drawn as its own badge, not a dot.
    static func attention(_ t: MainTab, store: ChatStore) -> Bool { t != .room && t.attention(store) }

    /// For the 「⋯」 menu's items.
    static func note(_ t: MainTab, store: ChatStore) -> String { t.note(store) }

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
    let width: CGFloat
    @Environment(\.dismiss) private var dismiss
    @State private var bar: [MainTab] = []
    @State private var more: [MainTab] = []
    /// The order on the sheet as it was opened (or put back to the first one), and the part of it shown as 「上」.
    @State private var saved: [MainTab] = []
    @State private var shown: [MainTab] = []

    /// What fits in this device's switch (a seventh of a narrow bar would run under its buttons).
    private var limit: Int { TabFit.seats(width: width, pad: pad) }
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
                        show(TabFit.defaultBar)
                    }
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("タブを並べ替え")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完了") {
                        TabArrangement.shared.setBar(TabFit.keep(bar, saved: saved, shown: shown))
                        dismiss()
                    }
                }
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() } }
            }
        }
        .onAppear { show(TabArrangement.shared.bar) }
    }

    private func show(_ order: [MainTab]) {
        let split = TabFit.split(order, available, limit: limit)
        saved = order
        shown = split.bar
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
            // Top-anchored in the page's own size: anything taller runs off the bottom, never under the bar.
            Color.clear
                .overlay(alignment: .top) { content.environment(\.featureFillsPage, true) }
                .clipped()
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
