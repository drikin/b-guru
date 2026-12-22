import SwiftUI
#if os(macOS)
import AppKit
typealias PlatformImage = NSImage
#else
import UIKit
typealias PlatformImage = UIImage
#endif

/// The few AppKit / UIKit differences the shared views need, in one place.
enum Platform {
    static func copy(_ text: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #else
        UIPasteboard.general.string = text
        #endif
    }

    static func open(_ url: URL) {
        #if os(macOS)
        NSWorkspace.shared.open(url)
        #else
        UIApplication.shared.open(url)
        #endif
    }
}

extension Image {
    init(platformImage: PlatformImage) {
        #if os(macOS)
        self.init(nsImage: platformImage)
        #else
        self.init(uiImage: platformImage)
        #endif
    }
}

extension Color {
    static let accentGreen = Color(red: 0.086, green: 0.639, blue: 0.290) // B-guru #16a34a
}

extension View {
    /// The chat opens at its bottom (the newest). Only where it first opens (macOS 15 / iOS 18+): a
    /// plain `.defaultScrollAnchor(.bottom)` also anchored every change of the content's height to the
    /// bottom — and it won over keepsBottomOnResize's "only while at the bottom" — so someone reading
    /// further up was moved whenever the lazy list re-estimated its height (swiping the iPhone's chat
    /// page off and back, a picture arriving): the list jumped to rows not drawn yet and looked blank
    /// until scrolled (drikin 2026-10-24「チャットのログが消えてスクロールすると復活する」).
    @ViewBuilder func opensAtBottom() -> some View {
        if #available(macOS 15.0, iOS 18.0, *) {
            self.defaultScrollAnchor(.bottom, for: .initialOffset)
        } else {
            self.defaultScrollAnchor(.bottom)
        }
    }

    /// When content height changes, keep the bottom edge fixed (chat reads
    /// bottom-up), so a row growing never pushes the latest messages out of view.
    /// Only while at the bottom: reading further up, new rows must not move the view.
    /// (macOS 15 / iOS 18+; older systems fall back to explicit scrolling.)
    @ViewBuilder func keepsBottomOnResize(_ enabled: Bool = true) -> some View {
        if #available(macOS 15.0, iOS 18.0, *) {
            self.defaultScrollAnchor(enabled ? .bottom : nil, for: .sizeChanges)
        } else {
            self
        }
    }

    /// Pull down at the top of the list to reload. iPhone / iPad: the system's
    /// .refreshable. Mac: SwiftUI has no pull there, so a trackpad pull past the top
    /// (the rubber band) does it, with a small spinner (macOS 15+).
    @ViewBuilder func pullToRefresh(_ action: @escaping @MainActor () async -> Void) -> some View {
        #if os(macOS)
        self.modifier(MacPullToRefresh(action: action))
        #else
        self.refreshable { await action() }
        #endif
    }

    /// A small text-link button (macOS has .link; iOS uses a borderless tinted button).
    @ViewBuilder func linkButton() -> some View {
        #if os(macOS)
        self.buttonStyle(.link)
        #else
        self.buttonStyle(.borderless)
        #endif
    }
}

/// True while an input method holds uncommitted text in the focused field —
/// Japanese conversion (Enter/↑/Esc belong to the IME then) or dictation.
/// SwiftUI's TextField does not expose this, so ask the text view itself.
@MainActor
enum TextComposition {
    static var isActive: Bool {
        #if os(macOS)
        return (NSApp.keyWindow?.firstResponder as? NSTextView)?.hasMarkedText() ?? false
        #else
        return (FirstResponderProbe.current() as? UITextInput)?.markedTextRange != nil
        #endif
    }

    #if os(macOS)
    /// Whether a conversion was open when the current Return went down — recorded before
    /// the input method sees the key, so the Return that confirms a conversion never
    /// sends even if SwiftUI only hears about it after the text is committed
    /// (docs/composer-keys.md).
    private(set) static var openAtReturn = false
    private static var monitor: Any?

    static func watchReturnKey() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
            if e.keyCode == 36 || e.keyCode == 76 { // Return, keypad Enter
                MainActor.assumeIsolated { openAtReturn = isActive }
            }
            return e
        }
    }
    #endif
}

#if os(iOS)
/// UIKit has no public "current first responder"; a nil-targeted action reaches it.
@MainActor
private enum FirstResponderProbe {
    static weak var found: UIResponder?
    static func current() -> UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(UIResponder.bguruReportFirstResponder), to: nil, from: nil, for: nil)
        return found
    }
}

extension UIResponder {
    @objc fileprivate func bguruReportFirstResponder() { FirstResponderProbe.found = self }
}
#endif

/// How much of the screen a keyboard docked at the bottom covers (iOS: MainView's KeyboardOverlapReader
/// sets it; 0 for the iPad's floating keyboard and on macOS).
@MainActor
@Observable
final class KeyboardLift {
    var height: CGFloat = 0
}

