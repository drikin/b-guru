import Charts
import SwiftUI

/// 🐶 ビーグルと話すタブ。モデルを受け取る前は案内、あとは会話と 📊 計器。
struct BeagleTalkScreen: View {
    let store: ChatStore
    let timeline: TimelineStore
    var tabPicker: PagePicker? = nil
    private var talk: BeagleTalk { .shared }
    @State private var export: TalkExport?
    @State private var confirmNew = false
    @State private var confirmDelete = false

    var body: some View {
        NavigationStack {
            Group {
                if talk.model == .ready {
                    TalkRoom(store: store, export: $export)
                } else {
                    TalkSetup()
                }
            }
            .pageKeyboardAvoidanceOff()
            .navigationTitle("ビーグルと話す")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let tabPicker { ToolbarItem(placement: .principal) { tabPicker } }
                if talk.model == .ready {
                    ToolbarItem(placement: .topBarTrailing) { TalkMenu(export: $export, confirmNew: $confirmNew, confirmDelete: $confirmDelete) }
                }
            }
            .sheet(item: $export) { TalkExportSheet(kind: $0, store: store, timeline: timeline) }
            .alert("新しい相談を始めますか？", isPresented: $confirmNew) {
                Button("始める", role: .destructive) { talk.newTalk() }
                Button("やめる", role: .cancel) {}
            } message: { Text("いまの相談は消えます。残したいものは、先に投稿や記事の下書きにしてください。") }
            .alert("モデルを消しますか？", isPresented: $confirmDelete) {
                Button("消す", role: .destructive) { talk.deleteModel() }
                Button("やめる", role: .cancel) {}
            } message: { Text("また使うときは、もう一度受け取ります。相談は残ります。") }
        }
    }
}

/// 右上の ⋯。会話を読むのはここだけ（書いている間に画面の外枠まで描き直さない）。
private struct TalkMenu: View {
    @Binding var export: TalkExport?
    @Binding var confirmNew: Bool
    @Binding var confirmDelete: Bool
    private var talk: BeagleTalk { .shared }

    var body: some View {
        let empty = talk.empty, busy = talk.busy
        Menu {
            Section("相談をまとめて使う") {
                ForEach(TalkExport.allCases) { k in Button(k.title, systemImage: k.icon) { export = k } }
            }
            .disabled(empty || busy)
            Section {
                Button("新しい相談を始める", systemImage: "plus.bubble") { confirmNew = true }.disabled(empty)
                Button("モデルを消す（\(ByteCountFormatter.string(fromByteCount: Int64(talk.downloadBytes), countStyle: .file))）", systemImage: "trash", role: .destructive) { confirmDelete = true }
            }
        } label: { Image(systemName: "ellipsis.circle") }
            .accessibilityLabel("ビーグルとの相談のメニュー")
    }
}

// MARK: - 受け取る前

private struct TalkSetup: View {
    private var talk: BeagleTalk { .shared }
    @State private var askCellular = false

    private func size(_ n: Int) -> String { ByteCountFormatter.string(fromByteCount: Int64(n), countStyle: .file) }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Text("🐶").font(.system(size: 60)).padding(.top, 32)
                Text("ビーグルと話す").font(.title2.weight(.semibold))
                Text("試験中").font(.caption.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Capsule().fill(Color.accentGreen.opacity(0.15))).foregroundStyle(Color.accentGreen)
                Text("この端末の Neural Engine で動く AI と相談できます。相談の中身は B-guru のサーバに送りません。まとまったら、投稿・チャット・記事・他の AI への依頼文にできます。")
                    .multilineTextAlignment(.center)
                state
                VStack(alignment: .leading, spacing: 6) {
                    Label("AI は Google の Gemma 4 E2B（Apache 2.0）を、litert-community が変換して [Hugging Face](https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm) で配っているものです。", systemImage: "shippingbox")
                    Label("最初の 1 回は、Neural Engine の準備に数分かかることがあります。", systemImage: "clock")
                    Label("間違えることがあります。大事なことは確かめてください。", systemImage: "exclamationmark.bubble")
                }
                .font(.footnote).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 8)
            }
            .frame(maxWidth: 440)
            .padding(.horizontal, 20)
            .frame(maxWidth: .infinity)
        }
        .confirmationDialog("モバイル通信でも受け取りますか？", isPresented: $askCellular, titleVisibility: .visible) {
            Button("モバイル通信も使う（\(size(talk.downloadBytes))）") { talk.cellular = true; talk.download() }
            Button("やめる", role: .cancel) {}
        }
    }

    @ViewBuilder private var state: some View {
        switch talk.model {
        case .downloading(let n):
            VStack(spacing: 8) {
                ProgressView(value: Double(min(n, talk.downloadBytes)), total: Double(max(1, talk.downloadBytes)))
                Text("\(size(n)) / \(size(talk.downloadBytes))").font(.callout).monospacedDigit().foregroundStyle(.secondary)
                Text(talk.cellular ? "ほかのアプリを使っていても続きます。" : "Wi-Fi で受け取ります。ほかのアプリを使っていても続きます。")
                    .font(.footnote).foregroundStyle(.secondary)
                HStack {
                    Button("止める") { talk.pauseDownload() }
                    if !talk.cellular { Button("モバイル通信も使う") { askCellular = true } }
                }
                .buttonStyle(.bordered)
            }
        case .preparing(let p):
            VStack(spacing: 8) {
                ProgressView(value: p)
                Text("組み立てています…").font(.callout).foregroundStyle(.secondary)
            }
        default:
            VStack(spacing: 8) {
                if case .failed(let m) = talk.model {
                    Text(m).font(.callout).foregroundStyle(.red).multilineTextAlignment(.center)
                }
                Button { talk.download() } label: {
                    Text(talk.partial ? "続きから受け取る" : "受け取って始める（\(size(talk.downloadBytes))）").padding(.horizontal, 8)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .accessibilityIdentifier("beagle-talk-download")
                if talk.partial { Button("途中まで受け取った分を消す", role: .destructive) { talk.deleteModel() }.font(.footnote) }
            }
        }
    }
}

