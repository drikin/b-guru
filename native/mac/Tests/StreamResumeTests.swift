import XCTest

/// 裏から戻ったときに接続を使い続けるか、つなぎ直すか（オーナー 2026-12-24）。
final class StreamResumeTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func ago(_ s: Double) -> StreamResume.OnReturn { StreamResume.onReturn(lastHeard: now.addingTimeInterval(-s), now: now) }

    func testAliveIsKept() {
        XCTAssertEqual(ago(0), .keep)
        XCTAssertEqual(ago(26), .keep) // サーバの合図は 25 秒ごと: 1 回分は待つ
    }
    func testSilentOrClosedReconnects() {
        XCTAssertEqual(ago(36), .reconnect)
        XCTAssertEqual(ago(3600), .reconnect)
        XCTAssertEqual(StreamResume.onReturn(lastHeard: nil, now: now), .reconnect)
        XCTAssertEqual(ago(-60), .reconnect) // 時計が戻された
    }
    func testClosesBeforeIOSStopsTheApp() {
        XCTAssertLessThan(StreamResume.holdSeconds, 30)
        XCTAssertGreaterThan(StreamResume.silentSeconds, 25)
    }
}
