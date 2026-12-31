# Morning Brief (Gemini API + Google Apps Script + Slack User Token App)

[English](./README.md) | [日本語](./README.ja.md)

Claude のクレジット・コネクタを使わず、**Google Apps Script (GAS) ＋ Gemini API Key ＋ Slack User Token App** だけで Morning Brief の作成・蓄積・Gmail 自動既読アーカイブ・HTML メール配信を完結させる構成です。各自が自分の GAS プロジェクトにデプロイし、個人・チーム・顧客・言語・タイムゾーン設定を外出し設定ファイルで自由にカスタマイズできます。

※Slack App はワークスペース許可制のため、承認が降りない場合のフォールバックとして従来の Chrome 拡張機能方式も **非推奨（Deprecated）** 扱いで残しています。

- **英語ダミーサンプル（承認申請添付用）**: [docs/sample-morning-brief-en.html](./docs/sample-morning-brief-en.html) / [プレビュー画像](./docs/sample-morning-brief-en.png)
- **外部設定テンプレート**: [gas/Config.example.gs](./gas/Config.example.gs)（`gas/Config.local.gs` にコピーして編集・`.gitignore` 対象）
- **Slack App マニフェスト**: [slack-app/manifest.yaml](./slack-app/manifest.yaml)

---

## 多言語・タイムゾーン対応

`USER_CONFIG.general`（またはスクリプトプロパティ `BRIEF_LANGUAGE` / `BRIEF_TIMEZONE`）で出力言語とタイムゾーンを自由に切り替えられます。

- `language`: `"en"`（英語）、`"ja"`（日本語）を組み込み対応。その他の BCP 47 言語コード（例: `"fr"`, `"de"`, `"ko"`, `"es"`）も指定でき、`general.labels` でセクション見出し等を上書きできます。
- `timeZone`: 任意の IANA タイムゾーン（例: `"Asia/Tokyo"`, `"America/Los_Angeles"`, `"Europe/London"`, `"UTC"`）に対応しています。
- `frameworkDocId`: **任意（Optional）** です。空欄のままにすると組み込みの標準ガイドラインと `USER_CONFIG` だけで動作します。

---

## カテゴリー中心アーキテクチャ・OOP モジュール構成（`Config.local.gs`）

ソース種別ありき（旧 `S1`/`G1` 等の記号ベース）ではなく、GAS V8 ランタイムの ES6 クラスを用いた **抽象 `DataSource` → 具象データソース群 → カテゴリーコレクション（`BriefCategory` / `DomainTrendsCategory`）** の構成になっています。

```text
DataSource（抽象基底クラス: Template Method collect(ctx) -> fetch(ctx)）
 ├── CalendarDataSource        （Google Calendar）
 ├── GmailCategoryDataSource   （共有 GmailInboxClient 経由）
 ├── SlackCategoryDataSource   （共有 SlackWorkspaceClient 経由）
 ├── DriveTranscriptDataSource （録画 .transcript.vtt）
 ├── RssFeedDataSource         （RSS 2.0 / RDF、1 フィード = 1 インスタンス）
 ├── JsonFeedDataSource        （CISA KEV 等の JSON フィード・フォールバック URL 対応）
 └── WebSearchDataSource       （Gemini Google Search Grounding）

BriefCategory（DataSource のコレクション）— MorningBriefPipeline で一括集約
 ├── scheduleToday ◀── [CalendarDataSource]
 ├── actionItems   ◀── [SlackCategoryDataSource(mentions), GmailCategoryDataSource(actionItems)]
 ├── customers     ◀── [SlackCategoryDataSource, GmailCategoryDataSource, ...RssFeedDataSource[]]
 ├── team          ◀── [SlackCategoryDataSource, GmailCategoryDataSource]
 ├── product       ◀── [SlackCategoryDataSource, DriveTranscriptDataSource, GmailCategoryDataSource, ...RssFeedDataSource[]]
 ├── webUpdates    ◀── [...RssFeedDataSource[]]
 └── domains       ◀── DomainTrendsCategory([SlackCategoryDataSource, ...RssFeedDataSource[], WebSearchDataSource])
```

### GAS モジュール一覧（`gas/`）

