import SwiftUI
import Observation

// ⚑ 通報と ⃠ ブロック（オーナー 2026-12-28「案どおり作って」）— 状態・通報のシート・ブロックの確認。
// 出すのはサーバが capabilities で言うときだけ（posts.reports / posts.blocks）。判断は SafetyLogic.swift。

extension APIClient {
    func sendReport(path: String, _ body: [String: Any]) async throws {
        struct R: Decodable { var ok: Bool? }
        _ = try await perform(request("POST", path, json: body), as: R.self)
    }

    func setUserBlocked(path: String, blocked: Bool) async throws -> Bool {
        struct R: Decodable { var blocked: Bool }
        return try await perform(request(blocked ? "POST" : "DELETE", path), as: R.self).blocked
    }
}

/// 何を通報するか。中身はサーバが番号から引く（ここの文は画面に見せるだけ）。
struct ReportTarget: Equatable {
    enum Kind: String { case post, chat, dm, gdm, user }
    let kind: Kind
    var id = 0
    let userId: String
    let name: String
    let excerpt: String
    /// もうブロックしている（送ったあとに「ブロック…」を出さない）。
    var blocked = false

    var isDM: Bool { kind == .dm || kind == .gdm }

    func body(reason: String, detail: String) -> [String: Any] {
        var j: [String: Any] = ["kind": kind.rawValue, "reason": reason]
        if kind == .user { j["user_id"] = userId } else { j["id"] = id }
        let d = detail.trimmingCharacters(in: .whitespacesAndNewlines)
        if !d.isEmpty { j["detail"] = d }
        return j
    }
}

/// 通報できないもの（自分の・ビーグルの・知らせ・送信中）は nil。
extension ReportTarget {
    init?(_ p: Post) {
        guard SafetyLogic.canReport(id: p.id, mine: p.mine, beagle: p.authorName == SafetyLogic.beagleName, authorId: p.authorId) else { return nil }
        self.init(kind: .post, id: p.id, userId: p.authorId ?? "", name: p.authorName ?? "会員",
                  excerpt: SafetyLogic.excerpt(p.text, images: p.images?.count ?? 0, video: p.videoUrl != nil, audio: p.audioUrl != nil))
    }

    init?(_ row: ChatRow) {
        let m = row.message
        guard SafetyLogic.canReport(id: m.id, mine: m.isAuthor, sent: row.state == .sent, kind: m.kind, authorId: m.authorId) else { return nil }
        self.init(kind: .chat, id: m.id, userId: m.authorId ?? "", name: m.authorName ?? "会員",
                  excerpt: SafetyLogic.excerpt(m.displayBody, images: m.images?.count ?? 0, video: m.videoUrl != nil))
    }

    init?(_ m: DMMessage, name: String) {
        guard SafetyLogic.canReport(id: m.id, mine: m.isAuthor, sent: m.isStored, authorId: m.peerId) else { return nil }
        self.init(kind: .dm, id: m.id, userId: m.peerId, name: name, excerpt: m.shownBody)
    }

    init?(_ m: GDMMessage) {
        guard SafetyLogic.canReport(id: m.id, mine: m.isAuthor, sent: m.isStored, kind: m.kind, beagle: m.isBeagle == true, authorId: m.fromId) else { return nil }
        self.init(kind: .gdm, id: m.id, userId: m.fromId ?? "", name: m.senderName, excerpt: m.shownBody)
    }

    init(profile p: MemberProfile) {
        self.init(kind: .user, userId: p.userId, name: p.name, excerpt: "プロフィール", blocked: p.blocked == true)
    }
}

extension ChatRow: AuthoredRow {
    var rowId: Int { message.id }
    var rowAuthorId: String? { message.authorId }
    var quotedId: Int? { message.replyTo?.id }
    mutating func dropQuote() {
        guard let id = quotedId else { return }
        message.replyTo = ChatReplyRef(id: id, authorName: nil, excerpt: "")
        message.sig = nil // 次の追いつきで読み直す
    }
}

// MARK: - 状態

/// 通報とブロックの窓口（アプリに 1 つ、ChatStore が持つ）。ブロックを変えたら、出ている画面を全部そろえる。
@MainActor
@Observable
final class SafetyCenter {
    struct BlockChange: Equatable { let seq: Int; let userId: String; let blocked: Bool }

    @ObservationIgnored let api: APIClient
    @ObservationIgnored weak var chat: ChatStore?
    @ObservationIgnored weak var timeline: TimelineStore?
    private var features: Capabilities.PostFeatures?
    /// いちばん新しい変更（開いているプロフィールが追う）。
    private(set) var lastChange: BlockChange?

    init(api: APIClient) { self.api = api }

    func configure(_ f: Capabilities.PostFeatures?) { if f != features { features = f } }

    var reasons: [ReportReason] { features?.reportReasons ?? [] }
    private var reportsPath: String? { features?.reports.flatMap { $0.hasPrefix("/api/") ? $0 : nil } }
    var canReport: Bool { reportsPath != nil && !reasons.isEmpty }
    var canBlock: Bool { SafetyLogic.blockPath(features?.blocks, userId: "x") != nil }

