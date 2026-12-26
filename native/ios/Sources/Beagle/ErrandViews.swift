import SwiftUI

/// 🐾 会話の中の 1 枚のカード: 計画（言葉を直して OK）→ 進み具合。できあがると、いつもの吹き出しと出どころになる。
struct ErrandCard: View {
    @Bindable private var errand = BeagleErrand.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if errand.active, let e = errand.now {
            VStack(alignment: .leading, spacing: 12) {
                switch errand.stage {
                case .plan: plan(e)
                default: progress(e)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 18).fill(Color(.secondarySystemBackground)))
            .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.accentGreen.opacity(0.35)))
            .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: errand.stage)
            .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: e.steps)
            .accessibilityIdentifier("beagle-errand-card")
        }
    }

    // MARK: 計画

    @ViewBuilder private func plan(_ e: Errand) -> some View {
        Text(e.goal).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
        Text(e.steps.isEmpty ? "調べる言葉を足してわん" : "この \(e.steps.count) つを調べるわん").font(.headline)
        ForEach(e.steps) { s in
            VStack(alignment: .leading, spacing: 4) {
                Label(s.tool.name, systemImage: s.tool.icon).font(.footnote).foregroundStyle(.secondary)
                HStack(spacing: 6) {
                    TextField("言葉", text: word(s.id))
                        .textFieldStyle(.plain).padding(.horizontal, 12).frame(minHeight: 44)
                        .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.07)))
                        .accessibilityLabel("\(s.tool.name)で調べる言葉")
                    Button { errand.now?.steps.removeAll { $0.id == s.id } } label: {
                        Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("\(s.word) を外す")
                }
            }
        }
        if e.steps.count < ErrandLogic.maxSteps {
            Menu {
                ForEach(ErrandTool.allCases, id: \.self) { t in
                    Button(t.name, systemImage: t.icon) { errand.now?.steps.append(ErrandStep(tool: t, word: "")) }
                }
            } label: { Label("足す", systemImage: "plus").frame(minHeight: 32) }
        }
        Text("外に送るのは、枠の中の言葉だけです。").font(.footnote).foregroundStyle(.secondary)
        HStack {
            Button { Keyboard.dismiss(); errand.start() } label: { Text("この言葉で調べる").frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent)
                .disabled(!e.steps.contains { !$0.word.trimmingCharacters(in: .whitespaces).isEmpty })
            Button("やめる") { errand.quit() }.buttonStyle(.bordered)
        }
        .controlSize(.large)
    }

    private func word(_ id: UUID) -> Binding<String> {
        Binding { errand.now?.steps.first { $0.id == id }?.word ?? "" } set: { v in
            if let i = errand.now?.steps.firstIndex(where: { $0.id == id }) { errand.now?.steps[i].word = v }
        }
    }

    // MARK: 進み具合

    @ViewBuilder private func progress(_ e: Errand) -> some View {
        if e.steps.isEmpty {
            HStack { if errand.stage != .paused { ProgressView().controlSize(.small) }; Text(errand.saying ?? "") }
        }
        ForEach(e.steps) { s in
            HStack(spacing: 10) {
                mark(s.state).frame(width: 20)
                Text("\(s.tool.name)「\(s.word)」").foregroundStyle(s.state == .waiting ? .secondary : .primary)
                Spacer(minLength: 0)
                switch s.state {
                case .nothing: Text("なし").font(.caption).foregroundStyle(.secondary)
                case .failed: Text("通信できず").font(.caption).foregroundStyle(.orange)
                default: EmptyView()
                }
            }
            .accessibilityElement(children: .combine)
        }
        if !e.steps.isEmpty {
            HStack(spacing: 10) {
                mark(errand.stage == .writing ? .running : .waiting).frame(width: 20)
                Text("まとめる").foregroundStyle(errand.stage == .writing ? .primary : .secondary)
            }
        }
        if !e.result.isEmpty { Text(e.result).font(.callout).foregroundStyle(.secondary) }
        if errand.stage == .paused {
            Text("止まっています").font(.footnote).foregroundStyle(.secondary)
            FlowRow(spacing: 8) {
                Button("続ける") { errand.start() }.buttonStyle(.borderedProminent)
                if !e.facts.isEmpty { Button("ここまでで まとめる") { errand.wrapUp() }.buttonStyle(.bordered) }
                Button("やめる") { errand.quit() }.buttonStyle(.bordered)
            }
            .controlSize(.large)
        } else {
            Button { errand.pause() } label: { Label("止める", systemImage: "stop.fill") }
                .buttonStyle(.bordered).controlSize(.large)
        }
    }

    @ViewBuilder private func mark(_ s: ErrandStep.State) -> some View {
        switch s {
        case .waiting: Image(systemName: "circle").foregroundStyle(.tertiary)
        case .running: ProgressView().controlSize(.small)
        case .found: Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.accentGreen)
        case .nothing: Image(systemName: "minus.circle").foregroundStyle(.secondary)
        case .failed: Image(systemName: "wifi.exclamationmark").foregroundStyle(.orange)
        }
    }
}

