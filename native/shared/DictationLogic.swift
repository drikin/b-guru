import Foundation

/// 🎤 音声入力の見直しと学習の、画面にも OS にもよらない部分（単体テストあり）。
/// オーナー 2026-11-29「変換した文章をレビューして明らかに日本語としておかしいものや間違いは修正」
/// 「音声入力の直後（3 秒以内とか）に手動で修正が入ったら、その差分も学習して次回以降にフィードバック」。
struct DictationCorrection: Codable, Equatable, Sendable {
    /// 認識が書いたもの。
    var wrong: String
    /// 本人が直したもの。
    var right: String
    var count: Int
    var last: Date
}

enum DictationLogic {
    /// 覚えておく直しの数（古いものから忘れる）。
    static let maxCorrections = 200
    /// 1 つの直しとして覚える長さの上限（長い書き換えは「直し」ではなく書き直し）。
    static let maxPiece = 20
    /// 何回同じ直しをしたら、AI を待たずに自動で置き換えるか。
    static let autoReplaceAfter = 2

    /// 2 つの文の違うところ（元の文での位置つき）。変わっていない文字の並びで合わせる。
    static func hunks(from before: String, to after: String) -> [(old: String, new: String, start: Int)] {
        let a = Array(before), b = Array(after)
        let diff = b.difference(from: a)
        var removed = Set<Int>(), inserted = Set<Int>()
        for c in diff {
            switch c {
            case let .remove(offset, _, _): removed.insert(offset)
            case let .insert(offset, _, _): inserted.insert(offset)
            }
        }
        var out: [(String, String, Int)] = []
        var i = 0, j = 0
        while i < a.count || j < b.count {
            let r = i < a.count && removed.contains(i)
            let n = j < b.count && inserted.contains(j)
            if r || n {
                let si = i, sj = j
                while (i < a.count && removed.contains(i)) || (j < b.count && inserted.contains(j)) {
                    while i < a.count && removed.contains(i) { i += 1 }
                    while j < b.count && inserted.contains(j) { j += 1 }
                }
                out.append((String(a[si..<i]), String(b[sj..<j]), si))
            } else {
                i += 1
                j += 1
            }
        }
        return out
    }

    /// 聞き取った部分（before の segment）の中での手直しを、覚える形（両方 2 文字以上）にする。
    /// 足しただけ・消しただけ・長すぎる書き換えは覚えない。
    static func corrections(final before: String, edited after: String, segment: Range<Int>) -> [(wrong: String, right: String)] {
        let a = Array(before), b = Array(after)
        var out: [(String, String)] = []
        // 位置の合わせ方: hunks の start は a での位置。b での位置は、前の hunk までの長さの差でずらす。
        var shift = 0
        for h in hunks(from: before, to: after) {
            defer { shift += h.new.count - h.old.count }
            let oldEnd = h.start + h.old.count
            guard !h.old.isEmpty, !h.new.isEmpty else { continue }
            guard h.start >= segment.lowerBound, oldEnd <= segment.upperBound else { continue }
            var s = h.start, e = oldEnd
            var bs = h.start + shift, be = bs + h.new.count
            // 1 文字だけの直しは前後の文字を足して覚える（「回→会」より「回議→会議」の形で）。
            // 助詞などのひらがなより、漢字・カタカナ・英数字の側を先に足す。
            func isKana(_ c: Character) -> Bool { c.unicodeScalars.allSatisfy { (0x3040...0x309F).contains($0.value) } }
            while e - s < 2 || be - bs < 2 {
                let canRight = e < a.count && be < b.count && a[e] == b[be]
                let canLeft = s > 0 && bs > 0 && a[s - 1] == b[bs - 1]
                if canRight, !isKana(a[e]) || !canLeft || isKana(a[s - 1]) { e += 1; be += 1 }
                else if canLeft { s -= 1; bs -= 1 }
                else { break }
            }
            let w = String(a[s..<e]), r = String(b[bs..<be])
            guard w != r, w.count <= maxPiece, r.count <= maxPiece,
                  !w.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            out.append((w, r))
        }
        return out
    }

    /// 直しを覚える（同じ直しは回数を足す）。新しい順に maxCorrections まで。
    static func remember(_ wrong: String, _ right: String, into list: [DictationCorrection], now: Date = Date()) -> [DictationCorrection] {
        var l = list
        if let i = l.firstIndex(where: { $0.wrong == wrong && $0.right == right }) {
            l[i].count += 1
            l[i].last = now
        } else {
            l.append(DictationCorrection(wrong: wrong, right: right, count: 1, last: now))
        }
        // 逆向きの直し（直したのをまた戻した）は忘れる。
        l.removeAll { $0.wrong == right && $0.right == wrong }
        l.sort { $0.last > $1.last }
        return Array(l.prefix(maxCorrections))
    }

