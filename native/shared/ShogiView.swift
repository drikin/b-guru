import SwiftUI

// ☗ 将棋 above the chat: the lobby (募集・指名・届いた申し込み・対局中・最近の結果), a game
// (the board with names / clocks in its two bands, and a bar with moves, watchers and ⋯),
// the end (result, 再戦, 閉じる). Same flow as the web (src/components/shogi/ShogiPanel.tsx).

extension EnvironmentValues {
    /// ☗ 将棋, for the chat's game cards (nil = this member does not have it).
    @Entry var shogi: ShogiStore? = nil
}

struct ShogiScreen: View {
    @Environment(\.featureFillsPage) private var fillsPage
    let shogi: ShogiStore

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            // In a game the note takes the game's bar for its 3 s (no extra line).
            if let n = shogi.notice, shogi.selected == nil {
                HStack(alignment: .top, spacing: 4) {
                    Text(n).font(.app(.caption)).foregroundStyle(.orange)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button { shogi.notice = nil } label: { Image(systemName: "xmark").font(.app(.caption2)) }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("お知らせを閉じる")
                }
            }
            if let g = shogi.selected, g.isEnded, shogi.reviews.open, shogi.reviews.gameId == g.id {
                ShogiReviewView(shogi: shogi, rv: shogi.reviews, game: g)
            } else if let g = shogi.selected {
                if g.status == "open" || g.status == "offered" {
                    ShogiOfferView(shogi: shogi, game: g)
                } else {
                    ShogiGameView(shogi: shogi, game: g)
                }
            } else if shogi.selectedId != nil {
                Text("読み込み中…").font(.app(.callout)).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity).padding(.vertical, 20)
            } else if shogi.puzzles.open {
                ShogiPuzzleView(shogi: shogi, pz: shogi.puzzles)
            } else {
                // As tall as it needs; it scrolls only if it would pass half the chat.
                ViewThatFits(in: .vertical) {
                    ShogiLobby(shogi: shogi)
                    ScrollView { ShogiLobby(shogi: shogi) }
                }
                .frame(maxHeight: shogi.areaHeight > 0 ? shogi.areaHeight * (fillsPage ? 1 : shogi.expanded ? RoomZoom.expandedHeight : 0.5) : 360, alignment: .top)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 8)
        .padding(.top, 2)
        .padding(.bottom, 2)
    }
}

// MARK: - Lobby

/// Two buttons when nothing is on (drikin 2026-10-21「はやい、遅いも要らない」「シンプルなデザインに」:
/// fast games only); while the site's one game is open / offered / on, that game on one line
/// with its button. Same as the web's Lobby (src/components/shogi/ShogiPanel.tsx).
private struct ShogiLobby: View {
    let shogi: ShogiStore

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let g = shogi.currentGame {
                ShogiCurrentGame(shogi: shogi, game: g)
            } else if shogi.canPlay {
                HStack(spacing: 8) {
                    Button("対局を募集") { Task { await shogi.create(mode: "blitz") } }
                        .buttonStyle(.borderedProminent).tint(Color.accentGreen)
                    if shogi.beagle {
                        Button("🐶 ビーグルと対局") { Task { await shogi.startBeagle(mode: "blitz") } }
                            .buttonStyle(.bordered).tint(.orange)
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            } else {
                Text("対局はありません").font(.app(.caption)).foregroundStyle(.secondary)
            }
            // 🧩 練習問題 is not a game: open any time (☗ コーチ 第 3 弾).
            Button("🧩 練習問題（詰将棋・手筋）") { Task { await shogi.puzzles.show() } }
                .buttonStyle(.bordered).tint(.teal)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("shogiPuzzles")
        }
        .controlSize(.small)
        .disabled(shogi.busy)
    }
}

/// The site's one game on one line: 「対局中 ☗A vs ☖B 12手 [指す/観戦]」 or 「募集中 A さん [受ける]」.
private struct ShogiCurrentGame: View {
    let shogi: ShogiStore
    let game: ShogiGame

