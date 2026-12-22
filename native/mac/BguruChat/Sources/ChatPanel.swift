import AppKit
import SwiftUI

/// The chat window: a non-activating panel that drops from the menu bar like
/// Spotlight. It takes keyboard focus without pulling the app (or its other
/// windows) forward, and hides when you click elsewhere — unless pinned, in
/// which case it floats above everything on every Space (e.g. over OBS during
/// a broadcast) and remembers where you put it.
@MainActor
final class ChatPanel: NSPanel, NSWindowDelegate {
    private let store: ChatStore
    private let timeline: TimelineStore
    let pin = PinState()
    /// The panel is on screen (opened, not dismissed). The chat counts as seen — read marking, no notification
    /// for a new message — only while it is open AND the chat is on it: not with the timeline, ✉️ or a feature's
    /// tab in front (owner 2026-12-07: opening the panel on another tab used to mark the whole chat read and
    /// clear the iPhone's notifications).
    private(set) var isOpen = false
    func syncChatVisible() {
        let v = isOpen && pin.chatShown
        if store.isVisible != v { store.isVisible = v }
    }
    /// Bumped on every present/dismiss. A fade-out only hides the panel if no
    /// present() happened meanwhile — otherwise clicking the menu bar icon
    /// (which first takes focus away and starts a fade-out) would reopen the
    /// panel and then have the stale fade-out hide it again.
    private var generation = 0
    /// True between dismiss() and the end of its fade-out.
    private(set) var isDismissing = false
    /// When the panel last lost keyboard focus. Clicking the menu bar icon can
    /// itself take focus away a moment before the click action runs; a toggle
    /// must still see that as "the panel was in front" and close it.
    private var lastResignKeyAt: Date?

    /// Open and in front as far as a toggle is concerned.
    var isFrontForToggle: Bool {
        if isDismissing { return true } // already closing because of this very click
        guard isVisible, isOnActiveSpace else { return false } // pinned on another desktop: summon it here
        if isKeyWindow { return true }
        if let t = lastResignKeyAt, Date().timeIntervalSince(t) < 0.35 { return true }
        return false
    }

    init(store: ChatStore, timeline: TimelineStore, onSignOut: @escaping () -> Void) {
        self.store = store
        self.timeline = timeline
        super.init(contentRect: NSRect(x: 0, y: 0, width: 380, height: 560),
                   styleMask: [.titled, .closable, .resizable, .fullSizeContentView, .nonactivatingPanel],
                   backing: .buffered, defer: false)
        titleVisibility = .hidden
        titlebarAppearsTransparent = true
        isMovableByWindowBackground = true
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        becomesKeyOnlyIfNeeded = false
        collectionBehavior = Self.peekBehavior
        // Always above other apps' windows (drikin 2026-10-15「常に前面に」).
        level = .floating
        minSize = NSSize(width: 300, height: 320)
        standardWindowButton(.miniaturizeButton)?.isHidden = true
        standardWindowButton(.zoomButton)?.isHidden = true
        delegate = self
        animationBehavior = .utilityWindow
        let root = MainPanelView(store: store, timeline: timeline, pin: pin, onClose: { [weak self] in self?.dismiss() }, onSignOut: onSignOut,
                                 initialTab: PanelMemory.savedTab() ?? .chat)
        let host = PanelHostingView(rootView: root)
        // The content never sizes the panel; its size is the member's (and minSize above).
        // Growing to the content's ideal size made it wide (drikin 2026-10-19), and even
        // following only the content's minimum tied the window to whatever rows the
        // timeline's lazy list had built: a wide row coming on screen widened the window,
        // which rewrapped and rebuilt the rows, which changed the minimum again… — the
        // freezes while browsing the timeline (drikin 2026-10-20).
        host.sizingOptions = []
        contentView = host
        pin.wantsHeight = { [weak self] h in self?.grow(toHeight: h) }
        pin.onChange = { [weak self] pinned in self?.applyPin(pinned) }
        pin.openEmoji = { [weak self] in self?.openEmojiPalette() }
        if UserDefaults.standard.bool(forKey: "pinned") { pin.pinned = true }
        narrowOnce()
        // The size the member left it at (any mode), within the limits.
        if let size = PanelMemory.savedSize(), !pin.pinned {
            placing += 1
            setContentSize(PanelMemory.clampSize(size, to: (screen ?? NSScreen.main)?.visibleFrame, min: minSize))
            placing -= 1
        }
        pin.onTabChange = { tab in PanelMemory.saveTab(tab) }
        pin.onShownChange = { [weak self] in self?.syncChatVisible() }
    }