| ファイル | 責務 |
|---|---|
| [gas/Main.gs](./gas/Main.gs) | 設定マージ（`getConfig_`）、`runMorningBrief`、`doPost`/`doGet`、トリガー、テスト関数、Drive ユーティリティ |
| [gas/DataSources.gs](./gas/DataSources.gs) | 抽象 `DataSource`、具象クラス群、共有 Slack/Gmail クライアント、`BriefCategory`、`DomainTrendsCategory`、`MorningBriefPipeline` |
| [gas/Summarizer.gs](./gas/Summarizer.gs) | 多言語ラベル辞書（`I18N_LABELS_`）、Gemini プロンプト生成・構造化要約 |
| [gas/DocRenderer.gs](./gas/DocRenderer.gs) | Google Docs REST API レンダラー、マストヘッド画像挿入、`createEnglishSampleBriefDoc` |
| [gas/EmailRenderer.gs](./gas/EmailRenderer.gs) | レスポンシブ HTML メール生成、Gmail API MIME 送信、`testSendMorningBriefEmail` |
| [gas/Config.example.gs](./gas/Config.example.gs) | 外部設定テンプレート（`.gitignore` 対象の `gas/Config.local.gs` にコピーして GAS の `Config.gs` へ配置） |

顧客名・社内チャネル・Google Doc / Drive ID などの固有設定はすべて [gas/Config.example.gs](./gas/Config.example.gs) の `USER_CONFIG` スキーマへ外出ししています。`gas/Config.local.gs`（`.gitignore` 対象）にコピーして編集することで、本体モジュールを編集せず安全にカスタマイズできます。

| セクションキー | 対象ブリーフセクション | 主な設定項目 |
|---|---|---|
| `general` | 基本・多言語・出力 | `language`、`timeZone`、`labels`、署名（`authorLine`）、`frameworkDocId`（任意）、`briefFolderId`、メール配信設定 |
| `scheduleToday` | **今日の予定** | カレンダー有効化、対象 `calendarId`、辞退予定の除外 |
| `team` | **チーム** | チーム Slack チャネル、Gmail クエリ、除外件名パターン、自動アーカイブ |
| `product` | **プロダクト** | リリース／開発系 Slack チャネル、録画トランスクリプト検索（EAH 等）、フォーラム系 Gmail、プロダクト Web フィード |
| `webUpdates` | **Web 更新** | 任意の RSS / RDF フィード一覧（増減すると Doc・HTML メールの小見出しへ自動反映） |
| `customers` | **顧客** | 顧客 Slack プレフィックス／個別チャネル、自動アーカイブから保護する顧客ドメイン、顧客 Web フィード・検索ヒント |
| `domains` | **領域別** | 優先順位、業界動向 Slack チャネル、外部セキュリティ RSS / RDF、日次 Google Search Grounding トピック |
| `slackAdvanced` | Slack 詳細 | プライベートチャネル取得 ON/OFF、任意のワークスペース ID・チャネル ID キャッシュ初期値 |

※API キーやトークン（`GEMINI_API_KEY`, `SLACK_USER_TOKEN`, `WEBHOOK_TOKEN`）は `Config.local.gs` にも書かず、必ず GAS の **スクリプト プロパティ** に登録してください。

---

## セットアップ手順（推奨: Slack User Token 方式）