    var body: some View {
        let g = game
        let me = shogi.me
        let mine = me != nil && g.creator?.userId == me
        HStack(spacing: 8) {
            Group {
                if g.isActive {
                    Text("対局中 ").foregroundStyle(.secondary) + Text("\(g.playersText) \(g.ply)手")
                } else if g.status == "offered" {
                    Text("申し込み中 ").foregroundStyle(.secondary) + Text("\(g.creator?.name ?? "?") → \(g.invitee?.name ?? "?")")
                } else {
                    Text("募集中 ").foregroundStyle(.secondary) + Text(mine ? "あなた" : "\(g.creator?.name ?? "?") さん")
                }
            }
            .font(.app(.callout))
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            if g.isActive {
                Button(shogi.myColor(in: g) != nil ? "指す" : "観戦") { shogi.select(g.id) }
                    .buttonStyle(.borderedProminent).tint(Color.accentGreen)
            } else if mine {
                if shogi.selfPlay, g.status == "open" {
                    Button("自分と指す（テスト）") { Task { await shogi.accept(g.id) } }.buttonStyle(.bordered)
                }
                Button("取り下げる") { Task { await shogi.cancel(g.id) } }.buttonStyle(.bordered)
            } else if shogi.canPlay, g.status == "open" || g.invitee?.userId == me {
                Button("受ける") { Task { await shogi.accept(g.id) } }
                    .buttonStyle(.borderedProminent).tint(Color.accentGreen)
                if g.status == "offered" { Button("断る") { Task { await shogi.decline(g.id) } }.buttonStyle(.bordered) }
            }
        }
        .controlSize(.small)
        .lineLimit(1)
        .padding(.vertical, 4)
    }
}

/// An open / offered game opened from a notification: the same one line, and back to the lobby.
private struct ShogiOfferView: View {
    let shogi: ShogiStore
    let game: ShogiGame

    var body: some View {
        HStack(spacing: 6) {
            Button { shogi.select(nil) } label: {
                Image(systemName: "chevron.backward").font(.app(size: 12, weight: .semibold))
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("ロビーへ")
            ShogiCurrentGame(shogi: shogi, game: game)
        }
    }
}

// MARK: - A game

struct ShogiGameView: View {
    @Environment(\.featureFillsPage) private var fillsPage
    let shogi: ShogiStore
    let game: ShogiGame
    @Environment(\.colorScheme) private var scheme
    @Environment(\.screenVisibility) private var visibility
    @State private var boardHeight: CGFloat = 0
    @State private var confirmResign = false