    #if DEBUG
    /// Dev only (-panelMemoryCheck): as if the member dragged / resized the panel to `f`.
    func debugAsMember(_ f: NSRect) {
        placing += 1
        setFrame(f, display: true)
        placing -= 1
        PanelMemory.saveSize(contentRect(forFrameRect: frame).size)
        if !pin.pinned, let screen { PanelMemory.saveFrame(frame, on: screen) }
    }
    #endif

    /// Above zero while the app itself moves or resizes the panel (opening below the
    /// menu bar icon, growing for the jukebox): only the member's own moves are remembered.
    private var placing = 0

    /// 0.3.13–0.3.18 widened the panel to fit the jukebox, and the pinned frame kept that
    /// width. Once, bring it back to the usual width (drikin 2026-10-19「もうちょっと縦長に」);
    /// a width the member sets afterwards stays.
    private func narrowOnce() {
        let key = "panelNarrowed20261019"
        guard !UserDefaults.standard.bool(forKey: key) else { return }
        UserDefaults.standard.set(true, forKey: key)
        var f = frame
        guard f.width > 400 else { return }
        f.origin.x += (f.width - 380) / 2
        f.size.width = 380
        placing += 1
        setFrame(f, display: false)
        placing -= 1
    }

    override var canBecomeKey: Bool { true }

    /// Taller for the jukebox (the turntable and the shelf), never wider; keeps the top
    /// edge where it is and stays on the screen. Never shrinks what the member set.
    private func grow(toHeight h: CGFloat) {
        guard let screen = screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame
        var f = frame
        let target = min(h, visible.height)
        guard f.height < target else { return }
        let top = f.maxY
        f.size.height = target
        f.origin.y = max(visible.minY, top - target)
        if f.maxY > visible.maxY { f.origin.y = visible.maxY - target }
        placing += 1
        setFrame(f, display: true, animate: false) // an animated resize relaid the whole view every frame
        placing -= 1
    }

    private var swipe = SwipeTracker()

    /// A sideways swipe over something that scrolls sideways (the jukebox's chip rows)
    /// scrolls it, not the tabs.
    private func overSidewaysScroller(_ event: NSEvent) -> Bool {
        guard let content = contentView,
              let hit = content.hitTest(content.convert(event.locationInWindow, from: nil)) else { return false }
        var v: NSView? = hit
        while let view = v {
            if let sv = view as? NSScrollView, let doc = sv.documentView,
               doc.frame.width > sv.contentView.bounds.width + 1 { return true }
            v = view.superview
        }
        return false
    }

    override func sendEvent(_ event: NSEvent) {
        // The cheap tracker first; the view lookup only once a swipe has fired (it ran on
        // every scroll event and made all scrolling heavier — drikin 2026-10-19).
        if event.type == .scrollWheel, let step = swipe.handle(event), !overSidewaysScroller(event), !overWebTimeline(event) {
            // Inside a thread / a DM conversation the swipe is "back" (fingers to the right) and never
            // switches tabs (drikin 2026-11-21「二階層以下にいるときは戻るを優先してタブが切り替わらないように」).
            if let back = swipeBack(event) {
                if step < 0 { back() }
                super.sendEvent(event)
                return
            }
            // 📰 → 💬 → 📻 (the tabs' order), one step per swipe (drikin 2026-10-19: with three
            // tabs the swipe only went between the first two).
            // The tabs in the switch, in its order (those under 「⋯」 are not swiped to).
            let order = TabArrangement.shared.split(PanelTabSwitch.available(store), limit: TabArrangement.macMax).bar
            if let i = order.firstIndex(of: pin.tab) {
                let next = max(0, min(order.count - 1, i + step))
                if next != i { withAnimation(.easeOut(duration: 0.18)) { pin.tab = order[next] } }
            }
        }
        // ⌘V of an image while the timeline's new post is open or its reply field has focus: attach it
        // there (📷 2026-11-13 フィードバック). Before the chat's, which also shows in the split view.
        if event.type == .keyDown, event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
           event.charactersIgnoringModifiers == "v", TimelinePaste.owner != nil, pin.timelineShown,
           !AppSettings.shared.webTimeline, let data = Self.pastedImage() {
            NotificationCenter.default.post(name: .timelinePasteImage, object: data)
            return
        }
        // ⌘V with an image (and no text) on the pasteboard in the chat: attach it — to the open DM /
        // group conversation when one is over the chat (📷 DM の写真), else to the chat's message.
        if event.type == .keyDown, event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
           event.charactersIgnoringModifiers == "v", pin.chatShown || pin.tab == .dm, let data = Self.pastedImage() {
            NotificationCenter.default.post(name: pin.tab == .dm ? .dmPasteImage : .chatPasteImage, object: data)
            return
        }
        // Mouse back button (button 4 = number 3): thread → timeline.
        if event.type == .otherMouseDown, event.buttonNumber == 3, pin.timelineShown {
            if AppSettings.shared.webTimeline { WebTimeline.shared.goBack(); return }
            NotificationCenter.default.post(name: .timelineBack, object: nil)
            return
        }
        // ← in a DM conversation: one step back (→ the list), as in a timeline thread.
        if event.type == .keyDown, event.keyCode == 123, pin.tab == .dm, store.dm.route ?? .list != .list, leftArrowAllowed(event) {
            store.dm.back()
            return
        }
        // Space / ⇧Space / J / K on the timeline (or its open thread) while no text is being typed.
        if event.type == .keyDown, let pages = timelineScrollPages(event), KeyScroll.scroll(pages: pages) {
            return
        }
        if event.type == .keyDown, event.keyCode == 123, leftArrowLeavesThread(event) {
            NotificationCenter.default.post(name: .timelineBack, object: nil)
            // Used up here: passed on, nothing else took it and macOS beeped (drikin 2026-10-24
            // 「←押すとポンと言う音が出る」). On the timeline ← has no other use outside text.
            return
        }
        // Side by side, a click on the timeline (not into a field there) takes the caret out of the
        // chat's message box, so Space / J / K then scroll the timeline.
        if event.type == .leftMouseDown, pin.sideBySide,
           event.locationInWindow.x < frame.width - SplitLayout.chatWidth(frame.width) {
            let before = firstResponder
            super.sendEvent(event)
            if firstResponder === before, Self.isTyping(before) { makeFirstResponder(nil) }
            return
        }
        super.sendEvent(event)
    }