extension View {
    /// iOS, on each screen of a page's NavigationStack (the stack's root and what it pushes): SwiftUI's own
    /// keyboard avoidance off, and the screen's content ends at the top of a keyboard docked at the bottom
    /// (KeyboardLift from MainView). SwiftUI's own kept a docked keyboard's height free under the iPad's
    /// floating keyboard (リュー 2026-11-27). The lift has to be inside each screen: a padding outside the
    /// stack was overridden by the screens ignoring the keyboard. macOS: unchanged.
    func pageKeyboardAvoidanceOff() -> some View { modifier(PageKeyboardLift()) }
}

private struct PageKeyboardLift: ViewModifier {
    @Environment(KeyboardLift.self) private var lift: KeyboardLift?
    func body(content: Content) -> some View {
        #if os(iOS)
        content.padding(.bottom, lift?.height ?? 0).ignoresSafeArea(.keyboard)
        #else
        content
        #endif
    }
}

/// Hide the software keyboard wherever it is (tap outside the composer, page switch).
/// macOS has no software keyboard: no-ops there.
@MainActor
enum Keyboard {
    static func dismiss() {
        #if os(iOS)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #endif
    }

    #if os(iOS)
    private static var shown = false
    private static var observers: [NSObjectProtocol] = []
    #endif

    /// Follow whether the software keyboard is up (call once, early).
    static func startTracking() {
        #if os(iOS)
        guard observers.isEmpty else { return }
        let nc = NotificationCenter.default
        observers = [
            nc.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { shown = true }
            },
            nc.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { shown = false }
            },
        ]
        #endif
    }

    /// Hides the keyboard only when it is up (a page switch does this on every swipe).
    static func dismissIfShown() {
        #if os(iOS)
        if shown || observers.isEmpty { dismiss() }
        #endif
    }
}

extension View {
    /// Tapping this area (outside a text field) hides the keyboard. Simultaneous,
    /// so buttons, links and long-press menus inside keep working.
    @ViewBuilder func dismissesKeyboardOnTap() -> some View {
        #if os(iOS)
        simultaneousGesture(TapGesture().onEnded { Keyboard.dismiss() })
        #else
        self
        #endif
    }

    /// iOS-only modifiers that the shared timeline views use; no-ops on macOS.
    @ViewBuilder func inlineNavigationTitle() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }
}


#if os(macOS)
private struct FittingHintKey: PreferenceKey {
    static let defaultValue: String? = nil
    static func reduce(value: inout String?, nextValue: () -> String?) { value = nextValue() ?? value }
}

/// A text field whose hint fits on one line: a wrapped hint made the empty field two or three
/// lines tall in a narrow panel (drikin 2026-12-22). `hints`: longest first; the first that fits the
/// field's width is handed to `field` (none fits: the last).
struct FittingHint<Field: View>: View {
    let hints: [String]
    @ViewBuilder let field: (String) -> Field
    @State private var fitting: String?

