import SwiftUI

/// Where the chat list scrolls (drikin 2026-10-19, from member feedback):
/// - Coming on screen with unread messages, it opens at the first one (top of the
///   view, under a "ここから未読" line). When they all fit on one screen the list
///   just stops at the bottom, as before.
/// - It follows new messages only while the member is at the bottom (or sent one).
///   Reading further up, it stays put and a "↓ 新着 N" button appears instead.
struct ChatScrolling: ViewModifier {
    let store: ChatStore
    let proxy: ScrollViewProxy
    @Binding var atBottom: Bool
    @Binding var newBelow: Int
    /// The list's scroll view (its content carries `listScrollHandle(list)`).
    let list: ListScrollHandle
    /// Whether the chat is the tab / page on screen. The Mac keeps the chat built under the
    /// timeline: scrolling its hidden lazy list each time a message arrived (three scrollTo,
    /// animated, while the member read the timeline) is the shape of the hang that froze the
    /// panel for good before (a hidden lazy list kept updating and never settled — drikin
    /// 2026-10-22 / 10-23). Hidden, it does not scroll; it catches up when it shows.
    @Environment(\.screenVisibility) private var visibility
    private var onScreen: Bool { visibility?.chat ?? true }
    /// The panel opened with unread messages while the chat was hidden: go to them once it shows.
    @State private var openPending = false
    /// At the bottom when it went off screen: back to the newest when it shows (the messages that came
    /// in meanwhile are below, so `atBottom` itself went false).
    @State private var leftAtBottom = false
    /// When the list last went to the unread line: coming on screen in the same moment must
    /// not then send it to the bottom (that also zeroed 「↓ 新着 N」).
    @State private var wentToUnreadAt = Date.distantPast
    /// When the list last went to a notification's message: the unread line / the bottom that
    /// coming on screen (and the app coming back) would also ask for must not take it away.
    @State private var jumpedAt = Date.distantPast
    /// When the chat last came on screen, and when the member last scrolled by hand. The unread line
    /// that the reconnect's list finds (up to 15 s after coming back) must not take the list away
    /// from where they have scrolled to meanwhile.
    @State private var shownAt = Date()
    @State private var handScrolledAt = Date.distantPast

    /// Whether coming on screen with unread messages opens the list at the 「ここから未読」 line: only
    /// when the member was at the newest (the line is then right after what they had read). Reading
    /// further up when the app went to the background or the page was swiped away, the list stays
    /// where they were and 「↓ 新着 N」 shows (drikin 2026-11-30「アプリが裏面に回って戻ってくると
    /// スクロール位置が変なところに行って、前回のスクロール位置がキープされない」— the messages that
    /// came in meanwhile took the list to their line, away from what was being read).
    private var opensAtUnread: Bool {
        (atBottom || leftAtBottom) && handScrolledAt < shownAt
    }

    /// A notification's message (`store.reveal`): there once the chat is on screen and the list
    /// holds it — a tap that launched the app comes before the first messages, a tap from another
    /// page before the chat page shows. Returns whether a target is waiting or was just gone to.
    @discardableResult private func jumpToTarget() -> Bool {
        guard let target = store.scrollTarget else { return false }
        guard onScreen, let row = store.rows.first(where: { $0.message.id == target }) else { return true }
        jumpedAt = Date()
        atBottom = false
        // Wait one runloop so a freshly shown page has laid out its rows, then once more:
        // a LazyVStack only estimates the rows it has not drawn yet.
        DispatchQueue.main.async {
            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(row.id, anchor: .center) }
            store.revealed(target)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { if onScreen { proxy.scrollTo(row.id, anchor: .center) } }
        return true
    }

    private var justJumped: Bool { Date().timeIntervalSince(jumpedAt) < 1.5 }