### 1. Slack User Token App の作成・承認申請
1. [Slack API: Your Apps](https://api.slack.com/apps) を開き、**「Create New App」→「From a manifest」** を選択します。
2. 対象ワークスペースを選択し、[slack-app/manifest.yaml](./slack-app/manifest.yaml) の内容を貼り付けて作成します。
   - 読み取り専用の最小 User Scopes のみを要求します（書き込み・DM・MPIM・ワークスペース全体検索の権限なし）。
     - 必須スコープ: `channels:read`, `channels:history`, `users:read`
     - 任意スコープ（`user_optional`）: `groups:read`, `groups:history`（顧客チャネルの多くが Private Channel のため。User 権限なので認証ユーザー自身が参加しているチャネルしか読めません。管理者がパブリック限定で承認した場合も GAS 側で自動縮退して動作します）
   - **重要**: `token_rotation_enabled: false` のまま変更しないでください。
3. **「Install App」** からインストール／管理者承認申請を行います（英語の承認者向けに [docs/sample-morning-brief-en.png](./docs/sample-morning-brief-en.png) や [docs/sample-morning-brief-en.html](./docs/sample-morning-brief-en.html) を添付できます）。
4. 承認・インストール完了後、発行される **User OAuth Token (`xoxp-...`)** をコピーします。

### 2. 個人設定ファイルの作成（ローカル・Git 管理外）
1. [gas/Config.example.gs](./gas/Config.example.gs) を `gas/Config.local.gs` にコピーします（`.gitignore` 対象のため Git には含まれません）。
2. `gas/Config.local.gs` の `general.language`（日本語なら `"ja"`）、`general.timeZone`（例: `"Asia/Tokyo"`）、`general.briefFolderId`、および各セクションを自分の業務に合わせて編集します。

### 3. Google Apps Script (GAS) の設置（各自デプロイ）
1. Google アカウントで [https://script.google.com/](https://script.google.com/) を開き、**「新しいプロジェクト」** を作成します（名前例：`morning-brief`）。
2. 左側の **「プロジェクトの設定（歯車アイコン）」** を開き：
   - **「「appsscript.json」マニフェスト ファイルをエディタで表示する」** にチェックを入れます。
   - 画面下の **「スクリプト プロパティ」** で以下を登録して保存します：
     - **必須**: `GEMINI_API_KEY` ／ `<お持ちの Gemini API Key>`
     - **推奨（Slack 直接取得）**: `SLACK_USER_TOKEN` ／ `<手順 1 で取得した xoxp-...>`
     - （任意）`BRIEF_FOLDER_ID` / `FRAMEWORK_DOC_ID` / `BRIEF_LANGUAGE` / `BRIEF_TIMEZONE` / `GEMINI_MODEL` / `SLACK_ALLOW_PRIVATE_CHANNELS` / `ENABLE_GMAIL_AUTO_ARCHIVE`
3. 左側の **「エディタ（`<>` アイコン）」** に戻り：
   - `appsscript.json` を [gas/appsscript.json](./gas/appsscript.json) の内容で置き換えます（Docs API と Gmail API の Advanced Services を有効化）。
   - 既定の `コード.gs`（`Code.gs`）を `Main.gs` へリネームして [gas/Main.gs](./gas/Main.gs) の内容を貼り付けます。
   - ファイル追加（`+` →「スクリプト」）で以下 5 ファイルを作成して貼り付け、保存（`Cmd+S`）します（クラス継承は `DataSources.gs` 内に完結しているためファイル順は任意です）：
     - `DataSources.gs` ← [gas/DataSources.gs](./gas/DataSources.gs)
     - `Summarizer.gs` ← [gas/Summarizer.gs](./gas/Summarizer.gs)
     - `DocRenderer.gs` ← [gas/DocRenderer.gs](./gas/DocRenderer.gs)
     - `EmailRenderer.gs` ← [gas/EmailRenderer.gs](./gas/EmailRenderer.gs)
     - `Config.gs` ← 手順 2 で作成した `gas/Config.local.gs`
4. 上部バーで **`testSlackUserToken`** を実行し、`ok: true`・`grantedScopes`・`totalMessages` がログに出ることを確認します。
5. 続けて **`testRunMorningBrief`** を実行し、Google Drive への `Morning Brief YYYY-MM-DD` 出力と自分宛て HTML メール配信を確認します。
6. 続けて **`installDailyWeekdayTrigger`** を実行します（平日朝 07:00 の定時トリガーを登録）。

---

## 非推奨（Deprecated）フォールバック: Chrome 拡張機能方式

> **非推奨**: Slack App の管理者承認が降りない・保留中の場合に限り利用するフォールバック方式です。`SLACK_USER_TOKEN` が利用できるようになり次第、User Token 方式へ移行してください。

1. GAS プロジェクトで **「デプロイ」→「新しいデプロイ」**（種類：ウェブアプリ、実行ユーザー：自分、アクセス権：自分のみ）を作成して `/exec` URL をコピーします（`SLACK_USER_TOKEN` は未設定のまま）。
2. Chrome の `chrome://extensions` でデベロッパーモードを ON にし、`chrome-extension/` フォルダを読み込みます。
3. 拡張機能ポップアップ（`Elastic Morning Brief - Slack Reader (Deprecated)`）で **GAS Web App URL** を設定して保存・実行します。
