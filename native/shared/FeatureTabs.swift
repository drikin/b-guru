import SwiftUI

extension EnvironmentValues {
    /// The feature (☗ / 🎮 / 🍻 / 📺 / the club room) is a tab of its own, not a strip above the chat: it may
    /// use the whole height it is given (`setAreaHeight` then gets the page's height) — オーナー 2026-12-06
    /// 「タイムラインとか Podcast Player の並びにこれらの機能を全部」.
    @Entry var featureFillsPage = false
}