    /// Sending also shrinks the composer (and a LazyVStack only estimates rows it
    /// hasn't drawn), so one scroll can land short of the bottom. Scroll now, then
    /// again once the layout has settled.
    private func toBottom(animated: Bool) {
        if animated {
            withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo("bottom", anchor: .bottom) }
        } else {
            proxy.scrollTo("bottom", anchor: .bottom)
        }
        // (Not once the chat has gone off screen meanwhile; `visibility` is read when they run.)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { if onScreen { proxy.scrollTo("bottom", anchor: .bottom) } }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { if onScreen { proxy.scrollTo("bottom", anchor: .bottom) } }
    }

    /// Whether the list keeps its bottom edge fixed by itself when the content's height changes
    /// (`keepsBottomOnResize`). Not on the Mac: there the lazy list re-measuring rows it had only
    /// estimated moved the view to keep the bottom, which brought other rows in to measure, and
    /// so on — the main thread at 100 % for 20 s and more a few seconds after the panel opened
    /// (macOS 26, 419 messages; hangs.log 2026-10-24, LazyStack measureEstimates / updateItemPhases
    /// in every sample). The Mac follows by hand instead (`followGrowth`), a bounded number of times.
    #if os(macOS)
    static let anchorsSizeChanges = false
    #else
    static let anchorsSizeChanges = true
    #endif
    /// Where the list last was (BottomTracker writes it on every scroll; a plain box, so writing it
    /// redraws nothing).
    @State private var place = ScrollPlace()
    /// The last moments `followGrowth` scrolled.
    @State private var follows: [Date] = []

    /// Rows grew while the list was at the bottom: back to the bottom, once per update and at most
    /// 8 times in 3 s (more means the list is chasing its own estimates; it stops and says so).
    /// Not in the second after going to the unread line: the Mac's List (a table) puts its first
    /// offset at the bottom once its rows are in, after that jump, and following it took the list
    /// back down (where the member is is left to BottomTracker, which reads it from the scroll).
    private func followGrowth() {
        guard !Self.anchorsSizeChanges, onScreen, store.scrollTarget == nil, store.highlightId == nil,
              Date().timeIntervalSince(wentToUnreadAt) > 1 else { return }
        let now = Date()
        follows = follows.filter { now.timeIntervalSince($0) < 3 }
        guard follows.count < 8 else {
            if follows.count == 8 { HangWatch.note("chat follow stopped (rows kept changing height)"); follows.append(now) }
            return
        }
        follows.append(now)
        DispatchQueue.main.async { if onScreen, atBottom { proxy.scrollTo("bottom", anchor: .bottom) } }
    }

    private func scrollToUnread() {
        guard let id = store.unreadMarkerId,
              let row = store.rows.first(where: { $0.message.id == id }) else { return }
        wentToUnreadAt = Date()
        let unread = store.rows.filter { r in
            r.message.id >= id && !r.message.isAuthor && !r.message.isNotice
        }.count
        // Wait for the rows to be laid out (a freshly opened panel / first load),
        // then once more: a LazyVStack only estimates rows it has not drawn yet.
        DispatchQueue.main.async {
            proxy.scrollTo(row.id, anchor: .top)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                proxy.scrollTo(row.id, anchor: .top)
                newBelow = atBottom ? 0 : unread
            }
            // Then where it really is, once the list has settled (the Mac's List moved its offset
            // after these scrolls without a scroll change that BottomTracker reads): up at the
            // unread line → not at the bottom (「↓ 新着 N」, no following); all on the last screen
            // → at the bottom (following goes on). drikin 2026-11-21, QA.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                guard onScreen, let below = place.below, Date().timeIntervalSince(wentToUnreadAt) < 1 else { return }
                atBottom = below < 120
                newBelow = atBottom ? 0 : unread
            }
        }
    }

    func body(content: Content) -> some View {
        content
            .keepsBottomOnResize(Self.anchorsSizeChanges && atBottom && onScreen)
            .modifier(BottomTracker(atBottom: $atBottom, place: place, grewAtBottom: followGrowth))
            .modifier(HandScrollTracker { handScrolledAt = Date() })
            .onChange(of: store.scrollTarget) { _, _ in jumpToTarget() }
            .onChange(of: store.rows.last?.id) { _, _ in
                if jumpToTarget() { return }
                guard store.scrollTarget == nil, let last = store.rows.last?.message else { return }
                if !onScreen {
                    if !atBottom, !last.isAuthor, !last.isNotice { newBelow += 1 }
                    return
                }
                if last.isAuthor && last.id < 0 {
                    // My own message just went out: show it, and keep following while it
                    // settles (sending → sent, photos loading) — drikin 2026-10-19
                    // "投稿した時にスクロール位置が更新されない時がある".
                    atBottom = true
                    toBottom(animated: store.isVisible)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { if atBottom, onScreen { proxy.scrollTo("bottom", anchor: .bottom) } }
                } else if atBottom {
                    toBottom(animated: store.isVisible)
                } else if !last.isAuthor && !last.isNotice {
                    newBelow += 1
                }
            }
            .onChange(of: store.openSeq) { _, _ in
                if store.scrollTarget != nil || justJumped { openPending = false; return }
                if onScreen {
                    openPending = false
                    if opensAtUnread { scrollToUnread() }
                } else {
                    openPending = true
                }
            }
            .onChange(of: onScreen) { _, shown in
                guard shown else { leftAtBottom = atBottom; return }
                shownAt = Date()
                // After the rows caught up (the list unfreezes in the same update) and after a
                // jump the same update asked for (a notification's message, the unread line).
                DispatchQueue.main.async {
                    if jumpToTarget() || justJumped {
                        openPending = false
                    } else if openPending {
                        openPending = false
                        if opensAtUnread { scrollToUnread() }
                    } else if atBottom || leftAtBottom, store.scrollTarget == nil, store.highlightId == nil,
                              Date().timeIntervalSince(wentToUnreadAt) > 1 {
                        atBottom = true
                        newBelow = 0
                        proxy.scrollTo("bottom", anchor: .bottom)
                    }
                }
            }
            .onChange(of: atBottom) { _, bottom in
                if bottom { newBelow = 0 }
            }
            .overlay(alignment: .bottomTrailing) {
                // The fade is the button's own (as the timeline's): on the whole list it also
                // animated the lazy list's layout each time `atBottom` flipped, and that layout
                // moving could flip it again — a list that never settles (Mac side by side,
                // macOS 26: hangs.log 2026-10-25, an animation running in every sample).
                ZStack {
                    if !atBottom {
                        JumpButton(arrow: "↓", count: newBelow) {
                            JumpButton.jump(proxy, to: "bottom", anchor: .bottom, list: list, duration: 0.2)
                        }
                    }
                }
                .animation(.easeOut(duration: 0.15), value: atBottom)
            }
    }
}