    /// 何度も同じ直しをしたものを、そのまま置き換える（句読点だけの直しは置き換えない）。
    static func applyKnown(_ text: String, list: [DictationCorrection]) -> String {
        var t = text
        for c in list.sorted(by: { $0.wrong.count > $1.wrong.count })
        where c.count >= autoReplaceAfter && c.wrong.count >= 2 && c.wrong.rangeOfCharacter(from: punctuation) == nil {
            t = t.replacingOccurrences(of: c.wrong, with: c.right)
        }
        return t
    }

    /// 認識に「聞き取りやすく」と渡す言葉（直した後の書き方、よく直したもの・新しいもの順）。
    static func hints(_ list: [DictationCorrection], limit: Int = 100) -> [String] {
        var seen = Set<String>()
        return list.sorted { ($0.count, $0.last) > ($1.count, $1.last) }
            .map(\.right)
            .filter { $0.rangeOfCharacter(from: punctuation) == nil && seen.insert($0).inserted }
            .prefix(limit).map { $0 }
    }

    /// AI に渡す「この人の直しの例」。
    static func examples(_ list: [DictationCorrection], limit: Int = 30) -> String {
        list.sorted { ($0.count, $0.last) > ($1.count, $1.last) }.prefix(limit)
            .map { "「\($0.wrong)」→「\($0.right)」" }.joined(separator: "\n")
    }

    /// AI の答えを使ってよいか: 前置きやかっこを外し、長さと書き換えの量が「直し」の範囲のときだけ。
    /// 使えなければ nil（元の文のまま）。
    static func acceptReview(original: String, reviewed raw: String) -> String? {
        var r = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        for p in ["修正後：", "修正後:", "直した文：", "直した文:", "文：", "文:"] where r.hasPrefix(p) {
            r = String(r.dropFirst(p.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if r.hasPrefix("「"), r.hasSuffix("」"), !original.hasPrefix("「") { r = String(r.dropFirst().dropLast()) }
        guard !r.isEmpty, r != original else { return nil }
        let o = original.count, n = r.count
        guard Double(n) >= Double(o) * 0.7, Double(n) <= Double(o) * 1.4 + 2 else { return nil }
        guard !r.contains("\n") || original.contains("\n") else { return nil }
        // 文字の違いが小さいか、読みがほぼ同じ（同音の誤変換・かなを漢字に直した など）なら直し。
        let limit = max(4, Int(Double(o) * 0.5))
        if distance(Array(original), Array(r), limit: limit) <= limit { return r }
        let ro = reading(original), rr = reading(r)
        let readLimit = max(3, Int(Double(ro.count) * 0.25))
        guard !ro.isEmpty, distance(Array(ro), Array(rr), limit: readLimit) <= readLimit else { return nil }
        return r
    }

    /// 文の読み（ローマ字・小文字・記号なし）。漢字は日本語の読みで。
    static func reading(_ text: String) -> String {
        let cf = text as CFString
        let range = CFRange(location: 0, length: CFStringGetLength(cf))
        guard let tok = CFStringTokenizerCreate(nil, cf, range, kCFStringTokenizerUnitWordBoundary, Locale(identifier: "ja_JP") as CFLocale) else { return "" }
        var out = ""
        while CFStringTokenizerAdvanceToNextToken(tok) != [] {
            if let latin = CFStringTokenizerCopyCurrentTokenAttribute(tok, kCFStringTokenizerAttributeLatinTranscription) as? String {
                out += latin
            } else {
                let r = CFStringTokenizerGetCurrentTokenRange(tok)
                out += (text as NSString).substring(with: NSRange(location: r.location, length: r.length))
            }
        }
        // ASCII の英数字だけ残す（ローマ字に揃える）。
        return String(out.lowercased().unicodeScalars.filter { ("a"..."z").contains($0) || ("0"..."9").contains($0) }.map(Character.init))
    }

    /// 編集距離（limit を超えたら limit + 1 で打ち切る）。
    static func distance(_ a: [Character], _ b: [Character], limit: Int) -> Int {
        if abs(a.count - b.count) > limit { return limit + 1 }
        if a.isEmpty { return b.count }
        if b.isEmpty { return a.count }
        var prev = Array(0...b.count)
        var cur = [Int](repeating: 0, count: b.count + 1)
        for i in 1...a.count {
            cur[0] = i
            var rowMin = cur[0]
            for j in 1...b.count {
                cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1))
                rowMin = min(rowMin, cur[j])
            }
            if rowMin > limit { return limit + 1 }
            swap(&prev, &cur)
        }
        return prev[b.count]
    }

    static let punctuation = CharacterSet(charactersIn: "、。，．,.！？!?・「」『』（）()…")
}