    /// What a sideways swipe does instead of switching tabs: one step back, when the swipe is over
    /// something opened over a list — the timeline's thread (side by side: over the timeline's half)
    /// or a DM conversation / group. nil = on a top level, the swipe switches tabs.
    private func swipeBack(_ event: NSEvent) -> (() -> Void)? {
        if pin.tab == .dm, store.dm.isDeep { return { [store] in store.dm.back() } }
        if pin.timelineShown, timeline.threadShown, !AppSettings.shared.webTimeline,
           !pin.sideBySide || event.locationInWindow.x < frame.width - SplitLayout.chatWidth(frame.width) {
            return { NotificationCenter.default.post(name: .timelineBack, object: nil) }
        }
        return nil
    }

    /// ← (no modifiers) also leaves the thread, like the mouse's back button (drikin 2026-10-24).
    /// Not while there is text being typed (← moves the caret there; an empty field has nothing
    /// to move through, so it leaves) nor with a picture open (← is the previous picture there).
    /// Without a thread open it does nothing.
    func leftArrowLeavesThread(_ event: NSEvent) -> Bool {
        pin.timelineShown && !AppSettings.shared.webTimeline && leftArrowAllowed(event)
    }

    /// How far Space (a page, less a little), ⇧Space (back) and J / K (a third of a page) scroll the
    /// timeline; nil when the key is not for it (another tab alone, text being typed, a picture open,
    /// a sheet in front, other modifiers).
    func timelineScrollPages(_ event: NSEvent) -> CGFloat? {
        guard pin.timelineShown, !AppSettings.shared.webTimeline, store.netaPost == nil, ImageViewerOverlay.open == 0, !Self.isTyping(firstResponder) else { return nil }
        let mods = event.modifierFlags.intersection([.command, .option, .control, .shift])
        switch (event.keyCode, mods) {
        case (49, []): return 0.85
        case (49, [.shift]): return -0.85
        case (38, []): return 1.0 / 3
        case (40, []): return -1.0 / 3
        default: return nil
        }
    }

    /// Text is being typed: an editable field or text view has the keyboard.
    private static func isTyping(_ r: NSResponder?) -> Bool {
        if let tv = r as? NSTextView { return tv.isEditable }
        if let tf = r as? NSTextField { return tf.isEditable }
        return false
    }

    /// ← with no modifiers, no picture open, and no text being typed (← moves the caret there).
    func leftArrowAllowed(_ event: NSEvent) -> Bool {
        guard ImageViewerOverlay.open == 0,
              event.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty else { return false }
        // Selected text of a post or a message (read-only) is not being typed: ← still goes back.
        if let text = firstResponder as? NSText, text.isEditable, !text.string.isEmpty { return false }
        if WebTimeline.shared.owns(firstResponder as? NSView) { return false } // Web の入力欄・画像では Web の ←
        return true
    }

    /// Web 版のタイムラインの上の横スワイプは Web のもの（部活の列・画像の送り）。
    private func overWebTimeline(_ event: NSEvent) -> Bool {
        guard AppSettings.shared.webTimeline, let content = contentView else { return false }
        return WebTimeline.shared.owns(content.hitTest(content.convert(event.locationInWindow, from: nil)))
    }

