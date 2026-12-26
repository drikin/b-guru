import SwiftUI

extension EnvironmentValues {
    /// The feature (☗ / 🎮 / 🍻 / 📺 / the club room) is a tab of its own, not a strip above the chat: it may
    /// use the whole height it is given (`setAreaHeight` then gets the page's height) — オーナー 2026-12-06
    /// 「タイムラインとか Podcast Player の並びにこれらの機能を全部」.
    @Entry var featureFillsPage = false
}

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
    static let order: [MainTab] = [.timeline, .chat, .dm, .room, .shogi, .game, .offkai, .watch, .beagle, .neta, .jukebox, .script]
    /// How many sit in the switch at most (then 「⋯」): the iPhone's title bar, the iPad's left column.
    nonisolated static let phoneMax = 6
    nonisolated static let padMax = 5
    /// The Mac's panel (its narrowest is about 300 points wide).
    nonisolated static let macMax = 6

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
            case .beagle:
                #if os(iOS)
                BeagleTalk.supported
                #else
                false
                #endif
            }
        }
    }

    /// (in the switch, under 「⋯」). The timeline and the chat always sit in the switch.
    func split(_ available: [MainTab], pad: Bool) -> (bar: [MainTab], more: [MainTab]) {
        Self.split(bar, available, pad: pad)
    }

    nonisolated static func split(_ bar: [MainTab], _ available: [MainTab], pad: Bool) -> (bar: [MainTab], more: [MainTab]) {
        split(bar, available, limit: pad ? Self.padMax : Self.phoneMax)
    }

    func split(_ available: [MainTab], limit: Int) -> (bar: [MainTab], more: [MainTab]) {
        Self.split(bar, available, limit: limit)
    }

    nonisolated static func split(_ bar: [MainTab], _ available: [MainTab], limit: Int) -> (bar: [MainTab], more: [MainTab]) {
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
        case .beagle: "🐶"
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
        case .beagle: "ビーグルと話す"
        }
    }
}

extension MainTab {
    /// ルーム・☗・🎮・🍻・📺 (what was inside the chat).
    var isFeature: Bool { [.room, .shogi, .game, .offkai, .watch].contains(self) }

    /// Something to notice on this tab (a dot on its segment, or on 「⋯」 while it is under it).
    @MainActor func attention(_ store: ChatStore) -> Bool {
        switch self {
        case .chat: store.unreadCount > 0
        case .dm: store.dm.totalUnread > 0
        case .shogi: store.shogi.attention > 0
        case .offkai: store.offkai.running != nil
        case .room: !store.room.inVoice.isEmpty
        case .watch: store.watch.title != nil && !store.watch.open
        default: false
        }
    }

    /// For the 「⋯」 menu's items.
    @MainActor func note(_ store: ChatStore) -> String {
        switch self {
        case .shogi where store.shogi.attention > 0: "（あなたの番）"
        case .offkai where store.offkai.running != nil: "（開催中）"
        case .room where !store.room.inVoice.isEmpty: "（ボイス \(store.room.inVoice.count) 人）"
        case .watch where store.watch.title != nil: "（再生中）"
        default: ""
        }
    }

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

// MARK: - The club room's door

/// The club room before entering: who is in its voice, and the door.
struct RoomDoor: View {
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

// MARK: - In the club room, on another tab

/// Above the chat while in the club room and its tab is not on screen: the voice goes on there (オーナー 2026-12-06
/// 「話したまま」), so say so, with the mic, the way back and 「出る」 (the room's own controls are on its tab).
struct RoomHereBar: View {
    let room: RoomStore
    let voice: VoiceStore
    let onOpen: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Text("🏠 部室にいます").font(.app(.caption, weight: .semibold))
            if voice.micOn { Text("🎙 話せます").font(.app(.caption)).foregroundStyle(Color.accentGreen) }
            Spacer(minLength: 4)
            Button(voice.micOn ? "マイクを切る" : "マイク") { Task { await room.setMic(!voice.micOn) } }
            Button("部室へ", action: onOpen)
            Button("出る") { Task { await room.toText() } }
                .accessibilityLabel("部室を出る")
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(Color.accentGreen.opacity(0.08))
    }
}
