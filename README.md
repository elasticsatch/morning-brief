# Morning Brief (Claude 非依存 / Gemini API + GAS + Slack User Token App)

Claude のクレジット・コネクタを一切使わず、**Google Apps Script (GAS) ＋ Gemini API Key ＋ Slack User Token App** だけで Morning Brief の作成・蓄積・Gmail 自動既読アーカイブを完結させる構成です。各自が自分の GAS プロジェクトにデプロイし、個人・チーム・顧客固有の設定を外出し設定ファイルで自由にカスタマイズして動かす前提の設計になっています。

※Slack App はワークスペース許可制のため、承認が降りない場合のフォールバックとして従来の Chrome 拡張機能方式も **非推奨（Deprecated）** 扱いで残しています。

- **外部設定テンプレート**: [gas/Config.example.gs](./gas/Config.example.gs)（`gas/Config.local.gs` にコピーして編集・`.gitignore` 対象）
- **Slack App マニフェスト**: [slack-app/manifest.yaml](./slack-app/manifest.yaml)

---

## 外部設定ファイル（`Config.local.gs`）の構成

顧客名・社内チャネル・Google Doc / Drive ID などの固有設定はすべて [gas/Config.example.gs](./gas/Config.example.gs) の `USER_CONFIG` スキーマへ外出ししています。`gas/Config.local.gs`（`.gitignore` 対象）にコピーして編集することで、`Code.gs` に手を入れず安全にカスタマイズできます。

| セクションキー | 対象ブリーフセクション | 主な設定項目 |
|---|---|---|
| `general` | 基本・出力 | 署名（`authorLine`）、ペルソナ、`frameworkDocId`、`briefFolderId`、配信設定 |
| `scheduleToday` | **今日の予定** | カレンダー有効化、対象 `calendarId`、辞退予定の除外 |
| `team` | **チーム** | チーム Slack チャネル、Gmail クエリ、除外件名パターン、自動アーカイブ |
| `product` | **プロダクト** | リリース／開発系 Slack チャネル、録画トランスクリプト検索（EAH 等）、フォーラム系 Gmail、プロダクト Web フィード |
| `webUpdates` | **Web 更新** | 任意の RSS / RDF フィード一覧（追加・削除すると Doc・HTML メールの小見出しへ自動反映） |
| `customers` | **顧客** | 顧客 Slack プレフィックス／個別チャネル、自動アーカイブから保護する顧客ドメイン、顧客 Web フィード・検索ヒント |
| `domains` | **領域別** | 優先順位、業界動向 Slack チャネル、外部セキュリティ RSS / RDF、日次 Google Search Grounding トピック |
| `slackAdvanced` | Slack 詳細 | プライベートチャネル取得 ON/OFF、任意のワークスペース ID・チャネル ID キャッシュ初期値 |

※API キーやトークン（`GEMINI_API_KEY`, `SLACK_USER_TOKEN`, `WEBHOOK_TOKEN`）は `Config.local.gs` にも書かず、必ず GAS の **スクリプト プロパティ** に登録してください。

---

## 全体の動き

1. **Google Apps Script + Gemini API + Slack Web API（平日 07:00 JST 定時トリガー）**
   - 正本フレームワーク Google Doc を毎回読み込み、以下をクラウド側で一括収集します（早朝に Mac を閉じていても完結します）。
     - **Slack（主系: User Token 方式）**: スクリプトプロパティ `SLACK_USER_TOKEN`（`xoxp-...`）を使い、認証ユーザー本人が Slack 上で閲覧できるチャネルの範囲に限定して `USER_CONFIG` で指定したチーム・プロダクト・顧客・領域別チャネルの新着投稿とアクティブスレッドを直接取得します。
     - **Calendar**（当日予定のみ）・**Gmail**（長いスレッド全文）・**Drive**（録画 `.transcript.vtt`）・**Web／RSS**（`webUpdates`・`product.web`・`customers.web`・`domains.feeds` ＋日次 Google Search Grounding 補完）。
   - 収集データを **Gemini (`gemini-2.5-pro`)** で構造化要約し、**`Morning Brief YYYY-MM-DD`** を出力先 Drive フォルダへ生成するとともに、同じ内容を **HTML メール（全文＋ Google Docs リンク付き）として自分宛に自動配信**します。
   - 前日以前の Morning Brief メールおよび処理済みの定型配信・Forums メールは自動で既読化＆アーカイブされ、`customers.gmail.protectedDomains` に登録した顧客・官公庁ドメイン、スター付き、個人宛直接メールは自動保護されます。
2. **Slack 取得フォールバック（非推奨: Chrome 拡張機能）**
   - `SLACK_USER_TOKEN` が未設定またはエラーになった場合のみ、Drive 上の `slack-raw-YYYY-MM-DD.json`（旧 Chrome 拡張機能が送信するファイル）を参照します。

---

## セットアップ手順（推奨: Slack User Token 方式）