    /// Image bytes on the general pasteboard when it holds an image and no text
    /// (copying text from a web page also puts an image there sometimes: text wins).
    private static func pastedImage() -> Data? {
        let pb = NSPasteboard.general
        if pb.string(forType: .string) != nil { return nil }
        if let png = pb.data(forType: .png) { return png }
        if let tiff = pb.data(forType: .tiff), let rep = NSBitmapImageRep(data: tiff) { return rep.representation(using: .png, properties: [:]) }
        if let url = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])?.first as? URL,
           let data = try? Data(contentsOf: url), NSImage(data: data) != nil { return data }
        return nil
    }

    func present(below anchor: NSRect, toChat: Bool = false) {
        if toChat { pin.tab = .chat }
        placing += 1
        defer { placing -= 1 }
        let anchorScreen = NSScreen.screens.first { $0.frame.contains(anchor.origin) } ?? NSScreen.main
        if !pin.pinned || !UserDefaults.standard.bool(forKey: "hasPinnedFrame") {
            // Where the member last put it on this display; until they move it, under the icon.
            if let screen = anchorScreen, let placed = PanelMemory.savedFrame(size: frame.size, on: screen, min: minSize) {
                setFrame(placed, display: false)
            } else {
                var origin = NSPoint(x: anchor.midX - frame.width / 2, y: anchor.minY - frame.height - 6)
                if let vis = anchorScreen?.visibleFrame {
                    origin.x = min(max(origin.x, vis.minX + 8), vis.maxX - frame.width - 8)
                }
                setFrameOrigin(origin)
            }
        } else {
            // Pinned (its own saved frame): back on a screen that is still there, within it
            // (a display taken away, a lower resolution).
            let onScreen = NSScreen.screens.first { $0.visibleFrame.intersects(frame) } ?? anchorScreen
            if let vis = onScreen?.visibleFrame {
                let fitted = PanelMemory.fit(frame, in: vis, min: minSize)
                if fitted != frame { setFrame(fitted, display: false) }
            }
        }
        generation += 1
        isDismissing = false
        let fadeIn = !isVisible || alphaValue < 1
        if fadeIn { alphaValue = 0 }
        if pin.pinned, isVisible, !isOnActiveSpace {
            // Pinned on another desktop and called up here (⌃⌥B / menu bar):
            // bring it to this desktop and pin it here from now on.
            collectionBehavior = Self.peekBehavior
            orderFrontRegardless()
            collectionBehavior = Self.pinnedBehavior
        }
        orderFrontRegardless()
        makeKey()
        if fadeIn {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.16
                ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                animator().alphaValue = 1
            }
        }
        isOpen = true
        syncChatVisible()
        if pin.width != frame.width { pin.width = frame.width }
        pin.windowVisible = true
        HangWatch.note("panel open (\(pin.tab), \(pin.pinned ? "pinned" : "peek"), \(Int(frame.width))×\(Int(frame.height)))")
        focusComposer()
    }

    /// Every open puts the caret in the message box so you can type and hit
    /// Enter immediately (drikin 2026-10-15). SwiftUI focus is asked first;
    /// AppKit makes sure on the next runloop turn in case SwiftUI kept a stale
    /// "already focused" state from the previous open.
    private func focusComposer() {
        // Only on the chat: the panel now opens on the tab it was left on, and the tabs stay
        // built, so the hidden chat's message box would take the typing.
        guard pin.chatShown else { return }
        pin.focusRequest += 1
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isKeyWindow else { return }
            if !Self.isEditingText(self.firstResponder), let field = Self.firstEditableText(in: self.contentView) {
                self.makeFirstResponder(field)
            }
            #if DEBUG
            if CommandLine.arguments.contains("-logFocus") {
                NSLog("[focus] key=%d responder=%@ editing=%d", self.isKeyWindow ? 1 : 0,
                      String(describing: type(of: self.firstResponder as Any)), Self.isEditingText(self.firstResponder) ? 1 : 0)
            }
            #endif
        }
    }

    private static func isEditingText(_ r: NSResponder?) -> Bool {
        guard let tv = r as? NSTextView else { return false }
        return tv.isEditable
    }

    private static func firstEditableText(in view: NSView?) -> NSView? {
        guard let view else { return nil }
        if let tf = view as? NSTextField, tf.isEditable { return tf }
        if let tv = view as? NSTextView, tv.isEditable { return tv }
        for sub in view.subviews {
            if let hit = firstEditableText(in: sub) { return hit }
        }
        return nil
    }

    func dismiss() {
        HangWatch.note("panel close")
        stopFollowingPalette()
        if let prev = previousApp {
            previousApp = nil
            prev.activate()
        }
        generation += 1
        isDismissing = true
        let mine = generation
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.12
            animator().alphaValue = 0
        }, completionHandler: { [weak self] in
            Task { @MainActor in
                guard let self, self.generation == mine else { return } // reopened meanwhile
                self.isDismissing = false
                self.orderOut(nil)
                self.alphaValue = 1
                self.isOpen = false
                self.syncChatVisible()
                self.pin.windowVisible = false
            }
        })
    }

    /// Peek (not pinned): drops down on whichever desktop (Space) you are on.
    static let peekBehavior: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    /// Pinned: stays on the desktop where it was pinned (drikin 2026-10-17) —
    /// switching desktops leaves it behind; coming back finds it where it was.
    static let pinnedBehavior: NSWindow.CollectionBehavior = [.fullScreenAuxiliary, .ignoresCycle]

    private func applyPin(_ pinned: Bool) {
        // Dropping canJoinAllSpaces while on screen binds the panel to the current desktop.
        collectionBehavior = pinned ? Self.pinnedBehavior : Self.peekBehavior
        UserDefaults.standard.set(pinned, forKey: "pinned")
        if pinned {
            setFrameAutosaveName("BguruChatPinned")
            UserDefaults.standard.set(true, forKey: "hasPinnedFrame")
        }
    }

    // Esc closes.
    override func cancelOperation(_ sender: Any?) {
        if ImageViewerOverlay.closeIfOpen() { return } // a picture over the panel goes first
        dismiss()
    }

    func windowDidResignKey(_ notification: Notification) {
        lastResignKeyAt = Date()
        // Peek mode: click elsewhere and it gets out of the way — but not when the
        // focus only moved to our own sheet (new post, image viewer, alert) or the
        // photo / file picker it opened. Decide once the new key window is known.
        guard !pin.pinned else { return }
        // The emoji & symbols palette appears a moment after it takes the focus,
        // so look twice before deciding the user clicked elsewhere.
        DispatchQueue.main.async { [weak self] in self?.dismissIfFocusLeft(recheck: true) }
    }

    private func dismissIfFocusLeft(recheck: Bool) {
        guard isVisible, !isDismissing, !pin.pinned, !isKeyWindow, !ownsKeyWindow else { return }
        if Self.systemInputPaletteVisible {
            // Opened with 🌐E / Edit menu of the system: it is bound to the input it
            // was opened from — activating our app now would make it close at once.
            followPalette(activate: false)
            return
        }
        if recheck {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in self?.dismissIfFocusLeft(recheck: false) }
            return
        }
        dismiss()
    }

    // MARK: Emoji & symbols palette (⌃⌘Space / 🌐E)

    /// Processes whose windows are part of typing into us (the emoji & symbols
    /// palette, press-and-hold accents): focus moving there is not "clicked elsewhere".
    private static let inputPaletteBundles: Set<String> = [
        "com.apple.CharacterPaletteIM", "com.apple.PressAndHold", "com.apple.inputmethod.EmojiFunctionRowItem",
    ]

    static var systemInputPaletteVisible: Bool {
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        for w in list {
            // Only a palette you can see (the process keeps helper windows around).
            if let alpha = w[kCGWindowAlpha as String] as? CGFloat, alpha < 0.05 { continue }
            if let b = w[kCGWindowBounds as String] as? [String: CGFloat], (b["Width"] ?? 0) < 60 || (b["Height"] ?? 0) < 60 { continue }
            guard let pid = w[kCGWindowOwnerPID as String] as? pid_t,
                  let id = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier else { continue }
            if inputPaletteBundles.contains(id) { return true }
        }
        return false
    }

    private var paletteWatch: Timer?
    private var outsideClick: Any?
    /// The app that was in front before we activated for the palette (given back on dismiss).
    private var previousApp: NSRunningApplication?

    /// The palette types into the ACTIVE app, and this panel normally never
    /// activates its app — so become active (remembering who was) while it is used.
    private func activateForPalette() {
        if !NSApp.isActive {
            let front = NSWorkspace.shared.frontmostApplication
            if front?.processIdentifier != ProcessInfo.processInfo.processIdentifier { previousApp = front }
            NSApp.activate()
        }
        makeKeyAndOrderFront(nil)
    }

    /// While the palette is open: stay. When it closes, give the caret back to the
    /// message box; a click anywhere else (not on the palette) puts the panel away.
    private func followPalette(activate: Bool) {
        stopFollowingPalette()
        if activate { activateForPalette() }
        paletteWatch = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                if !self.isVisible || self.isKeyWindow { self.stopFollowingPalette(); return }
                if !Self.systemInputPaletteVisible {
                    self.stopFollowingPalette()
                    self.makeKeyAndOrderFront(nil)
                    self.pin.focusRequest += 1
                }
            }
        }
        outsideClick = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .leftMouseUp]) { [weak self] e in
            let type = e.type
            Task { @MainActor in
                guard let self else { return }
                if Self.paletteUnderMouse {
                    // Picked an emoji: it is typed into this panel only once the panel has
                    // the keyboard again (it is not the active app), so take it back.
                    if type == .leftMouseUp {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                            guard let self, self.isVisible, !self.isKeyWindow else { return }
                            self.stopFollowingPalette()
                            self.makeKeyAndOrderFront(nil)
                        }
                    }
                    return
                }
                guard type != .leftMouseUp else { return }
                self.stopFollowingPalette()
                if !self.pin.pinned { self.dismiss() }
            }
        }
    }

    private func stopFollowingPalette() {
        paletteWatch?.invalidate()
        paletteWatch = nil
        if let m = outsideClick { NSEvent.removeMonitor(m) }
        outsideClick = nil
    }

    private static var paletteUnderMouse: Bool {
        let p = NSEvent.mouseLocation
        guard let screenH = NSScreen.screens.first?.frame.height else { return false }
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        for w in list {
            guard let pid = w[kCGWindowOwnerPID as String] as? pid_t,
                  let id = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier,
                  inputPaletteBundles.contains(id),
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat],
                  let x = b["X"], let y = b["Y"], let wd = b["Width"], let ht = b["Height"] else { continue }
            // CG window bounds are top-left based; NSEvent.mouseLocation is bottom-left.
            if NSRect(x: x, y: screenH - y - ht, width: wd, height: ht).contains(p) { return true }
        }
        return false
    }

    /// The 😀 button and ⌃⌘Space.
    func openEmojiPalette() {
        activateForPalette()
        NSApp.orderFrontCharacterPalette(nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in self?.followPalette(activate: false) }
    }

    /// ⌃⌘Space opens the emoji & symbols palette for the message box (an
    /// accessory app has no Edit menu to provide that shortcut).
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.charactersIgnoringModifiers == " ",
           event.modifierFlags.intersection(.deviceIndependentFlagsMask) == [.control, .command] {
            NSApp.orderFrontCharacterPalette(nil)
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    /// The key window belongs to this panel: an attached sheet (and anything it
    /// opened), a child window, or a picker presented for it.
    private var ownsKeyWindow: Bool {
        if attachedSheet != nil { return true }
        guard let key = NSApp.keyWindow else { return false }
        var w: NSWindow? = key
        while let cur = w {
            if cur === self { return true }
            w = cur.sheetParent ?? cur.parent
        }
        return key is NSOpenPanel || key is NSSavePanel
    }

    /// A resize storm here is what a layout loop looks like (see HangWatch).
    func windowDidResize(_ notification: Notification) {
        HangWatch.note("panel size \(Int(frame.width))×\(Int(frame.height))")
        if pin.width != frame.width { pin.width = frame.width }
        if placing == 0, isVisible, NSEvent.pressedMouseButtons != 0 {
            PanelMemory.saveSize(contentRect(forFrameRect: frame).size)
            if !pin.pinned, let screen { PanelMemory.saveFrame(frame, on: screen) }
        }
    }

    /// The member dragged the panel (not the app placing it, not the system pushing it
    /// back onto a display): open it there on this display from now on.
    func windowDidMove(_ notification: Notification) {
        guard placing == 0, isVisible, !pin.pinned, NSEvent.pressedMouseButtons != 0, let screen else { return }
        PanelMemory.saveFrame(frame, on: screen)
    }

    func windowDidChangeOcclusionState(_ notification: Notification) {
        let visible = occlusionState.contains(.visible)
        if pin.windowVisible != visible { pin.windowVisible = visible }
    }

    func windowDidBecomeKey(_ notification: Notification) {
        isOpen = true
        syncChatVisible()
    }

    func windowWillClose(_ notification: Notification) {
        isOpen = false
        syncChatVisible()
        pin.windowVisible = false
    }
}