extension BeagleErrand {
    /// 計器の行の一言（いま何をしているか・自分の番か）。
    var saying: String? {
        let total = now?.steps.count ?? 0, n = (now?.steps.firstIndex { $0.state == .running } ?? 0) + 1
        let tool = now?.steps.first { $0.state == .running }?.tool.name ?? ""
        return switch stage {
        case .none: nil
        case .planning: "計画を立てている"
        case .plan: "返事を待っている"
        case .looking: "\(n)/\(total) \(tool)を調べている"
        case .thinking: "\(n)/\(total) \(tool)を読んでいる"
        case .writing: "まとめている"
        case .paused: "止まっている"
        }
    }
}

/// 結果の下: 出どころ（押すと開く）と、「これも調べる」。
struct ErrandSources: View {
    let errand: Errand
    let message: TalkMessage
    let toPost: (Int) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !errand.facts.isEmpty {
                Text("調べた資料（\(errand.at.formatted(.dateTime.month().day().locale(Locale(identifier: "ja_JP"))))）").font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(Array(errand.facts.enumerated()), id: \.offset) { _, f in
                if let id = f.post {
                    Button { toPost(id) } label: { row(f.title, "newspaper") }
                } else if let u = f.url.flatMap(URL.init(string:)) {
                    Link(destination: u) { row(f.title, "book.closed") }
                }
            }
            if let n = errand.next {
                Button { BeagleErrand.shared.more(n, in: message) } label: {
                    Label("「\(n.word)」も\(n.tool.name)で調べる", systemImage: "pawprint").frame(minHeight: 32)
                }
                .buttonStyle(.bordered).tint(.accentGreen)
                .disabled(BeagleTalk.shared.busy || BeagleErrand.shared.active)
                .padding(.top, 6)
                .accessibilityIdentifier("beagle-errand-more")
            }
        }
        .padding(.leading, 6)
    }

    private func row(_ title: String, _ icon: String) -> some View {
        HStack { Label(title, systemImage: icon).lineLimit(1); Spacer(minLength: 0); Image(systemName: "chevron.right").font(.caption2) }
            .font(.callout).frame(minHeight: 40).contentShape(Rectangle())
    }
}

/// 下の欄: おまかせが動いている間は入力欄を隠す（計画のボタンがキーボードの下に隠れない・自分の番がはっきりする）。
struct TalkBottom: View {
    var body: some View {
        if !BeagleErrand.shared.active { TalkComposer() }
    }
}