    private var g: ShogiGame { game }
    private var my: ShogiSide? { shogi.myColor(in: g) }
    #if os(macOS)
    private static let inlineResign = true
    #else
    private static let inlineResign = false
    #endif
    private var onScreen: Bool { visibility?.room ?? true }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            bar
            // Exactly as tall as the board says it is (no room above or below). Its size comes
            // from the width; past half the chat it is told to shrink (max_height).
            board(maxHeight: boardMax)
            if g.isEnded { endBanner }
        }
        // 観戦中の合図 (30 s) while this game is on screen and I only watch.
        .task(id: "\(g.id)|\(g.isActive)|\(my == nil)|\(onScreen)") {
            guard g.isActive, my == nil, onScreen else { return }
            while !Task.isCancelled {
                await shogi.watch(g.id)
                try? await Task.sleep(for: .seconds(30))
            }
        }
        #if os(iOS)
        .alert("投了しますか？", isPresented: $confirmResign) {
            Button("投了する", role: .destructive) { Task { await shogi.resign(g.id) } }
            Button("やめる", role: .cancel) {}
        } message: {
            Text("この対局は負けになります。")
        }
        #endif
    }

    // MARK: The bar: mode, moves, watchers, whose move, ⋯

    private var status: String {
        var s = "\(g.ply) 手"
        // The board's own band (last move, ⇅) is hidden to give the squares its height: the
        // last move is said here, ⇅ is in ⋯.
        if let lm = g.lastMove { s += "・\(lm.label)" }
        if let n = g.spectators, n > 0 { s += "・👀\(n)" }
        if g.isActive, let my {
            s += g.turnSide == my ? "・あなたの番" : (g.beagleSide == g.turnSide ? "・ビーグルが考え中…🐶" : "・相手の番")
        }
        if g.isActive, my == nil { s += "・\(g.turnSide.mark)の番" }
        return s
    }

    private var bar: some View {
        HStack(spacing: 6) {
            Button { shogi.select(nil) } label: {
                Image(systemName: "chevron.backward").font(.app(size: 12, weight: .semibold))
                    .frame(width: 22, height: 22).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .help("ロビーへ")
            .accessibilityLabel("ロビーへ")
            Group {
                // Mac: the question sits in this bar. A SwiftUI alert is a sheet — a separate
                // window on the floating panel, the kind that once drew the panel upside down
                // (2026-10-19, the picture viewer): no sheets in the panel.
                if Self.inlineResign && confirmResign {
                    HStack(spacing: 6) {
                        Text("投了しますか？").font(.app(.caption, weight: .semibold))
                        Button("投了する", role: .destructive) { confirmResign = false; Task { await shogi.resign(g.id) } }
                            .buttonStyle(.borderedProminent).tint(.red).controlSize(.mini)
                        Button("やめる") { confirmResign = false }.buttonStyle(.bordered).controlSize(.mini)
                    }
                } else if let n = shogi.notice {
                    // A note (3 s) in place of the status, so it adds no line.
                    Text(n).font(.app(.caption)).foregroundStyle(.orange)
                        .onTapGesture { shogi.notice = nil }
                } else {
                    Text(status)
                        .font(.app(.caption, weight: g.isActive && my == g.turnSide ? .semibold : .regular))
                        .foregroundStyle(g.isActive && my == g.turnSide ? Color.accentGreen : Color.secondary)
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.85)
            .frame(maxWidth: .infinity, alignment: .leading)
            ShogiExpandButton(expanded: Binding(get: { shogi.expanded }, set: { shogi.expanded = $0 }))
            Menu {
                if g.isActive, my != nil, shogi.canPlay {
                    if g.ply < 2 {
                        Button("取り消す（中断）", systemImage: "arrow.uturn.backward") { Task { await shogi.cancel(g.id) } }
                    }
                    Button("投了…", systemImage: "flag", role: .destructive) { confirmResign = true }
                    Divider()
                    Toggle("指す前に確認", isOn: Binding(get: { shogi.confirmMove }, set: { shogi.confirmMove = $0 }))
                    Toggle("駒の動きヒント", isOn: Binding(get: { shogi.moveHints }, set: { shogi.moveHints = $0 }))
                    Divider()
                }
                Button("盤を反転", systemImage: "arrow.up.arrow.down") {
                    shogi.setOrientation(shogi.orientation(for: g).other, for: g.id)
                }
                Button("ロビーへ", systemImage: "list.bullet") { shogi.select(nil) }
            } label: {
                Image(systemName: "ellipsis.circle").font(.app(size: 15))
            }
            .menuIndicator(.hidden)
            #if os(macOS)
            .menuStyle(.borderlessButton)
            #endif
            .fixedSize()
            .accessibilityLabel("対局のメニュー")
        }
        .frame(minHeight: 22)
    }

    // MARK: The board

    /// I am playing this game (the big board); watching gets the compact one.
    private var playing: Bool { my != nil && g.isActive }

    /// The board's height limit: 60 % (52 % in a short column) of the chat column, less this bar (and the end's buttons) — the
    /// chat keeps the other 40 % (drikin 2026-10-24: bigger for older eyes, the chat still in view; it was
    /// 38 % and the board came out small). The board squashes its squares vertically to fit and keeps the
    /// full width (drikin 2026-10-21「少し縦に圧縮してもいい」).
    private var boardMax: CGFloat? {
        guard shogi.areaHeight > 0 else { return nil }
        // A short column (an iPhone, the Mac panel's default size): 52 %, the squares a little squashed
        // instead, so the chat under it shows a few messages (drikin「特にスマホでチャットが見えるように」).
        // A tab of its own: the page less the rest (the top row, both clocks, 🐶's line) so all of it fits.
        if fillsPage { return max(220, shogi.areaHeight - 190 - (g.isEnded ? 50 : 0)) }
        let share: CGFloat = shogi.expanded ? RoomZoom.expandedHeight : shogi.areaHeight < 760 ? 0.52 : 0.6
        return max(220, shogi.areaHeight * share - 26 - (g.isEnded ? 50 : 0))
    }

    private func board(maxHeight: CGFloat?) -> some View {
        let blitzLive = g.isActive && g.isBlitz && onScreen
        return TimelineView(.periodic(from: .now, by: blitzLive ? 1 : 3600)) { ctx in
            let state = stateMessage(at: ctx.date, maxHeight: maxHeight)
            ShogiBoardWebView(
                url: boardURL,
                state: Self.json(state),
                stateKey: Self.json(state, excludingLabels: true),
                revision: shogi.moveRevision,
                labels: labelsJSON(at: ctx.date),
                commentary: commentaryJSON,
                onMove: { usi, label in Task { await shogi.play(usi: usi, label: label) } },
                onFlip: { o in shogi.setOrientation(o, for: g.id) },
                onHint: { Task { await shogi.hint() } },
                height: $boardHeight
            )
        }
        .frame(height: boardHeight > 0 ? boardHeight : (maxHeight ?? 360))
        // The whole width: the board sizes itself (at most 48 px a square, ~540 wide).
        .frame(maxWidth: .infinity)
        .accessibilityLabel("将棋盤")
    }

    private var boardURL: URL {
        var c = URLComponents(url: shogi.boardURL, resolvingAgainstBaseURL: false)
        c?.queryItems = [URLQueryItem(name: "theme", value: scheme == .dark ? "dark" : "light")]
        return c?.url ?? shogi.boardURL
    }

    private func label(_ side: ShogiSide, at now: Date) -> String {
        let name = g.player(side)?.name ?? "?"
        let turn = g.isActive && g.turnSide == side
        guard let c = ShogiClockNow.of(g, skew: shogi.skew, now: now) else {
            return name + (turn ? "（手番）" : "")
        }
        let main = side == .black ? c.black : c.white
        let byo = turn && c.byoyomi != nil ? " 秒読み \(Int((Double(c.byoyomi ?? 0) / 1000).rounded(.up)))" : ""
        let t = g.isActive && g.ply < 2 ? ShogiClockNow.format(g.clocks?.initialMs ?? main) : ShogiClockNow.format(main)
        return "\(name) \(t)\(byo)\(turn ? " ●" : "")"
    }

    private func labels(at now: Date) -> (top: String, bottom: String) {
        let bottom = shogi.orientation(for: g)
        return (label(bottom.other, at: now), label(bottom, at: now))
    }

    private func stateMessage(at now: Date, maxHeight: CGFloat?) -> [String: Any] {
        let l = labels(at: now)
        var m: [String: Any] = [
            "type": "state",
            "sfen": g.sfen,
            "my_color": my?.rawValue ?? NSNull(),
            "can_move": shogi.canMove(in: g),
            // ☗ コーチの 💡 ヒント: ビーグル戦の自分の番（盤が出すボタン。答えは実況の帯に届く）。
            "can_hint": shogi.canMove(in: g) && g.beagleSide != nil && my != g.beagleSide,
            "last_move": g.lastMove.map { ["usi": $0.usi, "label": $0.label] as [String: Any] } ?? NSNull(),
            "orientation": shogi.orientation(for: g).rawValue,
            "settings": ["confirm_move": shogi.confirmMove, "move_hints": shogi.moveHints],
            "compact": !playing,
            "theme": scheme == .dark ? "dark" : "light",
            "show_close": false,
            "hide_band": true,
            // The whole board (hands and bands too) fits this height (− the page's 12 px padding).
        ]
        // The whole board (hands and labels too) within this height (− the page's 12 px padding).
        if let maxHeight { m["max_height"] = max(160, Int(maxHeight) - 12) }
        // The clocks change every second: the state itself is compared without them.
        m["top_label"] = l.top
        m["bottom_label"] = l.bottom
        return m
    }

    /// ビーグルの実況 for the band under the board (the latest; none yet = no band).
    private var commentaryJSON: String {
        Self.json(shogi.commentary(for: g.id)?.boardMessage ?? ["type": "commentary", "text": NSNull()])
    }

    private func labelsJSON(at now: Date) -> String {
        let l = labels(at: now)
        return Self.json(["type": "labels", "top_label": l.top, "bottom_label": l.bottom])
    }

    static func json(_ m: [String: Any], excludingLabels: Bool = false) -> String {
        var m = m
        if excludingLabels { m["top_label"] = nil; m["bottom_label"] = nil }
        guard let d = try? JSONSerialization.data(withJSONObject: m, options: [.sortedKeys]) else { return "{}" }
        return String(decoding: d, as: UTF8.self)
    }

    // MARK: The end

    private var endBanner: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(g.resultText).font(.app(.caption, weight: .semibold)).lineLimit(1)
            HStack(spacing: 8) {
                if my != nil, shogi.canPlay {
                    if g.isBeagleGame {
                        Button("🐶 もう一局（先後交代）") { Task { await shogi.startBeagle(mode: "blitz", rematchOf: g.id) } }
                            .buttonStyle(.borderedProminent).tint(Color.accentGreen)
                    } else {
                        Button("再戦を申し込む（先後交代）") { Task { await shogi.create(mode: "blitz", rematchOf: g.id) } }
                            .buttonStyle(.borderedProminent).tint(Color.accentGreen)
                    }
                }
                if my != nil, g.ply >= 2 {
                    Button("🔍 振り返り") { Task { await shogi.reviews.show(gameId: g.id) } }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("shogiReview")
                }
                Button("閉じる") { shogi.select(nil) }.buttonStyle(.bordered)
            }
            .controlSize(.small)
            .lineLimit(1)
            .disabled(shogi.busy)
        }
        .padding(.vertical, 2)
    }
}

