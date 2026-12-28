import SwiftUI

/// The card under the 「ここから未読」 line.
struct CatchupCard: View {
    let store: ChatStore
    let markerId: Int

    var body: some View {
        if let c = store.catchup, c.markerId == markerId, store.capabilities?.catchupPath != nil {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    if case .done = c.state {
                        Text("🐶 読んでいない間のまとめ").font(.app(.subheadline, weight: .semibold))
                    } else {
                        Button { store.loadCatchup() } label: {
                            HStack(spacing: 6) {
                                if c.state == .loading { ProgressView().controlSize(.small) }
                                Text(c.state == .loading ? "🐶 まとめています…" : "🐶 読んでいない間のまとめを見る")
                                    .font(.app(.subheadline, weight: .semibold))
                                    .foregroundStyle(Color.accentGreen)
                            }
                            .frame(minHeight: 28)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(c.state == .loading)
                        .accessibilityIdentifier("catchup-open")
                    }
                    Spacer(minLength: 0)
                    Button { store.closeCatchup() } label: {
                        Image(systemName: "xmark").font(.app(.caption, weight: .semibold)).foregroundStyle(.secondary)
                            .frame(width: 28, height: 28).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("まとめを閉じる")
                }
                switch c.state {
                case let .done(text):
                    Text(text).font(.app(.callout)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    Text("AI のまとめです。あなたにだけ見えています。").font(.app(.caption2)).foregroundStyle(.secondary)
                case let .failed(message):
                    Text(message).font(.app(.caption)).foregroundStyle(.red)
                default:
                    EmptyView()
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color.accentGreen.opacity(0.10)))
            .padding(.bottom, 4)
        }
    }
}