    var body: some View {
        field(fitting.flatMap { hints.contains($0) ? $0 : nil } ?? hints.last ?? "")
            .background {
                // Never seen: the same font, laid out in the field's own width.
                ViewThatFits(in: .horizontal) {
                    ForEach(hints, id: \.self) { h in
                        Text(h).lineLimit(1).fixedSize().padding(.trailing, 4).preference(key: FittingHintKey.self, value: h)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .hidden()
                .accessibilityHidden(true)
            }
            .onPreferenceChange(FittingHintKey.self) { h in
                MainActor.assumeIsolated { if let h, fitting != h { fitting = h } }
            }
    }
}
#endif

/// Placeholder hints for composers that send on Return (Mac), longest first.
enum ComposerHint {
    static func with(_ base: String) -> [String] { ["\(base)（Enter 送信・⇧Enter 改行）", "\(base)（Enter 送信）", base] }
}

extension View {
    /// Same keys as the chat composer, for the timeline's reply bar and new post (Mac):
    /// Return sends, ⇧Return inserts a newline at the caret, and the Return that
    /// confirms a Japanese conversion only confirms it (onSubmit does not fire for it).
    /// iOS: unchanged here (the on-screen keyboard's return key is a newline).
    @ViewBuilder func returnSends(_ action: @escaping () -> Void) -> some View {
        #if os(macOS)
        // Return is handled here, not by .onSubmit: on a multi-line (vertical) TextField
        // onSubmit sometimes did not fire and the message just stayed (drikin 2026-10-19
        // "Enter でチャットが送信できないときがある"). During a Japanese conversion the
        // Return belongs to the input method (it confirms the conversion).
        self
            .onKeyPress(keys: [.return], phases: .down) { press in
                guard !TextComposition.isActive, !TextComposition.openAtReturn else { return .ignored }
                if press.modifiers.contains(.shift) || press.modifiers.contains(.option) {
                    guard let editor = NSApp.keyWindow?.firstResponder as? NSTextView else { return .ignored }
                    editor.insertNewlineIgnoringFieldEditor(nil)
                    return .handled
                }
                guard press.modifiers.isDisjoint(with: [.command, .control]) else { return .ignored }
                action()
                return .handled
            }
        #else
        self
        #endif
    }
}

/// The text box of the timeline's reply bar and new post — the same keys as the chat:
/// iOS uses the chat's ComposerTextView (hardware Return sends, ⇧Return / the on-screen
/// return key = newline, conversion-confirming Return only confirms); macOS a TextField
/// with `returnSends` (Return sends, ⇧Return newline).
struct PostTextInput: View {
    @Binding var text: String
    @Binding var isFocused: Bool
    let placeholder: String
    var minLines = 1
    var maxLines = 6
    let onSubmit: () -> Void
    /// 📷 iOS: ペースト / ⌘V of an image (no text on the pasteboard) attaches it — nil: text only.
    /// The Mac's ⌘V of an image is taken by the panel first (ChatPanel.sendEvent).
    var onPasteImage: ((Data) -> Void)? = nil
    #if os(macOS)
    @FocusState private var focused: Bool
    #endif

    var body: some View {
        // 🎤 音声入力は欄の右（押してもキーボードは出ない）。
        HStack(alignment: .bottom, spacing: 4) {
            field
            DictationButton(text: $text, size: 18, height: 28)
        }
    }

    @ViewBuilder private var field: some View {
        #if os(iOS)
        ComposerTextView(text: $text, isFocused: $isFocused, placeholder: placeholder,
                         minLines: minLines, maxLines: maxLines, onSubmit: { VoiceDictation.shared.stop(); onSubmit() }, onPasteImage: onPasteImage)
        #else
        FittingHint(hints: ComposerHint.with(placeholder)) { hint in
            TextField(hint, text: $text, axis: .vertical)
                .lineLimit(minLines...maxLines)
                .focused($focused)
                .returnSends { VoiceDictation.shared.stop(); onSubmit() }
                .onChange(of: isFocused, initial: true) { _, v in if focused != v { focused = v } }
                .onChange(of: focused) { _, v in if isFocused != v { isFocused = v } }
        }
        #endif
    }
}

#if os(macOS)
/// The Mac's pull-to-reload: pulling the list past its top by this much reloads once
/// (again only after it has gone back).
struct MacPullToRefresh: ViewModifier {
    let action: @MainActor () async -> Void
    @State private var pull: CGFloat = 0
    @State private var refreshing = false
    @State private var armed = true
    private let threshold: CGFloat = 56

    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content
                .onScrollGeometryChange(for: CGFloat.self) { g in
                    -(g.contentOffset.y + g.contentInsets.top)
                } action: { _, over in
                    // Only while pulled past the top: plain scrolling must not update state
                    // every frame (it made all scrolling heavier).
                    let p = max(0, over)
                    if p != pull, p > 0 || pull > 0 { pull = p }
                    if over <= 1, !armed { armed = true }
                    guard over > threshold, armed, !refreshing else { return }
                    armed = false
                    refreshing = true
                    Task { @MainActor in
                        await action()
                        refreshing = false
                    }
                }
                .overlay(alignment: .top) {
                    if refreshing || pull > 6 {
                        ProgressView()
                            .controlSize(.small)
                            .padding(.top, 6)
                            .opacity(refreshing ? 1 : min(1, pull / threshold))
                            .allowsHitTesting(false)
                    }
                }
        } else {
            content
        }
    }
}
#endif

#if os(macOS)
/// Space / ⇧Space / J / K scroll the timeline or the open thread when no text is being typed
/// (drikin 2026-10-24). The lists mark themselves (`keyScrollTarget()`); the panel sends the keys
/// (ChatPanel.sendEvent). The latest marked list still in the window wins: an open thread over
/// the timeline.
@MainActor enum KeyScroll {
    private final class Box { weak var view: NSScrollView?; init(_ v: NSScrollView) { view = v } }
    private static var marked: [Box] = []

    static func mark(_ v: NSScrollView) {
        marked.removeAll { $0.view == nil || $0.view === v }
        marked.append(Box(v))
    }

    static var current: NSScrollView? { marked.last { $0.view?.window != nil }?.view }

    /// Scrolls by `pages` of the visible height (+ down, − up).
    static func scroll(pages: CGFloat) -> Bool {
        guard let sv = current, let doc = sv.documentView else { return false }
        let clip = sv.contentView
        let step = clip.bounds.height * pages * (doc.isFlipped ? 1 : -1)
        let maxY = max(0, doc.frame.height - clip.bounds.height)
        var o = clip.bounds.origin
        o.y = min(max(0, o.y + step), maxY)
        guard o.y != clip.bounds.origin.y else { return true }
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.16
            clip.animator().setBoundsOrigin(o)
        }, completionHandler: { MainActor.assumeIsolated { sv.reflectScrolledClipView(clip) } })
        return true
    }
}

private struct KeyScrollAnchor: NSViewRepresentable {
    final class Marker: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil, let sv = enclosingScrollView { KeyScroll.mark(sv) }
        }
    }
    func makeNSView(context: Context) -> Marker { Marker() }
    func updateNSView(_ nsView: Marker, context: Context) {}
}
#endif

extension View {
    /// This scrolling list takes Space / J / K on the Mac (KeyScroll). Put on the list's content.
    @ViewBuilder func keyScrollTarget() -> some View {
        #if os(macOS)
        self.background(KeyScrollAnchor().allowsHitTesting(false))
        #else
        self
        #endif
    }
}