// MARK: - 会話

private struct TalkRoom: View {
    let store: ChatStore
    @Binding var export: TalkExport?

    var body: some View {
        VStack(spacing: 0) {
            TalkMeterBar()
            Divider()
            TalkList(store: store)
            Divider()
            TalkComposer(export: $export)
        }
    }
}

private struct TalkList: View {
    let store: ChatStore
    @State private var link: URL?
    private var talk: BeagleTalk { .shared }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if talk.messages.isEmpty { hello }
                if talk.dropped > 0 {
                    Text("長くなったので、ビーグルは最初のほうのやりとりを忘れています。").font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity)
                }
                ForEach(talk.messages) { m in
                    TalkBubble(message: m, writing: talk.busy && m.id == talk.messages.last?.id && m.role == .beagle,
                               toChat: store.capabilities?.canSend == true ? { store.pendingQuote = $0; store.showChat?() } : nil)
                }
                if let n = talk.notice { Text(n).font(.footnote).foregroundStyle(.orange).frame(maxWidth: .infinity) }
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            .frame(maxWidth: 760).frame(maxWidth: .infinity)
        }
        // 答えの中のリンクは、行き先を見せてから開く（貼った文にだまされて作ったリンクかもしれない）。
        .environment(\.openURL, OpenURLAction { u in
            guard u.scheme == "https" else { return .discarded }
            if u.host() == "ja.wikipedia.org" || u.host() == "open-meteo.com" { return .systemAction }
            link = u
            return .handled
        })
        .alert("このページを開きますか？", isPresented: Binding(get: { link != nil }, set: { if !$0 { link = nil } }), presenting: link) { u in
            Button("開く") { Platform.open(u) }
            Button("やめる", role: .cancel) {}
        } message: { Text($0.absoluteString) }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .dismissesKeyboardOnTap()
    }

    private var hello: some View {
        VStack(spacing: 12) {
            Text("🐶").font(.system(size: 44))
            Text("なんでも相談してわん").font(.headline)
            ForEach(["次の投稿のネタを一緒に考えて", "やりたいことがまとまらない。質問して整理して", "この案の弱いところを教えて："], id: \.self) { s in
                Button(s) { talk.input = s }.buttonStyle(.bordered).font(.callout)
            }
        }
        .frame(maxWidth: .infinity).padding(.vertical, 28)
    }
}

private struct TalkBubble: View {
    let message: TalkMessage
    let writing: Bool
    let toChat: ((String) -> Void)?