@MainActor
@Observable
final class PinState {
    var pinned = false {
        didSet { onChange?(pinned); onShownChange?() }
    }
    /// Told whenever what is on the panel may have changed (tab, pin, width): the panel re-reads `chatShown`.
    @ObservationIgnored var onShownChange: (() -> Void)?
    /// Incremented each time the panel opens; the chat view moves the caret
    /// into the message box when it changes.
    var focusRequest = 0
    /// Chat or timeline (the switch at the top, ⌘1 / ⌘2, or a two-finger swipe).
    var tab: MainTab = .chat {
        didSet {
            guard tab != oldValue else { return }
            HangWatch.note("tab \(tab)")
            // Side by side the left keeps what it showed while the chat (or ✉️, 📻, …) is picked; one
            // panel's width forgets a feature left behind (its tab closed it).
            if tab == .timeline || tab.isFeature { leftTab = tab } else if !split, leftTab != .timeline { leftTab = .timeline }
            onTabChange?(tab)
            onShownChange?()
        }
    }
    /// Side by side: what the left shows — the timeline, or a feature's tab (ルーム・☗・🎮・🍻・📺, オーナー
    /// 2026-12-06「タイムラインとか Podcast Player の並びに」). The chat is always the right.
    var leftTab: MainTab = .timeline
    /// Told every tab change (the panel remembers it for the next launch).
    @ObservationIgnored var onTabChange: ((MainTab) -> Void)?
    /// The panel can be seen (open, on this desktop, not covered): animations and
    /// polling run only then.
    var windowVisible = false
    /// Opens the emoji & symbols palette for the message box (set by the panel).
    @ObservationIgnored var openEmoji: (() -> Void)?
    @ObservationIgnored var onChange: ((Bool) -> Void)?
    /// Asks the panel to be at least this tall (set by the panel).
    @ObservationIgnored var wantsHeight: ((CGFloat) -> Void)?
    /// The panel's width (set by the panel as it changes).
    var width: CGFloat = 0 {
        didSet { if (oldValue >= Self.splitWidth) != (width >= Self.splitWidth) { onShownChange?() } }
    }
    /// From this width a pinned panel shows the timeline and the chat side by side (drikin
    /// 2026-10-24「ピン止めしてウインドウサイズ開いたらタイムラインとチャットの 2 画面表示」).
    static let splitWidth: CGFloat = 780
    /// The timeline (left) and the chat (right) side by side; 📻 still takes the whole panel.
    var split: Bool { pinned && width >= Self.splitWidth }
    /// The timeline (or a feature) and the chat side by side now (📻, ✉️, 📝 and 📜 take the whole panel).
    var sideBySide: Bool { split && (tab == .chat || tab == .timeline || tab.isFeature) }
    /// The chat is on the panel (its own tab, or the right side by side).
    var chatShown: Bool { tab == .chat || sideBySide }
    /// What is on the left side by side, or the tab when it is the timeline or a feature (else nil).
    var leftShown: MainTab? {
        if sideBySide { return leftTab }
        return tab == .timeline || tab.isFeature ? tab : nil
    }
    var timelineShown: Bool { leftShown == .timeline }
}

