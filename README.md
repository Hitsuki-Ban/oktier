<h1><picture><source media="(prefers-color-scheme: dark)" srcset="public/brand/header-dark.svg"><img src="public/brand/header-light.svg" alt="買いアリRANKING" width="360"></picture></h1>

買いアリRANKING（旧名 お買い得TIER）。ロゴ・アイコンの素材は public/brand/ にあります。

[![CI](https://github.com/Hitsuki-Ban/oktier/actions/workflows/ci.yml/badge.svg)](https://github.com/Hitsuki-Ban/oktier/actions/workflows/ci.yml)
[![Deploy](https://github.com/Hitsuki-Ban/oktier/actions/workflows/deploy.yml/badge.svg)](https://github.com/Hitsuki-Ban/oktier/actions/workflows/deploy.yml)
[![Crawl](https://github.com/Hitsuki-Ban/oktier/actions/workflows/crawl.yml/badge.svg)](https://github.com/Hitsuki-Ban/oktier/actions/workflows/crawl.yml)

**https://oktier.hitsuki.space**

セールで**本当に安くなった物だけ**を Tier（S / A / B / C / TRAP）で見せる、スマホ向けの 1 ページツール。
ショップの「◯%OFF」表示は信用せず、**過去の価格**と**他店の相場**で判定する。値上げしてから割り引く「見せかけセール」は TRAP に分ける。

ページ上部に、いまのモード（セール中は「アクティブ」、セール前は「待機中」、終了後は「アーカイブ」）とセールのカウントダウンを出す。

データ源：Yahoo!ショッピング（商品の探索・価格）、Keepa（Amazon の価格と履歴）、OpenAI（商品の短い名前・説明・新旧モデル判定）。

## 仕組み

```
GitHub Actions（1 時間ごと）
  探索 → 価格の取得（Yahoo!・Keepa）→ スコア・Tier → AI 補足
        │ 変わった行と tiers.json を書き込む
        ▼
Cloudflare D1（価格履歴など）／ KV（tiers.json）
        │
        ▼
Cloudflare Worker：ページと /api/tiers の配信、投票、セールのカウントダウン
```

- 判定の中核（`src/engine/`）はショップ固有の取得（`src/domains/shopping/`）から切り離してある。
- 巡回は Worker と同じ `src/pipeline.ts` を Node で動かす（`src/node/crawl.ts`）。Cloudflare は無料枠の範囲で動かしている。

## 設定

キー・トークンは GitHub Actions の Secrets と `wrangler secret` だけで扱い、コード・ログ・設定例には書かない。

- **Secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`YAHOO_CLIENT_ID`、`KEEPA_API_KEY`、`OPENAI_API_KEY`、`ADMIN_TOKEN`、`VOTE_SALT`、（任意）`RAKUTEN_APP_ID`、`RAKUTEN_ACCESS_KEY`、`D1_DATABASE_ID`、`KV_NAMESPACE_ID`
- **Variables**：（任意）`SITE_URL`

## ドキュメント

- [docs/OPERATIONS.md](docs/OPERATIONS.md)：セットアップ、ワークフロー、巡回の上限、セールの手動登録、ローカル開発
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：層の分け方、データ源、セール判定、スコア、無料枠の見積もり、調査メモ