    func report(_ t: ReportTarget, reason: String, detail: String) async throws {
        guard let reportsPath else { return }
        try await api.sendReport(path: reportsPath, t.body(reason: reason, detail: detail))
    }

    /// サーバに保存できてから画面を変える。タイムライン・チャット・DM は、消すのはその場で、そのあと読み直す。
    func setBlocked(_ userId: String, _ on: Bool) async throws {
        guard let path = SafetyLogic.blockPath(features?.blocks, userId: userId) else { return }
        let now = try await api.setUserBlocked(path: path, blocked: on)
        lastChange = BlockChange(seq: (lastChange?.seq ?? 0) + 1, userId: userId, blocked: now)
        timeline?.actions.blockChanged(userId, now)
        chat?.blockChanged(userId, now)
    }
}

enum SafetyRequest: Identifiable, Equatable {
    case report(ReportTarget)
    case block(userId: String, name: String)

    var id: String {
        switch self {
        case let .report(t): return "report-\(t.kind.rawValue)-\(t.id)-\(t.userId)"
        case let .block(userId, _): return "block-\(userId)"
        }
    }
}

/// どの画面の上に出すか。iPhone / iPad ではシートの上には、そのシートからしか出せない（プロフィールなど）。
@MainActor
@Observable
final class SafetyDesk {
    @ObservationIgnored let center: SafetyCenter
    var request: SafetyRequest?

    init(center: SafetyCenter) { self.center = center }

    /// メニューの「通報…」（nil = 出さない）。
    func reportAction(_ t: ReportTarget?) -> (() -> Void)? {
        guard let t, center.canReport else { return nil }
        return { [weak self] in self?.request = .report(t) }
    }
}

extension EnvironmentValues {
    @Entry var safety: SafetyDesk? = nil
}

private struct SafetyHost: ViewModifier {
    @State private var desk: SafetyDesk

    init(center: SafetyCenter) { _desk = State(initialValue: SafetyDesk(center: center)) }

    func body(content: Content) -> some View {
        content
            .environment(\.safety, desk)
            .panelDialog($desk.request, detents: [.fraction(0.75), .large]) { r in
                // Only this one: a sheet opened meanwhile stays.
                SafetyDialog(request: r, center: desk.center) { if desk.request == r { desk.request = nil } }
            }
    }
}

extension View {
    /// 画面全体（アプリの根もと）。
    func safetyHost(_ store: ChatStore, timeline: TimelineStore) -> some View {
        modifier(SafetyHost(center: store.safety))
            .onAppear { store.safety.timeline = timeline }
    }

    /// シートの中（プロフィール・ピン留めなどの一覧）。Mac はパネル全体の上に出すので要らない。
    @ViewBuilder func safetyHostInSheet(_ center: SafetyCenter?) -> some View {
        #if os(iOS)
        if let center { modifier(SafetyHost(center: center)) } else { self }
        #else
        self
        #endif
    }
}

/// メニューのいちばん下の「通報…」。
struct ReportMenuItem: View {
    let action: (() -> Void)?

    var body: some View {
        if let action {
            Divider()
            Button("通報…", systemImage: "flag", role: .destructive, action: action)
        }
    }
}

// MARK: - 通報のシート・ブロックの確認

struct SafetyDialog: View {
    let request: SafetyRequest
    let center: SafetyCenter
    let onClose: () -> Void
    /// 通報のあとの「〇〇 をブロック…」: 同じシートのまま確認に変わる。
    @State private var blocking = false

    var body: some View {
        Group {
            switch request {
            case let .report(t) where !blocking:
                ReportDialog(target: t, center: center, onBlock: { blocking = true }, onClose: onClose)
            case let .report(t):
                BlockDialog(userId: t.userId, name: t.name, center: center, onClose: onClose)
            case let .block(userId, name):
                BlockDialog(userId: userId, name: name, center: center, onClose: onClose)
            }
        }
        #if os(iOS)
        .padding(.top, 8)
        .frame(maxHeight: .infinity, alignment: .top)
        #endif
    }
}

private struct ReportDialog: View {
    let target: ReportTarget
    let center: SafetyCenter
    let onBlock: () -> Void
    let onClose: () -> Void
    @State private var reason: String?
    @State private var detail = ""
    @State private var busy = false
    @State private var sent = false
    @State private var error: String?

    private var offersBlock: Bool { center.canBlock && !target.blocked }