/// Two-finger horizontal swipe on the trackpad → switch chat ⇄ timeline, like
/// paging. Fingers to the left = the page on the right (timeline), fingers to the
/// right = back to chat — whatever the "natural scrolling" setting is.
/// One switch per gesture; vertical scrolling and momentum are left alone.
struct SwipeTracker {
    private var dx: CGFloat = 0
    private var dy: CGFloat = 0
    private var fired = false

    /// Returns +1 (fingers moved left → next page), -1 (fingers moved right → previous) or nil.
    mutating func handle(_ e: NSEvent) -> Int? {
        guard e.hasPreciseScrollingDeltas, e.momentumPhase.isEmpty else { return nil }
        if e.phase.contains(.began) { dx = 0; dy = 0; fired = false }
        // Finger direction: with natural scrolling the deltas already follow the fingers.
        let sign: CGFloat = e.isDirectionInvertedFromDevice ? 1 : -1
        dx += e.scrollingDeltaX * sign
        dy += e.scrollingDeltaY
        if e.phase.contains(.ended) || e.phase.contains(.cancelled) { defer { dx = 0; dy = 0 } ; return nil }
        guard !fired, abs(dx) > 60, abs(dx) > abs(dy) * 2 else { return nil }
        fired = true
        return dx < 0 ? 1 : -1
    }
}