/// 会話の中の下書きのカード: 直して、「投稿する」。押すまで何も送らない。
struct ActCard: View {
    let message: TalkMessage
    let act: TalkAct
    let writing: Bool
    let store: ChatStore
    let toPost: (Int) -> Void
    let compose: (TalkMessage) -> Void
    private var talk: BeagleTalk { .shared }
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(act.sent == true ? sentTitle : "\(act.kind.short)の下書き", systemImage: act.sent == true ? "checkmark.circle.fill" : act.kind.icon)
                .font(.headline).foregroundStyle(act.sent == true ? Color.accentGreen : .primary)
            if act.sent == true {
                Text(message.text).lineLimit(6)
                if let id = act.post { Button("投稿を見る") { toPost(id) }.buttonStyle(.bordered) }
            } else {
                if writing {
                    if message.text.isEmpty { ProgressView().controlSize(.small) } else { Text(message.text) }
                } else {
                    TextField("本文", text: Binding { message.text } set: { talk.editDraft(message.id, $0) }, axis: .vertical)
                        .lineLimit(1...16)
                        .padding(10)
                        .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.07)))
                        .disabled(talk.busy || talk.delivering != nil || act.client != nil)
                        .accessibilityIdentifier("beagle-act-text")
                    Text("\(act.kind.place)　\(message.text.count) 字").font(.footnote).foregroundStyle(tooLong ? .red : .secondary)
                    if message.cut == true { Text("途中で切れています").font(.footnote).foregroundStyle(.orange) }
                    if talk.usesPosts, act.kind == .prompt {
                        Label("会員の投稿をもとにした文が入っています。B-guru の外に出すときは気をつけてください。", systemImage: "person.2").font(.footnote).foregroundStyle(.orange)
                    }
                    buttons
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 18).fill(Color(.secondarySystemBackground)))
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.accentGreen.opacity(0.35)))
    }

    private var sentTitle: String { act.kind == .chat ? "チャットに送りました" : "投稿しました" }
    private var tooLong: Bool { act.kind == .chat && message.text.count > (store.capabilities?.maxBody ?? 1000) }
    private var allowed: Bool { act.kind == .chat ? store.capabilities?.canSend == true : store.capabilities?.canPublish == true }

    @ViewBuilder private var buttons: some View {
        let empty = message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let going = talk.delivering == message.id
        FlowRow(spacing: 8) {
            if act.kind == .prompt {
                Button(copied ? "コピーしました" : "コピー") { UIPasteboard.general.string = message.text; copied = true }.buttonStyle(.borderedProminent)
            } else {
                Button { Keyboard.dismiss(); talk.deliver(message.id) } label: {
                    if going { ProgressView().controlSize(.small).padding(.horizontal, 20) } else { Text(act.client != nil || act.unsure == true ? "もう一度送る" : act.kind.doit) }
                }
                .buttonStyle(.borderedProminent).disabled(!allowed || tooLong || talk.delivering != nil)
                .accessibilityIdentifier("beagle-act-send")
            }
            if act.kind == .post || act.kind == .article {
                Button("写真・部活を付ける") { compose(message) }.buttonStyle(.bordered).disabled(!allowed || act.unsure == true)
            }
            ShareLink(item: message.text) { Image(systemName: "square.and.arrow.up") }.buttonStyle(.bordered).accessibilityLabel("共有")
            Button("やめる") { talk.drop(message.id) }.buttonStyle(.bordered)
        }
        .disabled(empty || talk.busy || going)
        if !allowed, act.kind != .prompt { Text("このアプリの連携では送れません。設定からつなぎ直してください。").font(.footnote).foregroundStyle(.orange) }
    }
}

/// ビーグルが覚えていること: 見て、直して、消せる。
struct TalkNotesSheet: View {
    @Bindable private var talk = BeagleTalk.shared
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("相談から覚える", isOn: $talk.remembers)
                } footer: { Text("相談を新しくしたときや、長くなったときに、あなたの発言から好みや予定を抜き出して覚えます。この端末の中だけに置き、ログアウトで消えます。覚えたことそのものは、投稿などの下書きには渡しません。") }
                Section("覚えていること") {
                    TextEditor(text: $text).frame(minHeight: 200).accessibilityIdentifier("beagle-talk-notes")
                    Button("全部忘れる", role: .destructive) { text = ""; talk.rewriteNotes("") }.disabled(text.isEmpty)
                }
            }
            .navigationTitle("ビーグルが覚えていること")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("保存") { talk.rewriteNotes(text); dismiss() } }
            }
        }
        .onAppear { text = talk.notes }
    }
}
