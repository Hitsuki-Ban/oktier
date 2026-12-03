# お買い得TIER

セールで**本当に安くなった物だけ**を Tier（S / A / B / C / TRAP）で見せる、スマホ優先の 1 ページツール。
通販サイトの「◯%OFF」表示は信用せず、**過去の価格**と**他店の相場**で判定する。

- 日本の複数ショップ横断（楽天市場・Yahoo!ショッピング。Amazon は Keepa をつなげば入る）
- 目的なしで「セールで買うべき物」を発見（全ジャンルのランキングを巡回し、ジャンルが偏らないよう並べる）
- 1 回の JSON 取得で一気に表示。画面の文字は最小限

キーがまだ無い状態でも、デプロイするとデモデータ（架空の商品）で画面が出る。

## 仕組み

```
Cron（3時間ごと） ─▶ Queue に「探索・更新」ジョブを積む
                      │ 1 件ずつ別の Worker 実行で処理（無料枠の CPU 10ms／外部 50 件の制限に収める）
                      ▼
       楽天ランキング → Yahoo! で JAN を解決 → 楽天・Yahoo!（・Keepa）で同じ JAN の出品を集める
                      ▼
       D1：ショップ別の日次価格、商品ごとの価格履歴、セール期間の手がかり
                      ▼
Cron（取得の 50 分後） ─▶ セール期間の判定 → スコア → Tier → KV の tiers.json
                      ▼
       フロント（Workers の静的アセット）が /api/tiers を 1 回取って描く
```

スコア・Tier・TRAP・セール期間判定の中核（`src/engine/`）は、ショップ固有のデータ取得（`src/domains/shopping/`）から切り離してある。ゲームセールなどの姉妹ツールは、データ取得のドメインを足すだけで同じ基盤に乗る。詳しくは [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## セットアップ

### 1. Cloudflare のリソースを作る（最初の 1 回）

```sh
npm ci
npx wrangler login
npx wrangler d1 create oktier          # → database_id を控える
npx wrangler kv namespace create oktier  # → id を控える
npx wrangler queues create oktier-jobs
```

### 2. API のアプリ登録

| サービス | 取るもの | 注意 |
|---|---|---|
| 楽天ウェブサービス | アプリ ID、アクセスキー | 任意（無ければ Yahoo! だけで探索・比較する）。2026 年の新方式で登録する。「WebサイトURL」に `https://oktier.hitsuki.space` を入れる（Referer をこの URL で送る） |
| Yahoo!デベロッパーネットワーク | Client ID（アプリケーション ID） | 必須。これだけでも動く |
| OpenAI | API キー | 商品の短い名前・タグ・説明・新旧モデル判定に使う。モデルは `wrangler.toml` の `OPENAI_MODEL` |
| Keepa（任意） | API キー（Secret 名 `KEEPA_API_KEY`） | 入れると Amazon の価格と過去 120 日の履歴が加わり、追跡初日から普段価格・TRAP を判定できる。20 トークン/分のプランで足りる（1 日 約 2,600 トークン） |

### 3. GitHub の設定（Settings → Secrets and variables → Actions）

公開リポジトリなので、キーは**コード・ログ・サンプル設定に書かない**。必ず Secrets に入れる。

- **Secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`RAKUTEN_APP_ID`、`RAKUTEN_ACCESS_KEY`、`YAHOO_CLIENT_ID`、`OPENAI_API_KEY`、`ADMIN_TOKEN`（長いランダム文字列）、`VOTE_SALT`（長いランダム文字列）、任意で `KEEPA_API_KEY`
- **Variables**：`D1_DATABASE_ID`、`KV_NAMESPACE_ID`（`SITE_URL` は `wrangler.toml` の `https://oktier.hitsuki.space` を使うので不要。変えるときだけ入れる）

Cloudflare の API トークンに要る権限：Workers Scripts（編集）、D1（編集）、Workers KV Storage（編集）、Queues（編集）、さらにカスタムドメイン用にゾーン `hitsuki.space` の Workers Routes（編集）と DNS（編集）。

公開 URL は `https://oktier.hitsuki.space`（Workers のカスタムドメイン）。初回デプロイで Cloudflare が DNS レコードと証明書を作る。

`main` に入ると `.github/workflows/deploy.yml` が、テスト → D1 マイグレーション → デプロイ → シークレット設定 を行う。

### 4. 最初のデータを入れる

cron を待たずに始めるときは、管理 API を叩く（`ADMIN_TOKEN` は手元の環境変数から渡し、コマンド履歴に残さない）。

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" "$SITE_URL/api/admin/crawl"   # 探索・更新を積む
# 数分待つ
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" "$SITE_URL/api/admin/build"   # Tier を組み立てる
```

### セール期間を手で直す

自動判定（出品に付いているセール期間・ポイント倍率の期間、値下がり指数）が外れたときは手で登録できる。手動登録は自動判定より優先される。

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"BLACK FRIDAY","start":"2026-11-27T00:00:00+09:00","end":"2026-12-07T23:59:00+09:00"}' \
  "$SITE_URL/api/admin/sale"
```

## ローカル開発

```sh
npm ci
cp .dev.vars.example .dev.vars        # 値を入れる（git 管理外）
npm run db:migrate:local
npm run dev                           # http://localhost:8787
```

キーなしでパイプライン全体を試すときは、偽 API を立てて `.dev.vars` の URL をそこへ向ける。

```sh
node scripts/mock-apis.mjs            # :8788
# .dev.vars に RAKUTEN_SEARCH_URL=http://localhost:8788/rakuten/search などを書く（scripts/mock-apis.mjs 参照）
```

- `npm test`：スコアリング・セール判定・API 応答の読み取りの単体テスト
- `npm run typecheck`
- `npm run demo:build`：`src/demo.json`（デモデータ）を作り直す

## 表示について

- 価格・ポイントは更新時点のもの。ポイントは通常会員の付与分、送料は不明なとき見込み額（`SHIPPING_ESTIMATE`）。
- 楽天・Yahoo! のクレジット表記をフッターに出している（各 API の利用条件）。
