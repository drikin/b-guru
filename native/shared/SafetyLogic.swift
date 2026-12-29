import Foundation

// ⚑ 通報と ⃠ ブロック（オーナー 2026-12-28「案どおり作って」）— 画面を使わない部分。Foundation だけなので Mac の単体テストで
// そのまま確かめる（mac/Tests/SafetyLogicTests.swift）。画面と状態は Safety.swift、サーバは src/lib/reports.ts・blocks.ts。

/// capabilities の `posts.report_reasons` の 1 つ。
struct ReportReason: Decodable, Equatable, Hashable, Sendable, Identifiable {
    var key: String
    var label: String
    var id: String { key }
}

/// 発言の一覧から、ブロックした人の分を外すのに要るもの（ChatRow）。
protocol AuthoredRow {
    var rowId: Int { get }
    var rowAuthorId: String? { get }
    /// ↩️ 返信先の発言。
    var quotedId: Int? { get }
    /// 引用の名前と冒頭を消す（消えた発言と同じ見せ方になる）。
    mutating func dropQuote()
}

enum SafetyLogic {
    static let beagleName = "ビーグル"
    /// 「くわしく」の上限（サーバの REPORT_DETAIL_MAX、JavaScript の長さ＝UTF-16 で数える）。
    static let maxDetail = 500

    /// 通報を出してよい発言か: ほかの会員が書いて、サーバに保存されたもの。知らせ・☗ のカード・🐶 の答えは出さない。
    static func canReport(id: Int, mine: Bool, sent: Bool = true, kind: String? = nil, beagle: Bool = false, authorId: String?) -> Bool {
        id > 0 && !mine && sent && !beagle && ["", "text"].contains(kind ?? "") && !(authorId ?? "").isEmpty
    }

    /// ブロックした人の発言を外し、その発言を引用した返信からは名前と冒頭を消す。
    static func removing<R: AuthoredRow>(_ rows: [R], author: String) -> [R] {
        let gone = Set(rows.filter { $0.rowAuthorId == author }.map(\.rowId))
        guard !gone.isEmpty else { return rows }
        return rows.filter { $0.rowAuthorId != author }.map { r in
            guard let q = r.quotedId, gone.contains(q) else { return r }
            var next = r
            next.dropQuote()
            return next
        }
    }

    /// capabilities の "/api/agent/users/:id/block" → その人の窓口（自分のサーバのパスだけ）。
    static func blockPath(_ template: String?, userId: String) -> String? {
        guard let template, template.hasPrefix("/api/"), template.contains(":id"), !userId.isEmpty, !userId.contains("/") else { return nil }
        return template.replacingOccurrences(of: ":id", with: userId) // URL への変換は APIClient.request
    }

    /// 「くわしく」を上限まで（絵文字の途中では切らない）。
    static func clampedDetail(_ text: String) -> String {
        var t = text
        while t.utf16.count > maxDetail { t.removeLast() }
        return t
    }

    /// 通報のシートの灰色の箱に出す中身（文が無ければ写真など）。
    static func excerpt(_ text: String, images: Int = 0, video: Bool = false, audio: Bool = false) -> String {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { return t }
        return images > 0 ? "📷 写真" : video ? "🎬 動画" : audio ? "🎵 音声" : ""
    }

    /// ボタンに入れる名前（長い名前でボタンがはみ出さないように）。
    static func shortName(_ name: String, max: Int = 12) -> String {
        name.count > max ? String(name.prefix(max)) + "…" : name
    }
}