// MARK: - The chat's game card

/// kind "shogi" in the chat: a small picture of the board (dots only) and 「観戦する」.
/// Redrawn from the game's `shogi` events (the message itself is not rewritten per move).
struct ShogiChatCard: View {
    let shogi: ShogiStore
    let gameId: Int
    let body_: String

    var body: some View {
        let g = shogi.games.first { $0.id == gameId }
        if let g, g.isActive {
            // 「☗A vs ☖B 対局中 ⚡ 12手 [観戦]」 — one line, redrawn by the game's events.
            HStack(spacing: 8) {
                Text("\(g.playersText) 対局中 \(g.ply)手\(g.lastMove.map { " \($0.label)" } ?? "")")
                    .font(.app(.caption))
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(shogi.myColor(in: g) != nil ? "盤を開く" : "観戦") { shogi.openGame(gameId) }
                    .buttonStyle(.bordered)
                    .tint(Color.accentGreen)
                    .controlSize(.mini)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(RoundedRectangle(cornerRadius: 8).fill(Color.accentGreen.opacity(0.07)))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.accentGreen.opacity(0.4)))
            .accessibilityElement(children: .combine)
        } else {
            // Over (or not known here): the result only, one small line; a tap shows the board.
            Text(g.map { $0.isEnded ? "\($0.playersText) \($0.resultText)" : body_ } ?? body_)
                .font(.app(.caption2))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .contentShape(Rectangle())
                .onTapGesture { shogi.openGame(gameId) }
                .accessibilityAddTraits(.isButton)
        }
    }
}

