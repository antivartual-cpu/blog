# AntiVirtual CMS

管理画面: <https://antivirtual-dev.github.io/blog/admin/>

- 画面は `admin/`（静的ファイル、GitHub Pages で配信）
- 認証とすべての書き込みは `cloudflare/worker.js`（Cloudflare Workers）
- 記事は従来どおりリポジトリの Markdown（`_posts/`, `_drafts/`, `_scheduled/`）

## 初回セットアップ（所有者が一度だけ行う）

### 1. Cloudflare

無料の Workers プランで動きます。

1. ダッシュボードの **Workers & Pages** で `workers.dev` サブドメインを有効にする。
2. Worker の URL は `https://antivirtual-cms-api.<サブドメイン>.workers.dev` になります。
3. **My Profile → API Tokens** で「Edit Cloudflare Workers」テンプレートのトークンを作る。
4. アカウント ID を控える。

### 2. GitHub App

**Settings → Developer settings → GitHub Apps → New GitHub App**
（OAuth App ではなく GitHub App を使うと、権限をこのリポジトリだけに絞れます。）

| 項目 | 値 |
|---|---|
| Homepage URL | `https://antivirtual-dev.github.io/blog/` |
| Callback URL | `https://antivirtual-cms-api.<サブドメイン>.workers.dev/auth/callback` |
| Expire user authorization tokens | 有効（既定） |
| Request user authorization during installation | 無効 |
| Webhook → Active | 無効 |
| Repository permissions → Contents | Read and write |
| Repository permissions → Actions | Read-only（画面にデプロイ結果を出すため） |
| Where can this GitHub App be installed | Only on this account |

作成後に **Generate a new client secret** を実行し、**Install App** で `blog` リポジトリだけにインストールします。

### 3. リポジトリの設定

`blog` → **Settings → Secrets and variables → Actions**

| 種類 | 名前 | 値 |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | 手順1のトークン |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | アカウント ID |
| Secret | `CMS_GITHUB_CLIENT_ID` | GitHub App の Client ID |
| Secret | `CMS_GITHUB_CLIENT_SECRET` | GitHub App の Client secret |
| Variable | `CMS_WORKER_URL` | `https://antivirtual-cms-api.<サブドメイン>.workers.dev` |

### 4. デプロイ

**Actions** で次の2つを **Run workflow** します。

1. **Deploy CMS Worker**（セッション鍵は自動生成されます）
2. **Publish scheduled articles**（管理画面に Worker の URL を反映します）

## セキュリティ

- Client secret は Worker の中だけにあります。
- ブラウザが持つのは暗号化されたセッション（最長8時間、タブの `sessionStorage`）だけで、GitHub のトークンは読めません。
- 認証は Cookie ではなく `Authorization` ヘッダーで送るため、他サイトからの操作（CSRF）はできません。加えて `Origin` を検証します。
- 利用できるのは `wrangler.toml` の `OWNER_ID` のアカウントだけです（ユーザー名ではなく数値 ID）。
- ログアウトすると GitHub のトークンを失効させます。
- GitHub Pages は HTTP ヘッダーを追加できないため、管理画面の CSP は `<meta>` で指定しています（`frame-ancestors` の代わりにスクリプトで埋め込みを拒否）。

## 知っておくこと

- **このリポジトリは公開設定です。** 下書き・予約記事はサイトには出ませんが、GitHub 上では誰でも読めます。
- アップロードした画像は、記事が下書きでもすぐに公開されます。記事を削除しても画像ファイルと Git の履歴は残ります。
- 画像は `assets/images/uploads/` に保存します（長辺1600px・WebP に縮小、2MBまで）。
- 予約公開は15分間隔の GitHub Actions が行うため、多少遅れます。公開リポジトリは60日間更新がないと、定期実行が自動で停止します。
- 本文の `{{` と `{%` は `{% raw %}` … `{% endraw %}` で囲む必要があります。
- 編集画面は左が本文（Markdown）の入力欄、右がプレビューです。画面の幅が狭いとき（800px以下）はタブで切り替えます。
- プレビューは `marked` で描画するため、本番の kramdown と細部が異なる場合があります。

## 開発とテスト

```sh
npm ci
npm test              # 予約公開・認証・API
npm run test:e2e      # ブラウザ操作（Chrome が必要）
node tests/e2e/jekyll-output.mjs   # bundle install 済みの環境で
```