    var body: some View {
        if sent {
            DialogFrame(title: "通報を送りました", confirm: "\(SafetyLogic.shortName(target.name)) をブロック…", destructive: true,
                        cancel: "閉じる", showsConfirm: offersBlock, error: nil, onCancel: onClose, onConfirm: onBlock) {
                Text("管理者が確認します。" + (offersBlock ? "\nこの人をブロックすることもできます。" : ""))
                    .font(.app(.callout)).fixedSize(horizontal: false, vertical: true)
            }
        } else {
            DialogFrame(title: "通報する", confirm: "通報を送る", destructive: true, busy: busy, canConfirm: reason != nil,
                        error: error, onCancel: { if !busy { onClose() } }, onConfirm: send) { form }
                .interactiveDismissDisabled(busy)
        }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("管理者だけが見ます。相手には知らせません。").font(.app(.footnote)).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 3) {
                Text(target.name).font(.app(.caption, weight: .bold)).lineLimit(1)
                if !target.excerpt.isEmpty { Text(target.excerpt).font(.app(.callout)).foregroundStyle(.secondary).lineLimit(3) }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.06)))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("report-target")
            if target.isDM {
                Text("この 1 通だけが管理者に見えます。内容から、だれが通報したか相手に分かることがあります。")
                    .font(.app(.footnote)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 0) {
                ForEach(center.reasons) { r in
                    Button { reason = r.key } label: {
                        HStack {
                            Text(r.label).font(.app(.body))
                            Spacer()
                            if reason == r.key { Image(systemName: "checkmark").font(.app(.body, weight: .semibold)).foregroundStyle(Color.accentGreen) }
                        }
                        .padding(.vertical, 10)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(reason == r.key ? .isSelected : [])
                    .accessibilityIdentifier("report-reason-\(r.key)")
                    Divider()
                }
            }
            .disabled(busy)
            TextField("くわしく（なくても送れます）", text: $detail, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .font(.app(.body))
                .lineLimit(2...5)
                .disabled(busy)
                .onChange(of: detail) { _, v in if v.utf16.count > SafetyLogic.maxDetail { detail = SafetyLogic.clampedDetail(v) } }
                .accessibilityIdentifier("report-detail")
        }
    }

    private func send() {
        guard let reason, !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await center.report(target, reason: reason, detail: detail)
                sent = true
            } catch {
                self.error = PostActionsModel.message(error, fallback: "通報を送れませんでした")
            }
        }
    }
}

private struct BlockDialog: View {
    let userId: String
    let name: String
    let center: SafetyCenter
    let onClose: () -> Void
    @State private var busy = false
    @State private var error: String?

    private static let points = [
        "この人の投稿・チャット・DM が見えなくなり、知らせも来ません",
        "1 対 1 の DM は、お互いに送れなくなります。この人からグループに入れられることもありません",
        "この人からは、あなたの投稿とチャットは見えたままです",
        "相手には知らせません（DM が送れないことで気づく場合はあります）",
    ]

    var body: some View {
        DialogFrame(title: "\(name) をブロックしますか？", confirm: "ブロックする", destructive: true, busy: busy, error: error,
                    onCancel: { if !busy { onClose() } }, onConfirm: block) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Self.points, id: \.self) { p in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("・").accessibilityHidden(true)
                        Text(p).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Text("「NG ワード・ミュート・ブロック」でいつでも外せます。")
                    .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 4)
            }
            .font(.app(.callout))
        }
        .interactiveDismissDisabled(busy) // 失敗したときに、閉じた窓の中で消えないように
    }

    private func block() {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await center.setBlocked(userId, true)
                onClose()
            } catch {
                self.error = PostActionsModel.message(error, fallback: "ブロックできませんでした")
            }
        }
    }
}

// MARK: - 外す

/// 押したらすぐ外す（確認なし）。プロフィールと DM の「外す」。
struct UnblockButton: View {
    let title: String
    let userId: String
    @Environment(\.safety) private var safety
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { unblock() } label: {
                Label(title, systemImage: "nosign").font(.app(.callout))
            }
            .buttonStyle(.bordered)
            .disabled(busy)
            .accessibilityIdentifier("unblock")
            if let error { Text(error).font(.app(.caption)).foregroundStyle(.red) }
        }
    }

    private func unblock() {
        guard let center = safety?.center, !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do { try await center.setBlocked(userId, false) } catch {
                self.error = PostActionsModel.message(error, fallback: "外せませんでした")
            }
        }
    }
}

/// ほかの人のプロフィールの、ミュートの下の「ブロック…」「通報…」。
struct ProfileSafetyButtons: View {
    let profile: MemberProfile
    @Environment(\.safety) private var safety

    var body: some View {
        if let safety, profile.isSelf != true, profile.name != SafetyLogic.beagleName {
            HStack(alignment: .top, spacing: 10) {
                if safety.center.canBlock, let blocked = profile.blocked {
                    if blocked {
                        UnblockButton(title: "ブロック中（外す）", userId: profile.userId)
                    } else {
                        Button { safety.request = .block(userId: profile.userId, name: profile.name) } label: {
                            Label("ブロック…", systemImage: "nosign").font(.app(.callout))
                        }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("profile-block")
                    }
                }
                if let report = safety.reportAction(ReportTarget(profile: profile)) {
                    Button(action: report) { Label("通報…", systemImage: "flag").font(.app(.callout)) }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("profile-report")
                }
            }
        }
    }
}
