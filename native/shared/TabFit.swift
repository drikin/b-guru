import CoreGraphics

/// Chat or timeline (iPhone pages, the Mac panel switch).
enum MainTab: String, Hashable, CaseIterable {
    /// In the switch's order: 📰 💬 ✉️ 📝 📻 (✉️ DM a tab of its own right after the chat, 2026-11-08;
    /// 📝 ネタ帳 between ✉️ and 📻, 2026-11-14 「アプリはそもそも会員限定なので DM とプレイヤーの間のタブにネタ帳」;
    /// 📜 台本 the rightmost, 2026-11-14 「アプリは 1 番右のタブに追加」).
    case timeline, chat, dm, neta, jukebox, script
    /// iPhone: the club list, a page left of the timeline (not in the switch; 2026-11-09).
    case clubs
    /// iPhone / iPad: what was inside the chat (テキスト｜ルーム｜☗｜🎮｜🍻 and 📺), tabs of their own beside the
    /// timeline — on the iPad beside the chat (オーナー 2026-12-06「タイムラインとか Podcast Player の並びにこれらの
    /// 機能を全部実装してしまった方が、特に画面の広い iPad などでは 2 ペインになって…便利」). By default under 「⋯」.
    case room, shogi, game, offkai, watch
    /// iPhone / iPad: 🐶 ビーグルと話す — the AI inside this device (オーナー 2026-12-26). Under 「⋯」 first.
    case beagle
}

/// Which tabs sit in the switch and how wide each is — numbers only, so the tests can walk every width.
enum TabFit {
    /// Before anyone arranges them: the tabs the switch had before (nothing moves away), the new ones under 「⋯」.
    static let defaultBar: [MainTab] = [.timeline, .chat, .dm, .neta, .jukebox, .script]
    /// How many sit in the switch at most (then 「⋯」): the iPhone's title bar, the iPad's left column.
    static let phoneMax = 6
    static let padMax = 5
    /// The Mac's panel (its narrowest is about 300 points wide).
    static let macMax = 6

    static func split(_ bar: [MainTab], _ available: [MainTab], limit: Int) -> (bar: [MainTab], more: [MainTab]) {
        let must: [MainTab] = [.timeline, .chat].filter { available.contains($0) }
        var inBar = must + bar.filter { available.contains($0) && !must.contains($0) }
        inBar = Array(inBar.prefix(limit))
        // In the member's order, the timeline and the chat where they put them (or first).
        let ordered = bar.filter { inBar.contains($0) } + inBar.filter { !bar.contains($0) }
        return (ordered, available.filter { !ordered.contains($0) })
    }

    /// One segment's width: the usual one, and the narrowest that is still easy to tap.
    static let segment: CGFloat = 42
    static let segmentMin: CGFloat = 36
    /// Between two segments, and around them all.
    static let gap: CGFloat = 2
    /// What a title bar's own buttons take on its two sides together: the iPhone's widest page is 💬 (who is online
    /// and 🔈 on the left, its menu on the right), the iPad's left column has one button on each side.
    static let phoneSides: CGFloat = 160
    static let padSides: CGFloat = 140

    /// The switch for a bar `width` wide: as many tabs as fit between the bar's own buttons (at most phoneMax / padMax),
    /// the rest under 「⋯」. A fixed six ran under those buttons on an iPhone with every tab — 📰 and 「⋯」 could not
    /// be tapped (オーナー 2026-12-26「タブがあふれて操作できない」).
    static func fit(_ bar: [MainTab], _ available: [MainTab], width: CGFloat, pad: Bool)
        -> (bar: [MainTab], more: [MainTab], segment: CGFloat) {
        var limit = pad ? padMax : phoneMax
        while true {
            let s = split(bar, available, limit: limit)
            let each = share(s.bar.count + (s.more.isEmpty ? 0 : 1), width: width, pad: pad)
            if each >= segmentMin || limit <= 2 { return (s.bar, s.more, min(segment, max(segmentMin, each.rounded(.down)))) }
            limit = min(limit, s.bar.count) - 1
        }
    }

    /// How many tabs 「タブを並べ替え」 lets into a switch that also has 「⋯」.
    static func seats(width: CGFloat, pad: Bool) -> Int {
        let most = pad ? padMax : phoneMax
        return (2...most).last { share($0 + 1, width: width, pad: pad) >= segmentMin } ?? 2
    }

    /// What 「タブを並べ替え」 saves. `saved`: the order it was opened with, `shown`: the part of it this device's switch
    /// had room for, `bar`: what the member left there. Nothing changed: nothing is lost by looking. Changed: the tabs
    /// they never saw in the list (no room here, or not on this device) keep a place after it, for a wider screen.
    static func keep(_ bar: [MainTab], saved: [MainTab], shown: [MainTab]) -> [MainTab] {
        bar == shown ? saved : bar + saved.filter { !bar.contains($0) && !shown.contains($0) }
    }

    /// What each of `n` segments gets between the bar's own buttons.
    private static func share(_ n: Int, width: CGFloat, pad: Bool) -> CGFloat {
        let room = width - (pad ? padSides : phoneSides) - 2 * gap
        return (room - gap * CGFloat(n - 1)) / CGFloat(max(n, 1))
    }
}