/// The panel's root view. AppKit asks it `acceptsFirstResponder` over and over while
/// scrolling (the window's draggable-area bookkeeping, as the panel moves by its
/// background), and NSHostingView answered by walking SwiftUI's focus tree each time:
/// 20–40 % of the main thread while scrolling the chat or the timeline (measured
/// 2026-10-20). The answer never changes here — the panel always has a message box to type
/// into — so say it at once.
final class PanelHostingView<Content: View>: NSHostingView<Content> {
    override var acceptsFirstResponder: Bool { true }
}


/// What the panel remembers between opens and launches (UserDefaults, this Mac only):
/// - `panelSize` [w, h]: its size (the content), in either mode, kept within 300×320 and the screen.
/// - `panelPlaces` {display: [x, top]}: where the member last dragged it, per display (by the
///   display's UUID), as the distance from that display's left and top edges. Not set until the
///   panel is dragged on that display: until then it opens under the menu bar icon, as before.
///   Brought back inside the display's visible area when opened (a lower resolution, the Dock).
///   A pinned panel keeps its own frame (`NSWindow Frame BguruChatPinned`), also fitted back on screen.
/// - `panelTab` timeline | chat | dm | neta | jukebox | script | room | shogi | game | offkai | watch (`panelChatScreen`
///   was ☗ / 🎮 / 🍻 inside the chat before 2026-12-06: read once, then removed).
/// Clean up: `defaults delete fm.backspace.bguru.chat panelSize` (and panelPlaces, panelTab, panelChatScreen).
@MainActor
enum PanelMemory {
    static let sizeKey = "panelSize"
    static let placesKey = "panelPlaces"
    static let tabKey = "panelTab"
    static let chatScreenKey = "panelChatScreen"