### 1. Slack User Token App の作成・承認申請
1. [Slack API: Your Apps](https://api.slack.com/apps) を開き、**「Create New App」→「From a manifest」** を選択します。
2. 対象ワークスペースを選択し、[slack-app/manifest.yaml](./slack-app/manifest.yaml) の内容をそのまま貼り付けて作成します。
   - 読み取り専用の最小 User Scopes のみを要求します（書き込み・DM・ワークスペース全体検索の権限なし）。
     - 必須スコープ: `channels:read`, `channels:history`, `users:read`
     - 任意スコープ（`user_optional`）: `groups:read`, `groups:history`（管理者がプライベートチャネル読み取りを許可しない場合は、パブリックチャネルのみでも承認・動作可能です。GAS 側は `x-oauth-scopes` を見て自動縮退します）
   - **重要**: `token_rotation_enabled: false` のまま変更しないでください（一度有効にすると元に戻せず、12 時間ごとの更新サーバーが必要になります）。
3. **「Install App」** からワークスペースへのインストール（許可制ワークスペースの場合は管理者への承認申請）を行います。
4. 承認・インストール完了後、表示される **User OAuth Token (`xoxp-...`)** をコピーします。

### 2. 個人設定ファイルの作成（ローカル・Git 管理外）
1. [gas/Config.example.gs](./gas/Config.example.gs) を `gas/Config.local.gs` にコピーします（`.gitignore` により Git には含まれません）。
2. `gas/Config.local.gs` 内の `general.frameworkDocId`、`general.briefFolderId`、および各セクション（`scheduleToday` / `team` / `product` / `webUpdates` / `customers` / `domains`）を自分の業務に合わせて編集します。

### 3. Google Apps Script (GAS) の設置（各自デプロイ）
1. Google アカウントで [https://script.google.com/](https://script.google.com/) を開き、**「新しいプロジェクト」** を作成します（名前例：`morning-brief`）。
2. 左側の **「プロジェクトの設定（歯車アイコン）」** を開き：
   - **「「appsscript.json」マニフェスト ファイルをエディタで表示する」** にチェックを入れます。
   - 画面下の **「スクリプト プロパティ」** で **「スクリプト プロパティを追加」** を押し、以下を登録して保存します：
     - **必須**: `GEMINI_API_KEY` ／ `<お持ちの Gemini API Key>`
     - **推奨（Slack 直接取得）**: `SLACK_USER_TOKEN` ／ `<手順 1 で取得した xoxp-...>`
     - （任意）`FRAMEWORK_DOC_ID` / `BRIEF_FOLDER_ID` / `GEMINI_MODEL` / `SLACK_ALLOW_PRIVATE_CHANNELS` / `ENABLE_GMAIL_AUTO_ARCHIVE` 等（`Config.local.gs` より優先して上書きしたい場合のみ設定）
3. 左側の **「エディタ（`<>` アイコン）」** に戻り：
   - `appsscript.json` の中身を [gas/appsscript.json](./gas/appsscript.json) の内容で置き換えます。
   - `コード.gs`（`Code.gs`）の中身を [gas/Code.gs](./gas/Code.gs) の内容で置き換えます。
   - ファイル追加（`+` →「スクリプト」）で `Config.gs` を作成し、手順 2 で作成した `gas/Config.local.gs` の内容を貼り付けて保存（`Cmd+S`）します。
4. 上部バーの関数選択プルダウンで **`testSlackUserToken`** を選んで **「実行」** を押し、初回 OAuth 権限を承認します。
   - 実行ログに `ok: true`、認証済み `userId`、`grantedScopes`、`totalMessages` が出れば Slack User Token 連携は開通完了です。
5. 続けて **`testRunMorningBrief`** を選んで **「実行」** を押し、出力先フォルダに当日の `Morning Brief YYYY-MM-DD` が Slack 込みで生成されることを確認します。
6. 続けて **`installDailyWeekdayTrigger`** を選んで **「実行」** を押します（平日朝 07:00 JST の自動実行トリガーが登録されます）。

※User Token 方式のみを使う場合、GAS の「ウェブアプリとしてデプロイ」および Chrome 拡張機能の導入は不要です。すでに旧 Chrome 拡張機能を入れている場合は、二重実行を避けるため拡張機能の自動実行を OFF にするか無効化してください。

---

## 非推奨（Deprecated）フォールバック: Chrome 拡張機能方式

> **非推奨**: Slack App の管理者承認が降りない・保留中の場合に限り利用するフォールバック方式です。`SLACK_USER_TOKEN` が利用できるようになり次第、上記の User Token 方式へ移行してください。

1. GAS プロジェクトで右上の **「デプロイ」→「新しいデプロイ」** を押し、種類：**「ウェブアプリ」**、次のユーザーとして実行：**「自分」**、アクセスできるユーザー：**「自分のみ」** でデプロイして `/exec` URL をコピーします（スクリプトプロパティの `SLACK_USER_TOKEN` は未設定のままにします）。
   - コード更新時は **「デプロイ」→「デプロイを管理」→ 鉛筆アイコン → バージョン：「新バージョン」→「デプロイ」** で同じ `/exec` URL のまま反映できます。
2. Chrome で `chrome://extensions` を開き、**「デベロッパー モード」** を ON にして **「パッケージ化されていない拡張機能を読み込む」** から `chrome-extension/` フォルダを選択します。
3. 拡張機能ポップアップ（`Elastic Morning Brief - Slack Reader (Deprecated)`）を開き、**GAS Web App URL** を設定して **「設定を保存」** → **「今すぐ収集＆ブリーフ作成」** を押します。
   - 平日 06:45 JST（または Mac スリープ復帰直後）にバックグラウンドタブから Slack 新着を収集して GAS Web App に POST し、`slack-raw-YYYY-MM-DD.json` を保存・同日の Doc を上書き追補します。
