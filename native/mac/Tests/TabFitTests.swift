import XCTest

/// The switch fits between the title bar's own buttons at every width (オーナー 2026-12-26「タブがあふれて操作できない」).
final class TabFitTests: XCTestCase {
    private let all: [MainTab] = [.timeline, .chat, .dm, .room, .shogi, .game, .offkai, .watch, .beagle, .neta, .jukebox, .script]

    private func used(_ f: (bar: [MainTab], more: [MainTab], segment: CGFloat)) -> CGFloat {
        let n = CGFloat(f.bar.count + (f.more.isEmpty ? 0 : 1))
        return n * f.segment + (n - 1) * TabFit.gap + 2 * TabFit.gap
    }

    func testFitsAtEveryWidthAndLosesNothing() {
        for pad in [false, true] {
            let have = pad ? all.filter { $0 != .chat } : all
            for w in stride(from: CGFloat(pad ? 300 : 320), through: 1000, by: 1) {
                for bar in [TabFit.defaultBar, [.timeline, .chat, .beagle, .shogi, .room, .game], []] {
                    let f = TabFit.fit(bar, have, width: w, pad: pad)
                    XCTAssertLessThanOrEqual(used(f), w - (pad ? TabFit.padSides : TabFit.phoneSides), "\(w)")
                    XCTAssertGreaterThanOrEqual(f.segment, TabFit.segmentMin)
                    XCTAssertEqual(Set(f.bar + f.more), Set(have), "a tab is gone at \(w)")
                    XCTAssertEqual(f.bar.count + f.more.count, have.count)
                    XCTAssertTrue(f.bar.contains(.timeline))
                    if !pad { XCTAssertTrue(f.bar.contains(.chat)) }
                    XCTAssertLessThanOrEqual(f.bar.count, pad ? TabFit.padMax : TabFit.phoneMax)
                }
            }
        }
    }

    func testTheUsualIPhones() {
        func count(_ w: CGFloat) -> Int { TabFit.fit(TabFit.defaultBar, all, width: w, pad: false).bar.count }
        XCTAssertEqual([375, 390, 402, 440].map(count), [4, 5, 5, 6])
        XCTAssertEqual(TabFit.fit(TabFit.defaultBar, all, width: 402, pad: false).bar, [.timeline, .chat, .dm, .neta, .jukebox])
        XCTAssertEqual([375, 390, 402, 440].map { TabFit.seats(width: $0, pad: false) }, [4, 5, 5, 6])
    }

    /// 「タブを並べ替え」 → 「完了」 on a narrow screen: the tabs with no room here are not dropped from the order.
    func testArrangingOnANarrowScreenKeepsTheRest() {
        let saved = TabFit.defaultBar
        let shown = TabFit.split(saved, all, limit: TabFit.seats(width: 402, pad: false)).bar
        XCTAssertFalse(shown.contains(.script))
        XCTAssertEqual(TabFit.keep(shown, saved: saved, shown: shown), saved)
        // 📝 taken out, ☗ put in: 📝 is gone, 📜 waits after them.
        let changed: [MainTab] = [.timeline, .chat, .dm, .jukebox, .shogi]
        XCTAssertEqual(TabFit.keep(changed, saved: saved, shown: shown), changed + [.script])
        // iPad at its narrowest (no 💬 there): it and the rest stay for a wider column.
        let pad = all.filter { $0 != .chat }
        let left = TabFit.split(saved, pad, limit: TabFit.seats(width: 300, pad: true)).bar
        XCTAssertEqual(TabFit.keep(left, saved: saved, shown: left), saved)
        XCTAssertEqual(TabFit.keep([.timeline, .room], saved: saved, shown: left), [.timeline, .room, .chat, .jukebox, .script])
    }

    /// The iPad's usual column keeps its five; few tabs keep the usual width.
    func testRoomyBarsAreAsBefore() {
        XCTAssertEqual(TabFit.fit(TabFit.defaultBar, all.filter { $0 != .chat }, width: 420, pad: true).bar.count, 5)
        let few = TabFit.fit(TabFit.defaultBar, [.timeline, .chat, .dm], width: 402, pad: false)
        XCTAssertEqual(few.bar, [.timeline, .chat, .dm]); XCTAssertTrue(few.more.isEmpty)
        XCTAssertEqual(few.segment, TabFit.segment)
    }
}