    var body: some View {
        let mine = message.role == .me
        VStack(alignment: mine ? .trailing : .leading, spacing: 5) {
            Group {
                if message.text.isEmpty {
                    ProgressView().controlSize(.small)
                } else if mine || writing {
                    Text(message.text) // 書いている途中は飾りなし（1 文字ごとに組み直さない）
                } else {
                    PostText(text: message.text, mentions: [])
                }
            }
            .padding(.horizontal, 13).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: 17).fill(mine ? Color.accentGreen.opacity(0.16) : Color(.secondarySystemBackground)))
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 17))
            .contextMenu {
                if !message.text.isEmpty {
                    Button("コピー", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
                    if let toChat { Button("チャットの入力欄に入れる", systemImage: "bubble.left") { toChat(message.text) } }
                    ShareLink(item: message.text) { Label("共有…", systemImage: "square.and.arrow.up") }
                }
            }
            if let w = message.searched {
                VStack(alignment: .trailing, spacing: 3) {
                    Text("🔎 「\(w)」を調べました").foregroundStyle(.secondary)
                    ForEach(message.sources ?? [], id: \.url) { s in
                        if let u = URL(string: s.url) { Link(s.title, destination: u).lineLimit(1) }
                    }
                }
                .font(.caption)
            }
            if message.cut == true, !writing { Text("（途中まで）").font(.caption).foregroundStyle(.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
        .padding(mine ? .leading : .trailing, 28)
    }
}

/// 🔎 送る前に、調べる言葉を見せて直してもらう。
private struct TalkSearchCard: View {
    let first: TalkSearch
    @State private var word = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(first.weather ? "この地名を Open-Meteo に送って、天気を調べます" : "この言葉を Wikipedia に送って調べます").font(.footnote).foregroundStyle(.secondary)
            TextField(first.weather ? "地名" : "調べる言葉", text: $word).textFieldStyle(.roundedBorder).accessibilityIdentifier("beagle-talk-search-word")
            HStack {
                Button("調べる") { BeagleTalk.shared.decide(TalkSearch(word: word, weather: first.weather)) }
                    .buttonStyle(.borderedProminent).disabled(word.trimmingCharacters(in: .whitespaces).isEmpty)
                Button("調べずに答える") { BeagleTalk.shared.decide(nil) }.buttonStyle(.bordered)
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemBackground)))
        .onAppear { word = first.word }
    }
}

private struct TalkComposer: View {
    @Binding var export: TalkExport?
    @Bindable private var talk = BeagleTalk.shared
    @State private var focused = false
    @State private var dictating = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let a = talk.asking { TalkSearchCard(first: a) }
            if !talk.busy, !talk.empty {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(TalkExport.allCases) { k in
                            Button { export = k } label: { Label(k.short, systemImage: k.icon) }
                                .accessibilityLabel(k.title)
                                .accessibilityIdentifier("beagle-talk-\(k.rawValue)")
                        }
                        Button(talk.unanswered ? "答えて" : "言い直して", systemImage: "arrow.clockwise") { talk.retry() }
                    }
                    .buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small)
                }
                .scrollIndicators(.hidden)
            }
            HStack(alignment: .bottom, spacing: 8) {
                if !dictating {
                    Button { talk.searchOn.toggle() } label: {
                        Image(systemName: "magnifyingglass").font(.system(size: 19, weight: talk.searchOn ? .bold : .regular))
                            .foregroundStyle(talk.searchOn ? Color.white : Color.accentGreen)
                            .frame(width: 34, height: 34)
                            .background(Circle().fill(talk.searchOn ? Color.accentGreen : .clear))
                    }
                    .accessibilityLabel("調べてから答える")
                    .accessibilityAddTraits(talk.searchOn ? .isSelected : [])
                }
                ComposerTextView(text: $talk.input, isFocused: $focused,
                                 placeholder: talk.searchOn ? "調べたいこと" : "ビーグルに相談", onSubmit: send)
                    .padding(.vertical, 8).padding(.horizontal, 12)
                    .background(RoundedRectangle(cornerRadius: 18).fill(Color(.secondarySystemBackground)))
                    .contentShape(Rectangle())
                    .onTapGesture { focused = true }
                DictationButton(text: $talk.input, size: 21, height: 36, isOn: $dictating)
                if talk.busy {
                    Button { talk.stop() } label: { Image(systemName: "stop.circle.fill").font(.system(size: 30)) }
                        .accessibilityLabel("止める")
                } else {
                    Button(action: send) { Image(systemName: "arrow.up.circle.fill").font(.system(size: 30)) }
                        .disabled(talk.input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityLabel("ビーグルに送る")
                }
            }
            if talk.searchOn {
                Text("調べる言葉を先に見せます。送るのはその言葉だけです（Wikipedia・天気は Open-Meteo）。").font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .frame(maxWidth: 760).frame(maxWidth: .infinity)
        .background(.bar)
    }

    private func send() {
        VoiceDictation.shared.stop()
        talk.send()
    }
}

// MARK: - 📊 計器

/// 会話の上の 1 行: 状態・動いている割合の棒・速さ。押すと詳しい数字。
private struct TalkMeterBar: View {
    private var talk: BeagleTalk { .shared }
    @AppStorage("beagleTalkMeterOpen") private var open = false