/// "↓ 最新へ" / "↓ 新着 N" (chat) and "↑ 最新へ" / "↑ 新着 N" (timeline): back to the newest.
struct JumpButton: View {
    let arrow: String
    let count: Int
    let action: () -> Void

    var body: some View {
        let fresh = count > 0
        Button(action: action) {
            Text(fresh ? "\(arrow) 新着 \(count)" : "\(arrow) 最新へ")
                .font(.app(.caption, weight: .semibold))
                .monospacedDigit()
                .padding(.horizontal, 10).padding(.vertical, 6)
                .foregroundStyle(fresh ? Color.white : Color.primary)
                .background(fresh ? AnyShapeStyle(Color.accentGreen) : AnyShapeStyle(.regularMaterial), in: Capsule())
                .overlay(Capsule().strokeBorder(.separator.opacity(fresh ? 0 : 1)))
                .shadow(color: .black.opacity(0.12), radius: 3, y: 1)
        }
        .buttonStyle(.plain)
        .padding(10)
        .transition(.opacity)
        .accessibilityLabel(fresh ? "新着 \(count) 件、最新へ移動" : "最新へ移動")
    }

    /// Goes to the newest end. A flick's coasting first stops (`list`): while the list still coasted,
    /// the scroll lost to it and the button did nothing (drikin 2026-10-24
    /// 「スクロール中に最新へを押しても反応しない」).
    @MainActor
    static func jump(_ proxy: ScrollViewProxy, to id: String, anchor: UnitPoint, list: ListScrollHandle, duration: Double) {
        list.stopCoasting()
        withAnimation(.easeOut(duration: duration)) { proxy.scrollTo(id, anchor: anchor) }
    }
}

