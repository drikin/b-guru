# TestFlight の外部ベータ（公開リンク）— 準備のメモ

2026-12-28 オーナー「まずは外部ベータからやりましょう。」。**審査への提出・公開リンクの作成・ストア側の設定変更は、下の中身をオーナーが確認してから。**

## いまの状態（2026-12-28 に API で読み取り）
- グループは「運営」「テスター」だけ（どちらも内部。App Store Connect に登録した人だけ、上限 100 人）。
- ベータ版の説明・審査用の連絡先・審査用アカウント・メモは、すべて空。
- backspace.fm にも bsm.backspace.fm にも、プライバシーポリシーと利用規約のページが見つからない（ストア公開では要る）。

## 要るもの
| もの | だれが |
|---|---|
| ベータ版の説明、テスト内容、審査メモ | 下書きは下。オーナーが確認 |
| フィードバック用メール | オーナーが決める |
| 審査の連絡先（氏名・電話・メール） | オーナーが App Store Connect に入れる（ここには書かない） |
| 審査用アカウント | 決めてから作る（下） |
| 公開リンク | 審査が通ってから作る |

## 審査用アカウント（未決）
今のログインはメールに届くコードだけなので、審査の人は入れない。
- **A. 本物の B-guru に入れる審査専用アカウント**: 決まったコードで入れるのは審査の間だけ（環境変数で入・切、期限つき、そのアドレスだけ、コードはハッシュで持つ）。
  名前は「Apple 審査」と分かるようにする。会員のタイムラインとチャットが審査の人に見え、試しの投稿が会員に見えうる。DM は本人のものだけ。
- **B. 見本のデータだけの B-guru を別に立てる**: 会員の中身は見えない。サーバをもう 1 つ動かし、アプリにも手を入れる。ストア審査でも使える。

## 気になる点
- 投稿・チャット・DM の通報とブロックがまだない（あるのは NG ワード、人のミュート、ボイスルームの通報）。ガイドライン 1.2 で指摘される可能性がある。
- アプリの中に入会・価格の案内は置いていない（3.1.1 / 3.1.3）。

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
> Members can hide words and mute other members. The voice room has a report button. Contact: the address in the contact information.