/// 9×9 dots (black's pieces dark, white's light) — no letters at 96 pt.
struct ShogiMiniBoard: View {
    let sfen: String
    var size: CGFloat = 96

    var body: some View {
        let cells = Self.cells(sfen)
        Canvas { ctx, sz in
            let c = sz.width / 9
            ctx.fill(Path(roundedRect: CGRect(origin: .zero, size: sz), cornerRadius: 4), with: .color(Color(red: 0.914, green: 0.788, blue: 0.541)))
            for (i, v) in cells.prefix(81).enumerated() where v != 0 {
                let r = CGRect(x: CGFloat(i % 9) * c + c * 0.14, y: CGFloat(i / 9) * c + c * 0.14, width: c * 0.72, height: c * 0.72)
                if v == 1 {
                    ctx.fill(Path(ellipseIn: r), with: .color(Color(red: 0.169, green: 0.114, blue: 0.055)))
                } else {
                    ctx.fill(Path(ellipseIn: r), with: .color(Color(red: 1, green: 0.973, blue: 0.902)))
                    ctx.stroke(Path(ellipseIn: r), with: .color(Color(red: 0.541, green: 0.416, blue: 0.212)), lineWidth: 0.8)
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel("盤の様子")
    }

    /// 0 empty, 1 black, 2 white, row by row from rank a.
    static func cells(_ sfen: String) -> [UInt8] {
        var out: [UInt8] = []
        let board = sfen.split(separator: " ").first ?? ""
        for ch in board where ch != "/" && ch != "+" {
            if let n = ch.wholeNumberValue { out += Array(repeating: 0, count: n) }
            else { out.append(ch.isUppercase ? 1 : 2) }
        }
        return out
    }
}

/// The ☗ 将棋 screen folded to one line (iPhone, while the keyboard is up): the game's state
/// and a way back to the board.
struct ShogiFoldedBar: View {
    let shogi: ShogiStore
    let onUnfold: () -> Void

    var body: some View {
        Button(action: onUnfold) {
            HStack(spacing: 6) {
                Text(summary).font(.app(.caption)).lineLimit(1)
                Spacer(minLength: 0)
                Text("盤を表示").font(.app(.caption, weight: .semibold)).foregroundStyle(Color.accentGreen)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var summary: String {
        guard let g = shogi.selected else { return "ロビー" + (shogi.offersToMe.isEmpty ? "" : "・申し込み \(shogi.offersToMe.count) 件") }
        var s = "\(g.playersText)・\(g.ply) 手"
        if let lm = g.lastMove { s += "・\(lm.label)" }
        if g.isEnded { s += "・終局" }
        else if g.isActive, let my = shogi.myColor(in: g) { s += g.turnSide == my ? "・あなたの番" : "・相手の番" }
        return s
    }
}

/// ⤢ 広げる / 戻す（将棋・散財ダッシュ）。部室の「広げる」と同じく、チャット欄の 85% まで。
struct ShogiExpandButton: View {
    @Binding var expanded: Bool

    var body: some View {
        Button {
            withAnimation(.easeOut(duration: 0.2)) { expanded.toggle() }
        } label: {
            Image(systemName: expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
                .font(.app(size: 12, weight: .semibold))
                .frame(width: 22, height: 22).contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .help(expanded ? "元の大きさに戻す" : "大きく表示")
        .accessibilityLabel(expanded ? "元の大きさに戻す" : "大きく表示")
    }
}

// MARK: - 🔍 盤で振り返り

/// My turning points of an ended game (src/components/shogi/ReviewView.tsx on the web): one moment at a time,
/// 指す前 / 指した手 / 良かった手 on a read-only board, the words in the coach band.
struct ShogiReviewView: View {
    let shogi: ShogiStore
    @Bindable var rv: ShogiReviewStore
    let game: ShogiGame
    @Environment(\.colorScheme) private var scheme
    @Environment(\.featureFillsPage) private var fillsPage
    @State private var boardHeight: CGFloat = 0

    private var boardMax: CGFloat? {
        guard shogi.areaHeight > 0 else { return nil }
        if fillsPage { return max(220, shogi.areaHeight - 150) }
        let share: CGFloat = shogi.expanded ? RoomZoom.expandedHeight : shogi.areaHeight < 760 ? 0.52 : 0.6
        return max(220, shogi.areaHeight * share - 60)
    }

    private var title: String {
        guard let r = rv.review, !r.moments.isEmpty else { return "🔍 振り返り" }
        return "🔍 振り返り・分かれ目 \(rv.index + 1) / \(r.moments.count)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(title).font(.app(.caption)).foregroundStyle(.secondary).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("対局に戻る") { rv.close() }.buttonStyle(.borderless).font(.app(.caption))
            }
            if let m = rv.moment {
                let names = (black: game.black?.name ?? "先手", white: game.white?.name ?? "後手")
                let state = rv.stateMessage(names: names, maxHeight: boardMax, dark: scheme == .dark)
                ShogiBoardWebView(
                    url: boardURL,
                    state: ShogiPuzzleView.json(state),
                    stateKey: ShogiPuzzleView.json(state),
                    revision: rv.revision,
                    labels: ShogiPuzzleView.json(["type": "labels", "top_label": state["top_label"] ?? "", "bottom_label": state["bottom_label"] ?? ""]),
                    commentary: ShogiPuzzleView.json(rv.commentaryMessage),
                    onMove: { _, _ in },
                    onFlip: { _ in },
                    onHint: {},
                    height: $boardHeight
                )
                .frame(height: boardHeight > 0 ? boardHeight : (boardMax ?? 360))
                .frame(maxWidth: .infinity)
                .accessibilityLabel("振り返りの将棋盤")
                Picker("局面", selection: $rv.show) {
                    Text("指す前").tag(ShogiReviewStore.Show.before)
                    Text("指した手").tag(ShogiReviewStore.Show.played)
                    Text("良かった手").tag(ShogiReviewStore.Show.best).disabled(m.sfenBest == nil)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .accessibilityIdentifier("shogiReviewShow")
                HStack(spacing: 8) {
                    Button("◀ 前の場面") { rv.go(-1) }.buttonStyle(.bordered).disabled(rv.index == 0)
                    Button("次の場面 ▶") { rv.go(1) }.buttonStyle(.bordered)
                        .disabled(rv.index >= (rv.review?.moments.count ?? 1) - 1)
                }
                .controlSize(.small)
                .frame(maxWidth: .infinity)
            } else {
                Text(rv.review == nil && rv.failure == nil ? "読み込み中…" : rv.text)
                    .font(.app(.callout)).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity).padding(.vertical, 20)
            }
        }
    }

    private var boardURL: URL {
        var c = URLComponents(url: shogi.boardURL, resolvingAgainstBaseURL: false)
        c?.queryItems = [URLQueryItem(name: "theme", value: scheme == .dark ? "dark" : "light")]
        return c?.url ?? shogi.boardURL
    }
}

// MARK: - 🧩 練習問題

/// A puzzle on the same board as a game (src/components/shogi/PuzzleView.tsx on the web): the question, the
/// answer check and the hints in the coach band; 答えを見る / 別の問題 / 次の問題 under it.
struct ShogiPuzzleView: View {
    let shogi: ShogiStore
    let pz: ShogiPuzzleStore
    @Environment(\.colorScheme) private var scheme
    @Environment(\.featureFillsPage) private var fillsPage
    @State private var boardHeight: CGFloat = 0

    private var boardMax: CGFloat? {
        guard shogi.areaHeight > 0 else { return nil }
        if fillsPage { return max(220, shogi.areaHeight - 150) }
        let share: CGFloat = shogi.expanded ? RoomZoom.expandedHeight : shogi.areaHeight < 760 ? 0.52 : 0.6
        return max(220, shogi.areaHeight * share - 60)
    }

    private var title: String {
        var t = "🧩 練習問題"
        if let p = pz.puzzle { t += "・\(ShogiPuzzleStore.tierNames[min(max(p.tier, 0), 4)])" }
        if let s = pz.stats {
            t += "・解いた \(s.solved) 問"
            if s.streak >= 2 { t += "・\(s.streak) 問連続 🔥" }
        }
        return t
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(title).font(.app(.caption)).foregroundStyle(.secondary).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("ロビー") { pz.close() }.buttonStyle(.borderless).font(.app(.caption))
            }
            if pz.puzzle != nil {
                let state = pz.stateMessage(maxHeight: boardMax, dark: scheme == .dark, confirmMove: shogi.confirmMove, moveHints: shogi.moveHints)
                ShogiBoardWebView(
                    url: boardURL,
                    state: Self.json(state),
                    stateKey: Self.json(state),
                    revision: pz.revision,
                    labels: Self.json(["type": "labels", "top_label": state["top_label"] ?? "", "bottom_label": state["bottom_label"] ?? ""]),
                    commentary: Self.json(pz.commentaryMessage),
                    onMove: { usi, _ in Task { await pz.play(usi: usi) } },
                    onFlip: { _ in },
                    onHint: { Task { await pz.hint() } },
                    height: $boardHeight
                )
                .frame(height: boardHeight > 0 ? boardHeight : (boardMax ?? 360))
                .frame(maxWidth: .infinity)
                .accessibilityLabel("練習問題の将棋盤")
            } else {
                Text(pz.phase == .failed ? pz.text : "読み込み中…").font(.app(.callout)).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity).padding(.vertical, 20)
            }
            HStack(spacing: 8) {
                if pz.phase == .done || pz.phase == .failed {
                    Button("次の問題") { Task { await pz.next() } }
                        .buttonStyle(.borderedProminent).tint(Color.accentGreen)
                } else {
                    Button("答えを見る") { Task { await pz.answer() } }.buttonStyle(.bordered)
                        .disabled(pz.phase != .play)
                    Button("別の問題") { Task { await pz.next() } }.buttonStyle(.borderless)
                        .disabled(pz.phase != .play)
                }
            }
            .controlSize(.small)
            .frame(maxWidth: .infinity)
        }
    }

    private var boardURL: URL {
        var c = URLComponents(url: shogi.boardURL, resolvingAgainstBaseURL: false)
        c?.queryItems = [URLQueryItem(name: "theme", value: scheme == .dark ? "dark" : "light")]
        return c?.url ?? shogi.boardURL
    }

    static func json(_ m: [String: Any]) -> String {
        guard let d = try? JSONSerialization.data(withJSONObject: m, options: [.sortedKeys]) else { return "{}" }
        return String(decoding: d, as: UTF8.self)
    }
}