/// Whether the member is at the bottom, from where the list is scrolled to (macOS 15 /
/// iOS 18+). Only scrolling (or the view changing size) moves it: a new row growing the
/// content must not count as "scrolled up" — that made the list stop following right
/// after one's own message went out.
/// Where the chat list is scrolled to, kept outside SwiftUI's state (read when needed, never drawn).
@MainActor
final class ScrollPlace {
    /// How far the visible part's bottom is from the end of the content (nil before the first scroll geometry).
    var below: CGFloat?
}

private struct BottomTracker: ViewModifier {
    @Binding var atBottom: Bool
    let place: ScrollPlace
    /// The content grew under a list that was at the bottom (the Mac follows by hand, see
    /// ChatScrolling.anchorsSizeChanges).
    var grewAtBottom: () -> Void = {}

    /// When `atBottom` last changed (a list flipping it many times a second is reported).
    @State private var flips: [Date] = []
    /// When the list was last sent back to the bottom by `grewAtBottom`: where that scroll lands
    /// (short of the end while rows are still estimated) is not the member scrolling up.
    @State private var followedAt = Date.distantPast

    private func follow() {
        followedAt = Date()
        grewAtBottom()
    }

    private struct Metrics: Equatable {
        /// Where the visible part starts (moves only when scrolled) and how tall it is.
        var top: CGFloat
        var height: CGFloat
        /// How far the visible part's bottom is from the end of the content.
        var below: CGFloat
    }

    func body(content: Content) -> some View {
        if #available(macOS 15.0, iOS 18.0, *) {
            content.onScrollGeometryChange(for: Metrics.self) { g in
                Metrics(top: g.visibleRect.minY, height: g.visibleRect.height,
                        below: g.contentSize.height - g.visibleRect.maxY)
            } action: { old, new in
                place.below = new.below
                #if DEBUG
                if ProcessInfo.processInfo.environment["BGURU_LOG_BOTTOM"] != nil {
                    NSLog("[bottom] top %.0f→%.0f h %.0f→%.0f below %.0f→%.0f atBottom=%d", old.top, new.top, old.height, new.height, old.below, new.below, atBottom ? 1 : 0)
                }
                #endif
                if new.top == old.top, new.height == old.height, new.below > old.below + 1, atBottom {
                    follow()
                }
                // The panel / list changed size (resized, side by side): at the bottom it stays there.
                if new.height != old.height, atBottom, !ChatScrolling.anchorsSizeChanges {
                    follow()
                    return
                }
                if atBottom, new.below >= 120, Date().timeIntervalSince(followedAt) < 0.6 {
                    follow()
                    return
                }
                guard new.top != old.top || new.height != old.height else { return }
                // Near the end counts: a scroll to the bottom can land a little short while
                // rows the lazy stack only estimated get their real height. Leaving needs a
                // little more than coming back (no flipping to and fro at the edge).
                let bottom = atBottom ? new.below < 180 : new.below < 120
                if bottom != atBottom {
                    atBottom = bottom
                    flips = flips.filter { Date().timeIntervalSince($0) < 2 } + [Date()]
                    if flips.count == 20 { HangWatch.note("chat atBottom flipped 20 times in 2 s") }
                }
            }
        } else {
            content
        }
    }
}

/// Calls `scrolled` when the member drags the list (macOS 15 / iOS 18+; not the list's own scrolls).
private struct HandScrollTracker: ViewModifier {
    let scrolled: () -> Void
    func body(content: Content) -> some View {
        if #available(macOS 15.0, iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in
                if phase == .interacting { scrolled() }
            }
        } else {
            content
        }
    }
}

/// The last row of the list (the scroll target "bottom"). On systems without scroll
/// geometry it also tells whether the member is at the bottom.
struct ChatBottomSentinel: View {
    @Binding var atBottom: Bool
    var body: some View {
        if #available(macOS 15.0, iOS 18.0, *) {
            Color.clear.frame(height: 1).id("bottom")
        } else {
            Color.clear.frame(height: 1).id("bottom")
                .onAppear { atBottom = true }
                .onDisappear { atBottom = false }
        }
    }
}

