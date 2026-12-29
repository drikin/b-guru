# TestFlight の外部ベータ（公開リンク）— 準備のメモ

2026-12-28 オーナー「まずは外部ベータからやりましょう。」。**審査への提出・公開リンクの作成・ストア側の設定変更は、下の中身をオーナーが確認してから。**

## いまの状態（2026-12-28 に API で読み取り）
- グループは「運営」「テスター」だけ（どちらも内部。App Store Connect に登録した人だけ、上限 100 人）。
- ベータ版の説明・審査用の連絡先・審査用アカウント・メモは、すべて空（このあと入れたものは下）。
- backspace.fm にも bsm.backspace.fm にも、プライバシーポリシーと利用規約のページが見つからない（ストア公開では要る）。

## 入れたもの（2026-12-28 オーナー「入れて」）
- ベータ版の説明（日本語）、0.3.30（202612281322）のテスト内容、外部グループ「外部ベータ」（ビルドなし・公開リンクは切）。テスト内容はビルドごとなので、別のビルドを出すときは入れ直す。
- 連絡先・フィードバック用メール（同じ App Store Connect の別アプリの登録と同じもの）と審査メモも入れた。審査用ログインはオーナーが発行して入力済み。
- **2026-12-28 に 0.3.30（202612281322）を「外部ベータ」に追加し、ベータ版の審査に提出した（審査待ち）。** 公開リンクは切のまま。通ったらオーナーに確認してから有効にする。

## 要るもの
| もの | だれが |
|---|---|
| ベータ版の説明、テスト内容、審査メモ | 下書きは下。オーナーが確認 |
| フィードバック用メール | オーナーが決める |
| 審査の連絡先（氏名・電話・メール） | オーナーが App Store Connect に入れる（ここには書かない） |
| 審査用アカウント | オーナーが発行する（下） |
| 公開リンク | 審査が通ってから作る |

## 審査用アカウント（2026-12-28 オーナー「おすすめで」＝ A）
本物の B-guru に入れる、期限つきの専用アカウント（src/lib/review-login.ts）。もう 1 つの案（見本のデータだけの B-guru を別に立てる）は見送り。
- 管理者が https://bsm.backspace.fm/settings/review で発行する。アドレスもコードも乱数で、コードが見られるのは発行したときだけ。
- 期限は 7・14・30 日。「止める」で、入っている端末も切れる（開いたままのアプリは 5 分以内、期限切れのときは 1 時間以内）。
- 会員のタイムラインとチャットが見え、投稿や DM もできる。会員には「Apple 審査（テスト）」と見える。会員の一覧と @ の候補には出ない。管理者の権限はない。

## 出すときの手順
1. オーナー: /settings/review で「30 日」で発行する。
2. App Store Connect → TestFlight → テスト情報:「サインインが必要」に、1 のアドレス（ユーザー名）とコード（パスワード）を入れる。
3. 外部グループ「外部ベータ」にビルドを 1 つ追加する（ここでベータ版の審査に出る。オーナーの確認のあと）。
4. 通ったら、公開リンクを有効にして会員に知らせる（知らせるのはオーナーの指示があってから）。
5. 審査が終わったら /settings/review で「止める」。次の審査のときに発行し直し、App Store Connect の欄も入れ直す。

## 気になる点
- 通報とブロックは 2026-12-28 に入れた（Web、iOS 0.3.31 から）。**審査中の 0.3.30 には入っていない。** 指摘されたら 0.3.31 以降を出し直す。
- 次の提出のとき、審査メモの最後の段落を下の下書きに差し替える。
- アプリのログイン画面に入会ページへのリンクは出ない（2026-12-28 に手元で確認）。入会・価格の案内も置いていない（3.1.1 / 3.1.3）。

## 下書き
### ベータ版の説明（テスターに見える）
> B-guru は、ポッドキャスト backspace.fm の有料会員サービス「BSM」の会員のためのコミュニティアプリです。タイムライン、チャット、DM、部室（ボイスルーム）、番組のプレイヤーなどが使えます。
> 使うには BSM の会員登録が必要です。会員登録しているメールアドレスを入れると、ログイン用のコードが届きます。
> ベータ版なので、機能や見た目は予告なく変わります。気づいたことは、タイムラインの「バグ報告」「機能改善」か、TestFlight の「フィードバックを送信」で教えてください。

### テストしてほしいこと
> ・ログインできるか
> ・タイムラインの投稿、返信、写真
> ・チャットと通知
> ・部室での音声
> 動きがおかしいところ、分かりにくいところがあれば教えてください。

### 審査メモ（Apple だけに見える・英語）
> B-guru is a companion app for existing paid members of BSM, the membership of the Japanese podcast backspace.fm. Members sign in with the email address of their membership; the app does not create accounts, and it shows no prices, purchase buttons or links to subscribe.
> Sign-in normally uses a one-time code sent by email. For review, please use the account and fixed code in the sign-in fields.
> The microphone is used only in the voice room and for dictation, the camera only for photos the member takes to post. The optional on-device AI model (about 2.5 GB) is downloaded only when the member asks for it.
> Members can report any post, chat message, direct message or profile, block other members, mute them and hide words. Reports go to the administrators, who can remove content and suspend accounts. Contact: the address in the contact information.