    private var word: String {
        switch talk.phase {
        case .idle: "休み"
        case .loading: "準備中"
        case .searching: "調べもの"
        case .reading: "読んでいる"
        case .writing: "書いている"
        }
    }
    private var color: Color {
        switch talk.phase { case .idle: .secondary; case .loading, .searching: .orange; case .reading: .blue; case .writing: .accentGreen }
    }
    private var busy: Double { talk.phase == .reading || talk.phase == .writing ? talk.meter.busy : 0 }

    var body: some View {
        VStack(spacing: 10) {
            Button { withAnimation(.snappy(duration: 0.25)) { open.toggle() } } label: {
                HStack(spacing: 10) {
                    Image(systemName: "cpu").foregroundStyle(color)
                    Text(word).font(.caption.weight(.semibold)).foregroundStyle(color)
                    bars
                    Spacer(minLength: 0)
                    Text(speed).font(.caption).monospacedDigit().foregroundStyle(.secondary)
                    Image(systemName: "chevron.down").font(.caption2).foregroundStyle(.tertiary).rotationEffect(.degrees(open ? 180 : 0))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Neural Engine の計器、\(word)、\(speed)")
            .accessibilityIdentifier("beagle-talk-meter")
            if open { details }
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(maxWidth: 760).frame(maxWidth: .infinity)
    }

    private var speed: String {
        switch talk.phase {
        case .reading: "\(Int(talk.meter.readRate)) tok/s"
        case .loading: talk.loadSeconds == nil ? "最初の 1 回は数分かかります" : ""
        case .searching: ""
        default: talk.meter.writeTokens > 0 ? String(format: "%.0f tok/s", talk.meter.writeRate) : "Neural Engine"
        }
    }

    /// 10 本の棒: 計算している割合。
    private var bars: some View {
        HStack(spacing: 2) {
            ForEach(0..<10, id: \.self) { i in
                RoundedRectangle(cornerRadius: 1)
                    .fill(busy * 10 > Double(i) + 0.3 ? color : Color.primary.opacity(0.1))
                    .frame(width: 4, height: 12)
            }
        }
        .accessibilityHidden(true)
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 10) {
            if talk.meter.history.count > 1 {
                Chart(Array(talk.meter.history.enumerated()), id: \.offset) { i, v in
                    AreaMark(x: .value("時", i), y: .value("tok/s", v)).foregroundStyle(Color.accentGreen.opacity(0.18))
                    LineMark(x: .value("時", i), y: .value("tok/s", v)).foregroundStyle(Color.accentGreen)
                }
                .chartXAxis(.hidden)
                .chartXScale(domain: 0...59)
                .chartYAxis { AxisMarks(position: .trailing, values: .automatic(desiredCount: 3)) }
                .frame(height: 64)
                .accessibilityLabel("書く速さの推移")
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), alignment: .leading)], alignment: .leading, spacing: 10) {
                cell("計算している割合", busy > 0 ? "\(Int(busy * 100))%" : "–")
                cell("読む（prefill）", rate(talk.meter.readTokens, talk.meter.readRate))
                cell("書く（decode）", rate(talk.meter.writeTokens, talk.meter.writeRate))
                cell("最初の 1 文字", talk.firstWord.map { String(format: "%.2f 秒", $0) } ?? "–")
                cell("文脈", "\(talk.contextUsed) / \(talk.contextMax)")
                cell("読み直さず済んだ", talk.reused > 0 ? "\(talk.reused)" : "–")
                cell("起動", talk.loadSeconds.map { String(format: "%.1f 秒", $0) } ?? "–")
                cell("アプリのメモリ", talk.memoryMB > 0 ? "\(talk.memoryMB) MB" : "–")
                cell("本体の熱", heat)
            }
            ProgressView(value: Double(min(talk.contextUsed, talk.contextMax)), total: Double(talk.contextMax))
                .tint(talk.contextUsed > 3300 ? .orange : .accentGreen)
                .accessibilityLabel("使っている文脈")
            Text("Neural Engine の使用率そのものは、iOS がアプリに公開していません。「計算している割合」は、計算を頼んで待っていた時間の割合です。")
                .font(.caption2).foregroundStyle(.secondary)
        }
        .onAppear { talk.measure() }
    }

    private func rate(_ n: Int, _ r: Double) -> String { n > 0 ? "\(Int(r)) tok/s" : "–" }

    private var heat: String {
        switch talk.heat { case .nominal: "ふつう"; case .fair: "少し熱い"; case .serious: "熱い"; case .critical: "とても熱い"; @unknown default: "–" }
    }

    private func cell(_ name: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(name).font(.caption2).foregroundStyle(.secondary)
            Text(value).font(.callout.weight(.medium)).monospacedDigit()
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - 出口

/// 相談をまとめた下書き。直してから、投稿の画面・チャットの入力欄・コピー・共有へ。ここからは何も送らない。
struct TalkExportSheet: View {
    let kind: TalkExport
    let store: ChatStore
    let timeline: TimelineStore
    private var talk: BeagleTalk { .shared }
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var writing = false
    @State private var cut = false
    @State private var dropped = 0
    @State private var composing = false
    @State private var posted = false
    @State private var copied = false

    private var chatLimit: Int { store.capabilities?.maxBody ?? 1000 }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 10) {
                if writing, text.isEmpty {
                    HStack { ProgressView().controlSize(.small); Text("相談を読み返しています…").foregroundStyle(.secondary) }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    TextEditor(text: $text)
                        .disabled(writing)
                        .scrollContentBackground(.hidden)
                        .padding(8)
                        .background(RoundedRectangle(cornerRadius: 12).fill(Color(.secondarySystemBackground)))
                        .accessibilityIdentifier("beagle-talk-draft")
                }
                HStack {
                    Text("\(text.count) 字").monospacedDigit()
                    if cut { Text(text.isEmpty ? talk.notice ?? "作れませんでした" : "途中で切れています") }
                    if kind == .chat, text.count > chatLimit { Text("チャットは \(chatLimit) 字までです").foregroundStyle(.red) }
                    if dropped > 0 { Text("長い相談なので、最初のほうは入っていません") }
                    Spacer()
                    Button(writing ? "止める" : "作り直す") { if writing { talk.stop() } else { make() } }
                }
                .font(.footnote).foregroundStyle(.secondary)
                actions
            }
            .padding()
            .navigationTitle(kind.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } } }
        }
        .task { if text.isEmpty, !writing { make() } }
        .onDisappear { if writing { talk.stop() } }
        .sheet(isPresented: $composing, onDismiss: { if posted { dismiss() } }) {
            ComposeSheet(api: timeline.api, parentId: nil, maxImages: store.capabilities?.maxImages ?? 5, actions: timeline.actions,
                         clubs: timeline.clubList, initialText: text) { post in
                timeline.didPublish(post)
                posted = true
            }
            .task { if timeline.clubList.isEmpty, timeline.actions.canPickClub { await timeline.loadClubs() } }
        }
        .interactiveDismissDisabled(writing)
    }

    @ViewBuilder private var actions: some View {
        let empty = writing || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        VStack(spacing: 8) {
            if kind == .post || kind == .article {
                main("投稿の画面で仕上げる", "square.and.pencil") { composing = true }
                    .disabled(empty || store.capabilities?.canPublish != true)
            }
            if kind == .chat {
                main("チャットの入力欄に入れる", "bubble.left") {
                    store.pendingQuote = text
                    dismiss()
                    store.showChat?()
                }
                .disabled(empty || text.count > chatLimit || store.capabilities?.canSend != true)
            }
            HStack {
                Button { UIPasteboard.general.string = text; copied = true } label: {
                    Label(copied ? "コピーしました" : "コピー", systemImage: copied ? "checkmark" : "doc.on.doc").frame(maxWidth: .infinity)
                }
                ShareLink(item: text) { Label("共有…", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity) }
            }
            .buttonStyle(.bordered).controlSize(.large)
            .disabled(empty)
        }
        .onChange(of: text) { copied = false }
    }

    private func main(_ title: String, _ icon: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) { Label(title, systemImage: icon).frame(maxWidth: .infinity) }
            .buttonStyle(.borderedProminent).controlSize(.large)
    }

    private func make() {
        writing = true
        cut = false
        talk.draft(kind, { text = $0 }, finished: { ok, n in
            writing = false
            cut = !ok
            dropped = n
        })
    }
}

// MARK: - タブとのつなぎ

/// タブが見えている間だけモデルを起こしておき、裏に回ったら計算を止める。
struct BeagleTabWatch: View {
    let pager: PagerState
    let paged: Bool
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        if BeagleTalk.supported {
            let shown = (paged ? pager.settledTab : pager.leftTab) == .beagle && scenePhase == .active
            Color.clear
                .onChange(of: shown, initial: true) { _, on in BeagleTalk.shared.shown(on) }
                .onChange(of: scenePhase) { _, p in
                    if p == .background, !BackgroundHold.otherWindowInFront { BeagleTalk.shared.background() }
                }
        }
    }
}