/// The list's own scroll view, so 「最新へ」 can stop a flick's coasting before it jumps: SwiftUI's
/// scrollTo (animated or not) lost to the coasting on the iPhone. The Mac's momentum comes from the
/// trackpad, with nothing to stop here.
@MainActor
final class ListScrollHandle {
    #if os(iOS)
    weak var view: UIScrollView?
    #endif

    func stopCoasting() {
        #if os(iOS)
        // Setting the offset it already has, unanimated, ends the deceleration.
        guard let v = view, v.isDecelerating else { return }
        v.setContentOffset(v.contentOffset, animated: false)
        #endif
    }
}

#if os(iOS)
private struct ListScrollAnchor: UIViewRepresentable {
    let list: ListScrollHandle

    final class Marker: UIView {
        var list: ListScrollHandle?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            var v = superview
            while let s = v, !(s is UIScrollView) { v = s.superview }
            if let s = v as? UIScrollView { list?.view = s }
        }
    }

    func makeUIView(context: Context) -> Marker {
        let m = Marker()
        m.list = list
        return m
    }

    func updateUIView(_ m: Marker, context: Context) { m.list = list }
}
#endif

/// "ここから未読" — drawn above the first message that was unread on opening.
struct UnreadDivider: View {
    var body: some View {
        HStack(spacing: 8) {
            Rectangle().fill(Color.accentGreen.opacity(0.5)).frame(height: 1)
            Text("ここから未読").font(.app(.caption2, weight: .semibold)).foregroundStyle(Color.accentGreen)
                .fixedSize()
            Rectangle().fill(Color.accentGreen.opacity(0.5)).frame(height: 1)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

extension View {
    func chatScrolling(store: ChatStore, proxy: ScrollViewProxy, atBottom: Binding<Bool>, newBelow: Binding<Int>,
                       list: ListScrollHandle) -> some View {
        modifier(ChatScrolling(store: store, proxy: proxy, atBottom: atBottom, newBelow: newBelow, list: list))
    }

    /// Lets `list` reach this list's own scroll view. Put on the list's content.
    @ViewBuilder func listScrollHandle(_ list: ListScrollHandle) -> some View {
        #if os(iOS)
        self.background(alignment: .top) { ListScrollAnchor(list: list).frame(width: 0, height: 0).allowsHitTesting(false) }
        #else
        self
        #endif
    }
}

// MARK: - The composer's state, shared by the list and the composer

/// What the message box holds. A class the list and the composer both see, so that typing
/// (draft), mention suggestions and the send button re-run only the composer — not the
/// whole chat with every row (each keystroke used to re-evaluate all of them).
@MainActor
@Observable
final class ChatComposerModel {
    var draft: String
    /// The message open in the composer for editing (the list marks its row).
    var editingId: Int?
    /// ↩️ The message the next one replies to (the bar above the message box; ✕ or sending clears it).
    var replyTarget: ChatReplyRef?
    /// Photos attached to the next message (up to 4).
    let photos = PostDraft(maxImages: 4)
    /// iOS: the message box has the keyboard (bound to the text view).
    var focused = false
    /// Bumped when something asks the composer to take the focus (reply, edit, quote).
    private(set) var focusRequest = 0

    /// A short line above the message box (an edit that could not be saved). Clears itself.
    private(set) var notice: String?
    @ObservationIgnored private var noticeTask: Task<Void, Never>?

    init(draft: String = "") { self.draft = draft }

    /// An edit the server refused or never got (offline…): the text goes back into the box, still editing that
    /// message, so nothing typed is lost (2026-12-07 review: the box was cleared first and the row silently
    /// reverted). Only when the box is still free — the member may have started something else meanwhile.
    func editFailed(id: Int, text: String) {
        if draft.isEmpty, editingId == nil {
            editingId = id
            draft = text
            requestFocus()
        }
        show(notice: "編集を保存できませんでした。もう一度送ってください")
    }

    func show(notice text: String) {
        notice = text
        noticeTask?.cancel()
        noticeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            guard !Task.isCancelled else { return }
            self?.notice = nil
        }
    }

    func requestFocus() {
        focused = true
        focusRequest += 1
    }

    /// 🐶 button: `@ビーグル ` at the start (once), so the question goes to Beagle (drikin 2026-10-24:
    /// typing the mention every time was a chore).
    func callBeagle() {
        if !BeagleOnDevice.asksBeagle(draft) {
            draft = "@\(BeagleOnDevice.name) " + draft.trimmingCharacters(in: .whitespaces)
        }
        requestFocus()
    }

    /// Reply to a message: remember it (shown above the box, sent as reply_to_id) and put
    /// `@name ` at the start (keeps what was typed; the mention is what notifies them).
    func replyTo(_ m: ChatMessage) {
        if m.id > 0 { replyTarget = ChatReplyRef.to(m) }
        if let name = m.authorName, !name.isEmpty { replyTo(name) } else { editingId = nil; requestFocus() }
    }

    /// Reply to someone: `@name ` at the start of the composer (keeps what was typed).
    func replyTo(_ name: String) {
        let token = Mention.token(name)
        if !draft.hasPrefix(token) {
            draft = token + draft.trimmingCharacters(in: .whitespaces)
        }
        editingId = nil
        requestFocus()
    }

    func beginEdit(_ m: ChatMessage) {
        replyTarget = nil
        editingId = m.id
        draft = m.displayBody
        requestFocus()
    }

    func cancelEdit() {
        editingId = nil
        draft = ""
    }
}


/// ↩️ Above the message box while replying: 「〇〇さんへの返信」, the first words, ✕ to stop.
struct ReplyTargetBar: View {
    let composer: ChatComposerModel

    var body: some View {
        if let n = composer.notice {
            Text(n).font(.app(.caption)).foregroundStyle(.red)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 2)
                .accessibilityIdentifier("composer-notice")
        }
        if let t = composer.replyTarget, composer.editingId == nil {
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 1.5).fill(Color.accentGreen).frame(width: 3)
                VStack(alignment: .leading, spacing: 1) {
                    Text("↩︎ \(t.authorName ?? "") さんへの返信").font(.app(.caption)).fontWeight(.semibold)
                        .foregroundStyle(Color.accentGreen)
                    if !t.excerpt.isEmpty {
                        Text(t.excerpt).font(.app(.caption)).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                Button { composer.replyTarget = nil } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("返信をやめる")
            }
            .padding(.vertical, 4).padding(.trailing, 4)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .combine)
        }
    }
}