    /// Dev only: the offline demos (`-demoPanel`, `-selftest`) neither read nor write it — they
    /// share this Mac's settings with the real app — unless `-panelMemory` asks for it.
    static let active: Bool = {
        #if DEBUG
        let a = CommandLine.arguments
        if (a.contains("-demoPanel") || a.contains("-selftest")) && !a.contains("-panelMemory") { return false }
        #endif
        return true
    }()
    private static var store: UserDefaults? { active ? UserDefaults.standard : nil }

    static func displayKey(_ screen: NSScreen) -> String {
        if let n = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber,
           let uuid = CGDisplayCreateUUIDFromDisplayID(CGDirectDisplayID(n.uint32Value))?.takeRetainedValue() {
            return CFUUIDCreateString(nil, uuid) as String
        }
        return screen.localizedName
    }

    static func savedSize() -> NSSize? {
        guard let a = store?.array(forKey: sizeKey) as? [Double], a.count == 2 else { return nil }
        return NSSize(width: a[0], height: a[1])
    }

    static func saveSize(_ s: NSSize) {
        store?.set([Double(s.width.rounded()), Double(s.height.rounded())], forKey: sizeKey)
    }

    static func clampSize(_ s: NSSize, to visible: NSRect?, min: NSSize) -> NSSize {
        let maxW = visible.map { $0.width - 16 } ?? 2000, maxH = visible.map { $0.height - 8 } ?? 2000
        return NSSize(width: Swift.min(Swift.max(s.width, min.width), Swift.max(min.width, maxW)),
                      height: Swift.min(Swift.max(s.height, min.height), Swift.max(min.height, maxH)))
    }

    static func saveFrame(_ f: NSRect, on screen: NSScreen) {
        var all = store?.dictionary(forKey: placesKey) as? [String: [Double]] ?? [:]
        let sf = screen.frame
        all[displayKey(screen)] = [Double((f.minX - sf.minX).rounded()), Double((sf.maxY - f.maxY).rounded())]
        store?.set(all, forKey: placesKey)
    }

    /// The remembered place on `screen` for a panel of `size`, fitted inside its visible area.
    static func savedFrame(size: NSSize, on screen: NSScreen, min: NSSize) -> NSRect? {
        guard let all = store?.dictionary(forKey: placesKey) as? [String: [Double]],
              let p = all[displayKey(screen)], p.count == 2 else { return nil }
        let sf = screen.frame
        let f = NSRect(x: sf.minX + p[0], y: sf.maxY - p[1] - size.height, width: size.width, height: size.height)
        return fit(f, in: screen.visibleFrame, min: min)
    }

    /// `f` moved (and, if it must, shrunk) to lie inside `vis`.
    static func fit(_ f: NSRect, in vis: NSRect, min: NSSize) -> NSRect {
        var r = f
        r.size.width = Swift.min(Swift.max(r.width, min.width), vis.width)
        r.size.height = Swift.min(Swift.max(r.height, min.height), vis.height)
        r.origin.x = Swift.min(Swift.max(r.minX, vis.minX), vis.maxX - r.width)
        r.origin.y = Swift.min(Swift.max(r.minY, vis.minY), vis.maxY - r.height)
        return r.integral
    }

    static func savedTab() -> MainTab? {
        let t = store?.string(forKey: tabKey).flatMap(MainTab.init(rawValue:))
        // Before the feature tabs (2026-12-06) ☗ / 🎮 / 🍻 were remembered inside the chat (the tab was 💬 then).
        if t == nil || t == .chat {
            switch store?.string(forKey: chatScreenKey) {
            case "shogi": return .shogi
            case "minigame": return .game
            case "offkai": return .offkai
            default: break
            }
        }
        return t == .clubs ? nil : t
    }

    static func saveTab(_ t: MainTab) {
        store?.set(t == .clubs ? MainTab.chat.rawValue : t.rawValue, forKey: tabKey)
        store?.removeObject(forKey: chatScreenKey)
    }
}
