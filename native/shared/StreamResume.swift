import Foundation

/// 裏に回ったときと戻ったときの、ライブ接続の扱い（iPhone / iPad、オーナー 2026-12-24「裏になってもある程度
/// コネクションをキープして、すぐにリカバリーできるように」）。決まりだけをここに（テスト: StreamResumeTests）。
///
/// iOS は裏に回ったアプリを数秒で止め、つないだままの接続は死ぬ。戻ったアプリはそれに気づけず、読み取りの
/// 時間切れ（70 秒）か再接続の待ちまで「接続中…」だった。いまは
///  1. 裏に回ったら実行の延長を頼み（ios/Sources/BackgroundHold.swift）、`holdSeconds` のあいだ本当につないでおく
///  2. 止められる前に自分で閉じる
///  3. 戻ったら、生きている接続はそのまま使い、そうでなければ待たずにつなぎ直す
enum StreamResume {
    /// 裏でつないでおく時間。iOS がくれるのは 30 秒ほどなので、その手前で閉じる。
    static let holdSeconds: Double = 25
    /// サーバは 25 秒ごとに合図を送る。これより長く何も届いていなければ、死んだ接続とみなす。
    static let silentSeconds: Double = 35

    enum OnReturn: Equatable { case keep, reconnect }

    /// 前面に戻ったとき。`lastHeard`: その接続で最後に何かが届いた（つなぎ始めた）とき。接続が無ければ nil。
    static func onReturn(lastHeard: Date?, now: Date = Date()) -> OnReturn {
        guard let lastHeard else { return .reconnect }
        let quiet = now.timeIntervalSince(lastHeard)
        return quiet >= 0 && quiet < silentSeconds ? .keep : .reconnect // 時計が戻っていたら信用しない
    }
}