/// ↩️ Above a reply's bubble: who it answers and their first words. Tap → jump there.
struct ReplyQuote: View {
    let ref: ChatReplyRef
    var onJump: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 1.5).fill(Color.accentGreen.opacity(0.8)).frame(width: 3)
            if ref.gone {
                Text("↩︎ 元のメッセージは消えました").foregroundStyle(.secondary)
            } else {
                (Text("↩︎ \(ref.authorName ?? "")  ").fontWeight(.semibold).foregroundColor(.accentGreen)
                 + Text(ref.excerpt).foregroundColor(.secondary))
                    .lineLimit(1)
            }
        }
        .font(.app(.caption2))
        .padding(.vertical, 2)
        .fixedSize(horizontal: false, vertical: true)
        .contentShape(Rectangle())
        .onTapGesture { if !ref.gone { onJump?() } }
        .accessibilityElement(children: .combine)
        .accessibilityHint(ref.gone ? "" : "元のメッセージへ移動")
        .accessibilityAddTraits(ref.gone ? [] : .isButton)
    }
}

/// 🐶 next to the camera: puts @ビーグル in the message box (only where this device can answer).
struct BeagleCallButton: View {
    let composer: ChatComposerModel
    var size: CGFloat
    var height: CGFloat

    var body: some View {
        Button { composer.callBeagle() } label: {
            Image(systemName: "dog").font(.app(size: size))
                .frame(width: size + 10, height: height)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .help("ビーグルに聞く（この端末の AI が答えて、チャットの全員に見えます）")
        .accessibilityLabel("ビーグルに聞く")
    }
}

/// 🐶 Beagle is writing an answer on this device.
struct BeagleThinkingLine: View {
    var body: some View {
        HStack(spacing: 6) {
            ProgressView().controlSize(.small)
            Text("🐶 ビーグルが考え中…（この端末の AI）").font(.app(.caption)).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
        .transition(.opacity)
    }
}