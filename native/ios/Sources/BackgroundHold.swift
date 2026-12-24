import UIKit

/// 裏に回ってからも、しばらく動かしてもらう（beginBackgroundTask。30 秒ほど）。StreamResume.swift。
@MainActor
final class BackgroundHold {
    private var id = UIBackgroundTaskIdentifier.invalid

    /// ほかの窓がまだ前にいるか（iPad は窓を複数開ける: 1 つが裏に回っても、アプリは前にいる）。
    static var otherWindowInFront: Bool { UIApplication.shared.connectedScenes.contains { $0.activationState == .foregroundActive } }

    /// `onExpire`: iOS が早めに打ち切るとき。すぐ片付けること（戻るとアプリは止まる）。
    func begin(onExpire: @escaping @MainActor () -> Void) {
        end()
        // self を強く持つ: 終わりを伝えないまま消えると、iOS がアプリごと落とす（end() のあと外れる）。
        id = UIApplication.shared.beginBackgroundTask(withName: "live stream") {
            MainActor.assumeIsolated { // 打ち切りの知らせはメインスレッドで来る
                onExpire()
                self.end()
            }
        }
        if id == .invalid { onExpire() } // 延ばしてもらえない: すぐ止められる
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
