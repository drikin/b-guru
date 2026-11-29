import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// 🎤 音声入力の見直し（端末の中の AI）と、本人の手直しの記憶。どちらも端末の外に出ない。
///  - 見直し: Apple Intelligence の言語モデル（iOS/macOS 26 以降、使える端末だけ）で、聞き取った部分の明らかな誤り
///    （同音異義語の取り違え・誤変換・日本語としておかしい所）と句読点だけを直す。答えは DictationLogic.acceptReview
///    で確かめ、言い回しや意味まで変えた答えは使わない。使えない端末・失敗・時間切れは元の文のまま。
///  - 記憶: 入れた直後の手直しを UserDefaults に（この端末だけ）。次の認識の手がかり・自動の置き換え・AI の例に使う。
@MainActor
enum DictationReview {
    private static let key = "dictationCorrections"

    static var corrections: [DictationCorrection] {
        get {
            guard let d = UserDefaults.standard.data(forKey: key),
                  let l = try? JSONDecoder().decode([DictationCorrection].self, from: d) else { return [] }
            return l
        }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: key) }
    }

    static func remember(_ pairs: [(wrong: String, right: String)]) {
        guard !pairs.isEmpty else { return }
        var l = corrections
        for p in pairs { l = DictationLogic.remember(p.wrong, p.right, into: l) }
        corrections = l
        NSLog("[dictation] learned %d correction(s), %d kept", pairs.count, l.count)
    }

    /// 覚えた直しを全部忘れる。
    static func forget() { UserDefaults.standard.removeObject(forKey: key) }

    static var hints: [String] { DictationLogic.hints(corrections) }

    static var canReview: Bool { BeagleOnDevice.isAvailable }

    /// 聞き取った文を整える: 覚えた置き換え → AI の見直し（使えれば）。
    static func polish(_ heard: String) async -> String {
        let list = corrections
        let known = DictationLogic.applyKnown(heard, list: list)
        #if DEBUG
        if let fake = ProcessInfo.processInfo.environment["BGURU_DEMO_POLISH"] {
            return DictationLogic.acceptReview(original: known, reviewed: fake) ?? known
        }
        #endif
        guard known.count >= 4, known.count <= 400, let reviewed = await review(known, examples: DictationLogic.examples(list)) else { return known }
        return DictationLogic.acceptReview(original: known, reviewed: reviewed) ?? known
    }

    nonisolated private static func review(_ text: String, examples: String) async -> String? {
        #if canImport(FoundationModels)
        guard #available(iOS 26, macOS 26, *), BeagleOnDevice.isAvailable else { return nil }
        var instructions = """
        音声入力で文字にした日本語の文を見直す。音声認識の明らかな誤り（同音異義語の取り違え・誤変換・文字の抜けや重なり・\
        日本語としておかしい所）と、句読点だけを直す。
        - 言い回し・語尾・口調・意味は変えない。言葉を足さない・削らない・要約しない・敬語にしない。
        - 固有名詞やカタカナ語は、明らかな誤りでなければそのまま。
        - 直す所がなければ、受け取った文をそのまま書く。
        - 直した文だけを書く。説明・かっこ・前置きは書かない。
        """
        if !examples.isEmpty {
            instructions += "\nこの人がこれまでに直した例（認識の誤り → 正しい書き方）。同じ誤りがあれば同じように直す:\n" + examples
        }
        let limit = text.count * 2 + 40
        let fixedInstructions = instructions
        return await withTaskGroup(of: String?.self) { g in
            g.addTask {
                do {
                    let session = LanguageModelSession(instructions: fixedInstructions)
                    let r = try await session.respond(to: "文: \(text)", options: GenerationOptions(temperature: 0, maximumResponseTokens: limit))
                    return r.content
                } catch {
                    NSLog("[dictation] review failed: %@", String(describing: error))
                    return nil
                }
            }
            g.addTask {
                try? await Task.sleep(for: .seconds(6)) // 待たせすぎない（時間切れは元の文のまま）
                return nil
            }
            let first = await g.next() ?? nil
            g.cancelAll()
            return first
        }
        #else
        return nil
        #endif
    }
}
