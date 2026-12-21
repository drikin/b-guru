import SwiftUI
import UIKit
import GameController
import UniformTypeIdentifiers

/// The chat composer as a real UITextView, so Return on a hardware keyboard can
/// send WITHOUT stealing the Return that confirms a Japanese conversion.
///
/// Why not SwiftUI's TextField + onKeyPress: the input method consumes Return to
/// commit the conversion and only then does the key reach SwiftUI — by which time
/// the marked text is gone, so "is a conversion open?" is already false and the
/// message was sent mid-conversion (takuto 2026-10-16, iPad + external keyboard).
///
/// Here the rule is order-independent: a conversion confirmed with Return inserts
/// no "\n", while a plain Return does. So "\n" arriving from a hardware keyboard
/// (without Shift) = send. The on-screen keyboard's return key keeps inserting a
/// newline, as before. The rule for every platform: docs/composer-keys.md.
///
/// Hardware or on-screen is told by the key itself (2026-10-19): a hardware Return
/// arrives as a key press (pressesBegan) right before its "\n"; the on-screen return
/// key sends no press. (It used to be guessed from GameController and the keyboard's
/// height, which was wrong with a floating keyboard or a keyboard case left attached.)
struct ComposerTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool
    var placeholder: String
    var minLines = 1
    var maxLines = 6
    var onSubmit: () -> Void
    /// ↑ in an empty composer (hardware keyboard). Return true when handled.
    var onUpArrowWhenEmpty: () -> Bool = { false }
    /// Esc (hardware keyboard), not during a conversion. Return true when handled.
    var onEscape: () -> Bool = { false }
    /// 📷 ペースト / ⌘V with an image (and no text) on the pasteboard: the image's bytes (attach it).
    /// nil = text only, as before.
    var onPasteImage: ((Data) -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> ComposerUITextView {
        let tv = ComposerUITextView()
        tv.delegate = context.coordinator
        tv.font = .preferredFont(forTextStyle: .body)
        tv.adjustsFontForContentSizeCategory = true
        tv.backgroundColor = .clear
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.isScrollEnabled = false
        tv.contentInsetAdjustmentBehavior = .never // its scroll origin stays (0, 0): no keyboard / safe-area insets
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.placeholder = placeholder
        tv.text = text
        tv.updatePlaceholder()
        return tv
    }

    func updateUIView(_ tv: ComposerUITextView, context: Context) {
        context.coordinator.parent = self
        tv.onUpArrowWhenEmpty = onUpArrowWhenEmpty
        tv.onEscape = onEscape
        tv.onCommandReturn = onSubmit
        tv.onPasteImage = onPasteImage
        tv.placeholder = placeholder
        if tv.text != text {
            // Never fight an open conversion — except to clear after a send,
            // which must drop leftover marked text (voice input, IME).
            if text.isEmpty || tv.markedTextRange == nil {
                tv.text = text
                tv.selectedRange = NSRange(location: (text as NSString).length, length: 0)
                tv.setNeedsLayout()
            }
        }
        tv.updatePlaceholder()
        if isFocused, !tv.isFirstResponder {
            DispatchQueue.main.async { _ = tv.becomeFirstResponder() }
        } else if !isFocused, tv.isFirstResponder {
            DispatchQueue.main.async { _ = tv.resignFirstResponder() }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView tv: ComposerUITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? 300
        let line = tv.font?.lineHeight ?? 20
        let fitting = tv.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        let maxHeight = line * CGFloat(maxLines)
        // Whether it scrolls is decided in ComposerUITextView.layoutSubviews from its real size:
        // deciding it here followed the last size SwiftUI asked about, which can be a probe
        // (a wider width, so the long text "fitted") — the edit dialog's text then could not
        // scroll (のぶさん 2026-12-22 「編集などの入力欄に収まらないテキストを入力したときスクロールできない」).
        return CGSize(width: width, height: min(max(fitting, line * CGFloat(minLines)), maxHeight))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerTextView
        init(_ parent: ComposerTextView) { self.parent = parent }

        func textViewDidChange(_ tv: UITextView) {
            parent.text = tv.text
            (tv as? ComposerUITextView)?.updatePlaceholder()
            (tv as? ComposerUITextView)?.invalidateMeasure()
            tv.setNeedsLayout() // re-decide scrolling at the full height too (the box no longer grows)
        }

        func textView(_ tv: UITextView, shouldChangeTextIn range: NSRange, replacementText repl: String) -> Bool {
            guard repl == "\n", let ctv = tv as? ComposerUITextView, ctv.hardwareReturn, !ctv.shiftOnReturn else { return true }
            parent.onSubmit()
            return false
        }

        func textViewDidBeginEditing(_ tv: UITextView) { if !parent.isFocused { parent.isFocused = true } }
        func textViewDidEndEditing(_ tv: UITextView) { if parent.isFocused { parent.isFocused = false } }
    }
}

final class ComposerUITextView: UITextView {
    let placeholderLabel = UILabel()
    var onUpArrowWhenEmpty: (() -> Bool)?
    var onEscape: (() -> Bool)?
    /// ⌘Return on a hardware keyboard (sends, like Return).
    var onCommandReturn: (() -> Void)?
    /// 📷 An image pasted (see ComposerTextView.onPasteImage).
    var onPasteImage: ((Data) -> Void)?
    /// The placeholder without the key hint.
    var placeholder = "" { didSet { updatePlaceholder() } }

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        placeholderLabel.textColor = .placeholderText
        placeholderLabel.font = .preferredFont(forTextStyle: .body)
        placeholderLabel.adjustsFontForContentSizeCategory = true
        placeholderLabel.translatesAutoresizingMaskIntoConstraints = false
        addSubview(placeholderLabel)
        NSLayoutConstraint.activate([
            placeholderLabel.leadingAnchor.constraint(equalTo: leadingAnchor),
            placeholderLabel.topAnchor.constraint(equalTo: topAnchor),
            // 欄が狭いとき（🎤 を足した横など）案内文が欄の外にはみ出さないよう、欄の幅で切る。
            placeholderLabel.widthAnchor.constraint(lessThanOrEqualTo: frameLayoutGuide.widthAnchor),
        ])
        placeholderLabel.lineBreakMode = .byTruncatingTail
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Scrolls only when the text is taller than the box it was given (see ComposerTextView.sizeThatFits).
    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        let fitting = fittingHeight()
        let scroll = fitting > bounds.height + 1
        // A text view that did not scroll keeps its content size at its own height, and turning scrolling
        // on does not bring it up to the text: there was then nothing to scroll (seen on the iPad simulator
        // 2026-12-21: content 61 pt, text 594 pt). So the content size follows the text while it scrolls.
        let turnedOn = scroll && !isScrollEnabled
        if isScrollEnabled != scroll { isScrollEnabled = scroll }
        if scroll {
            if abs(contentSize.height - fitting) > 1 { contentSize = CGSize(width: bounds.width, height: fitting) }
            // A pass later: the box may only be growing to its next line (not yet at its full height).
            if turnedOn, isFirstResponder {
                DispatchQueue.main.async { if self.isScrollEnabled { self.scrollRangeToVisible(self.selectedRange) } }
            }
        } else if contentOffset != .zero {
            contentOffset = .zero // fits again (text deleted): nothing left scrolled away
        }
        #if DEBUG
        // For EditFlowUITests (scrolls inside the box): where the text is scrolled to.
        accessibilityIdentifier = contentOffset.y > 1 ? "composer.scrolled" : "composer.top"
        #endif
    }

    /// The text's full height at this width. Layout runs on every frame while scrolling, so the last
    /// measure is reused until the text, the width or the font size (Dynamic Type too) changes (no re-measuring a long post per frame).
    private var measured: (width: CGFloat, length: Int, font: CGFloat, height: CGFloat)?
    func invalidateMeasure() { measured = nil }
    override var text: String! { didSet { measured = nil } }
    override var font: UIFont? { didSet { measured = nil } }

    private func fittingHeight() -> CGFloat {
        let length = (text as NSString?)?.length ?? 0
        let pt = font?.pointSize ?? 0
        if let m = measured, m.width == bounds.width, m.length == length, m.font == pt { return m.height }
        let h = super.sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height
        measured = (bounds.width, length, pt, h)
        return h
    }

    func updatePlaceholder() {
        placeholderLabel.isHidden = !text.isEmpty || markedTextRange != nil
        // The key hint only when Return sends, i.e. with a hardware keyboard.
        let hint = GCKeyboard.coalesced != nil && !placeholder.isEmpty ? "（Enter 送信・⇧Enter 改行）" : ""
        if placeholderLabel.text != placeholder + hint { placeholderLabel.text = placeholder + hint }
    }

    /// The Return being handled came from a hardware key (its press is under way).
    private(set) var hardwareReturn = false
    private var returnShift = false

    /// Shift held with that Return (Shift+Return = newline).
    var shiftOnReturn: Bool { returnShift }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        NotificationCenter.default.removeObserver(self)
        guard window != nil else { return }
        // Keep the key hint in step with a keyboard being attached or removed.
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardsChanged),
                                               name: .GCKeyboardDidConnect, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardsChanged),
                                               name: .GCKeyboardDidDisconnect, object: nil)
        applyHardwareKeyboardMode()
    }

    @objc private func keyboardsChanged() {
        DispatchQueue.main.async {
            self.updatePlaceholder()
            self.applyHardwareKeyboardMode()
        }
    }

    /// iPad with an external keyboard (drikin 2026-11-25「入力位置がちょっとだけ動いたりして見づらい」):
    /// the predictive words in the bar iPadOS floats at the bottom came and went and changed its height
    /// while typing, so with a keyboard attached there is no autocorrection / predictive words.
    /// The shortcut group (undo / redo / paste) stays (drikin 2026-11-27「外付けキーボード接続時に
    /// 折りたたんだキーボードコントロールが出るように」): without it iPadOS shows no bar at all, not even
    /// the collapsed control. The bar does not lift the composer (MainView's KeyboardOverlapReader only
    /// counts a keyboard across the whole bottom edge). Japanese conversion is the input method's own
    /// and is not affected. Back as before when the keyboard is taken away.
    private var hardwareMode = false

    private func applyHardwareKeyboardMode() {
        let hardware = traitCollection.userInterfaceIdiom == .pad && GCKeyboard.coalesced != nil
        guard hardware != hardwareMode else { return }
        hardwareMode = hardware
        autocorrectionType = hardware ? .no : .default
        spellCheckingType = hardware ? .no : .default
        if isFirstResponder { reloadInputViews() }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if let key = presses.first?.key, key.keyCode == .keyboardReturnOrEnter || key.keyCode == .keypadEnter {
            // ⌘Return sends (no "\n" is inserted for it); never during a conversion.
            if key.modifierFlags.contains(.command) {
                if markedTextRange == nil { onCommandReturn?() }
                return
            }
            hardwareReturn = true
            returnShift = key.modifierFlags.contains(.shift)
        }
        // ↑ / Esc belong to the input method while a conversion is open.
        if markedTextRange == nil, let key = presses.first?.key, key.modifierFlags.isDisjoint(with: [.shift, .command, .alternate, .control]) {
            switch key.keyCode {
            case .keyboardUpArrow where text.isEmpty:
                if onUpArrowWhenEmpty?() == true { return }
            case .keyboardEscape:
                if onEscape?() == true { return }
            default:
                break
            }
        }
        super.pressesBegan(presses, with: event)
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        super.pressesCancelled(presses, with: event)
        hardwareReturn = false
        returnShift = false
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        super.pressesEnded(presses, with: event)
        if presses.contains(where: { $0.key?.keyCode == .keyboardReturnOrEnter || $0.key?.keyCode == .keypadEnter }) {
            DispatchQueue.main.async { self.returnShift = false; self.hardwareReturn = false }
        }
    }

    // MARK: 📷 Pasting an image (drikin 2026-11-08「クリップボードの画像を貼れるようにして欲しい」)

    /// The pasteboard holds an image and no text: text wins (copying from a web page can bring both),
    /// as on the Mac (ChatPanel.pastedImage). Asking `has…` does not show the paste prompt.
    private var pasteIsImage: Bool {
        let pb = UIPasteboard.general
        return onPasteImage != nil && pb.hasImages && !pb.hasStrings
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        // The plain text view greys out ペースト for an image; offer it when it can be attached.
        if action == #selector(paste(_:)), pasteIsImage { return true }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        guard pasteIsImage, let onPasteImage, let data = Self.pastedImageData() else {
            super.paste(sender)
            return
        }
        onPasteImage(data)
    }

    /// The first image on the pasteboard as its own bytes (JPEG / PNG / HEIC / GIF as copied), else re-encoded.
    static func pastedImageData() -> Data? {
        let pb = UIPasteboard.general
        for type in [UTType.jpeg, .png, .heic, .gif, .webP, .tiff] {
            if let d = pb.data(forPasteboardType: type.identifier), !d.isEmpty { return d }
        }
        return pb.image?.jpegData(compressionQuality: 0.92)
    }

    override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        super.setMarkedText(markedText, selectedRange: selectedRange)
        updatePlaceholder()
    }

    override func unmarkText() {
        super.unmarkText()
        updatePlaceholder()
    }
}
