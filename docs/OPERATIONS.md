# 運用・セットアップ手順

公開リポジトリなので、キー・トークンは**コード・ログ・サンプル設定に書かない**。本番の Worker は `wrangler secret`、GitHub Actions は Secrets だけで扱う。

## 1. Cloudflare のリソースを作る（最初の 1 回）

```sh
npm ci
npx wrangler login
npx wrangler d1 create oktier            # → database_id を GitHub の Secrets に入れる
npx wrangler kv namespace create oktier  # → id を GitHub の Secrets に入れる
npx wrangler queues create oktier-jobs   # Worker で巡回に戻すときのため（ふだんは使わない）
```

## 2. API のアプリ登録

| サービス | 取るもの | 注意 |
|---|---|---|
| Yahoo!デベロッパーネットワーク | Client ID（アプリケーション ID） | 必須。これだけでも動く |
| Keepa | API キー | Amazon の価格と過去 120 日の履歴。20 トークン/分のプランで足りる |
| OpenAI | API キー | 商品の短い名前・タグ・説明・新旧モデル判定。モデルは `wrangler.toml` の `OPENAI_MODEL` |
| 楽天ウェブサービス | アプリ ID、アクセスキー | 任意（無ければ Yahoo! だけで探索・比較する）。「WebサイトURL」に公開 URL を入れる（Referer をこの URL で送る） |

## 3. GitHub の設定（Settings → Secrets and variables → Actions）

名前だけを書く。値は Secrets / Variables の画面にだけ入れる。

| 種類 | 名前 | 使う所 |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | デプロイ、巡回（D1・KV の読み書き） |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | デプロイ、巡回 |
| Secret | `YAHOO_CLIENT_ID` | 巡回 |
| Secret | `KEEPA_API_KEY` | 巡回（任意） |
| Secret | `OPENAI_API_KEY` | 巡回 |
| Secret | `RAKUTEN_APP_ID`、`RAKUTEN_ACCESS_KEY` | 巡回（任意） |
| Secret | `ADMIN_TOKEN` | Worker の管理 API（長いランダム文字列） |
| Secret | `VOTE_SALT` | 投票者 ID のハッシュ（長いランダム文字列） |
| Secret | `D1_DATABASE_ID`、`KV_NAMESPACE_ID` | デプロイ、巡回（ログでは *** になる） |
| Variable | `SITE_URL` | 任意（既定は `wrangler.toml` の値） |

Cloudflare の API トークンに要る権限：Workers Scripts・D1・Workers KV Storage・Queues の編集、公開ドメインのゾーンの Workers Routes と DNS の編集。

## 4. ワークフロー

| ファイル | いつ | 何をする |
|---|---|---|
| `ci.yml` | PR・main への push | 型チェック、テスト、Worker の組み立て確認 |
| `deploy.yml` | main への push・手動 | テスト → D1 マイグレーション → デプロイ → Worker にシークレットを渡す |
| `deploy-games.yml` | main への push・手動 | ゲーム版のデプロイ |
| `auto-merge.yml` | PR の CI 成功・10 分ごと・ドラフト解除・ラベル外し | 条件を満たす PR をマージし、`deploy.yml` と `deploy-games.yml` を起動する（下の 5） |
| `crawl.yml` | 1 時間ごと（毎時 17 分）・手動 | 巡回と Tier の組み立て（下の「巡回」） |
| `crawl-games.yml` | 1 時間ごと（ふだんは `crawl.yml` が :47 ごろに起動。予備で毎時 37 分）・手動 | ゲーム版（Steam）の巡回と組み立て |
| `admin.yml` | 手動 | Worker の管理 API（Tier の組み立て、セールの手動登録） |
| `e2e-live.yml` | 手動 | 実キーでローカルの Worker と D1 を使って一通り動かす（本番には書かない） |
| `keepa-probe.yml` | 手動 | Keepa の応答の確認 |

## 5. 変更の入れ方（PR とマージ）

main は保護してあります（リポジトリの Rulesets「main」）。

- main には PR からしか入れない。直接の push、強制 push、ブランチの削除はできない
- PR は CI の `test`（型チェック・テスト・組み立て確認）が通らないとマージできない。人の承認は必須にしない（0 人）
- 自動マージを使える。PR に自動マージを付けておくと、`test` が通った時点で入り、そのまま `deploy.yml` で本番に出る
- `auto-merge.yml` が、`test` が通った PR を GitHub 自身でマージし、本体とゲーム版のデプロイを起こす（2026-12-14 から。エージェントは PR を開くだけ）。対象は、このリポ内のブランチから Hitsuki-Ban が開いた、ドラフトでなく `hold` ラベルのない PR。毎時 :44〜:52 は見送って次の見回りで拾う
  - マージさせたくない PR（案・試し・確認待ち）は `hold` ラベルを付けるか、ドラフトで開く
  - 本体に影響する共有コードの変更も、テスト環境で確かめてから普通に開く（2026-12-21 から本番前の OK は取らない。入ったら報告する。問題が出たら revert の PR で戻す）
  - `.github/workflows` を変える PR は Actions のトークンではマージできないので、人かエージェントがマージする
- マージしたブランチは自動で消える

進め方：

1. ブランチを切って PR を出す。数字（Tier の分布など）や巡回・D1 の書き込み・AI トークンに響く変更は、PR に前後の数字と見積もりを書く
2. 大きな変更は小さな PR に分ける
3. 戻すときは revert の PR を出す（これも CI → 自動デプロイ）
4. 切り替えスイッチはリポジトリ変数ではなく `wrangler.toml` の `[vars]` かコードに置き、PR で切り替え・戻しができるようにする

検証やプレビューのデプロイは workers.dev ではなく、すべて `<名前>.test.hitsuki.space` のサブドメインに置く（2026-12-14 から）。

人の判断が要るもの（PR だけで進めない）：お金のかかる契約や上限の変更、新しい API キーやシークレットの登録、新しいサイトやドメインの公開、リポジトリの設定・権限・保護ルールの変更、本番データの大きな削除。

## 巡回（`crawl.yml` → `src/node/crawl.ts`）

Worker と同じ `src/pipeline.ts` を Node で動かす。

1. 本番 D1 から必要な行（商品・解決済みコード・状態・直近のランキングやセールの手がかり）を Cloudflare の API で読み、メモリ上の SQLite（`node:sqlite`）に置く。
2. 探索 → 解決 → 価格更新（Yahoo!・Keepa）を、時間切れ（`CRAWL_MINUTES`、既定 45 分）まで処理する。10 分ごとに、変わった行だけを本番 D1 に書き戻す（途中で止まっても進んだ分は残る）。
3. Tier を組み立て、AI 補足を足して組み立て直し、`tiers` と `sale` を KV に置く。

手動実行の `mode`：

- `crawl`：ふだんの巡回
- `build`：組み立てだけ（外部 API は OpenAI だけ）
- `preview`：組み立てだけ（外部 API・AI は呼ばない）。D1 には書かず、一覧を KV の `tiers:preview` にだけ置く。ブランチで動かし、テスト環境（`<名前>.test.hitsuki.space` の Worker が `tiers:preview` を返す）で見た目を確かめる
- `dry`：実キーで巡回するが、本番の D1・KV には書かない（確認用）
- `probe`：D1・KV の読み書きの通り道だけ確かめる（外部 API は呼ばず、本番の行も変えない）

上限（`crawl.yml` の `CRAWL_*`）：1 回に価格更新 450 件・探索 6 ジャンル×2 語・目玉枠 20 件・Yahoo! 600 回・AI 補足 30 件。最後に「外部 API」の行に、Yahoo! の呼び出し数・429 の数・止めたか、Keepa の呼び出し数・使ったトークン・残り・Deals の件数を出す（キーは出さない）。D1 の書き込みは `crawl_state` の `d1_writes` に UTC の日ごとに数え、`D1_WRITES_PER_DAY`（85,000 行）に近づいたら巡回を止めて組み立てだけ行う。Keepa はトークンの残りが `KEEPA_RESERVE` を切ったら呼ばない（Yahoo! だけで続ける）。Amazon に無かった JAN は `KEEPA_MISS_DAYS`（7 日）呼ばない。

Worker で巡回に戻すとき（Workers Paid にした場合など）は、`wrangler.toml` の `CRAWL_IN_WORKER` を `"true"` にして `crons` を戻す。Queue の設定とコードは残してある。

## 巡回の起動（GitHub の定期実行が動かないときの代わり）

`crawl.yml` の `schedule` が動かないときのために、Worker の cron（毎時 47 分）が GitHub の API で `crawl.yml` を起動する（`src/dispatch.ts`）。
巡回が動いている・待っている・45 分以内に始まっているときは起動しない（手動の起動・GitHub の定期実行と重ならない。`crawl.yml` の `concurrency` でも 1 本ずつになる）。
トークンが無ければ何もしない。

トークンの作り方（Hitsuki さんが行う。トークンはチャットやコード・Issue に貼らない）:

1. GitHub → 右上のアイコン → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token
2. Token name: `oktier-crawl-dispatch`、Expiration: **90 日**（期限が来たら同じ手順で作り直して入れ替える）
3. Resource owner: **Hitsuki-Ban**、Repository access: **Only select repositories** → `oktier` だけ
4. Permissions → Repository permissions → **Actions: Read and write**（ほかは触らない。Metadata: Read-only は自動で付く）
5. Generate token → 表示された値をコピー
6. Cloudflare に入れる（どちらか）:
   - ダッシュボード：Workers & Pages → `oktier` → Settings → Variables and Secrets → Add → Type **Secret**、Name `GH_DISPATCH_TOKEN`、Value に貼る → Deploy
   - 手元の端末：`npx wrangler secret put GH_DISPATCH_TOKEN`（聞かれたら貼る）
7. 確かめる：Workers & Pages → `oktier` → Logs に、毎時 47 分の `cron 47 * * * *: 巡回を起動した`（または「起動しない：…」）が出る

止めるとき：Cloudflare の `GH_DISPATCH_TOKEN` を消す（または GitHub でトークンを Revoke する）。

## セール期間を手で直す

自動判定（出品に付いているセール期間・ポイント倍率の期間、値下がり指数）が外れたときは、`admin.yml` を `action=sale` で実行する（名前・開始・終了を ISO 8601 で入れる）。手動登録は自動判定より優先され、巡回が上書きすることはない。

管理 API を直接呼ぶときは、`ADMIN_TOKEN` を手元の環境変数から渡し、コマンド履歴に残さない。

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"BLACK FRIDAY","start":"2026-11-27T00:00:00+09:00","end":"2026-12-07T23:59:00+09:00"}' \
  "$SITE_URL/api/admin/sale"
```

サイトのモード（待機・アクティブ・アーカイブ）は、ここで登録したセールの日程から決まる。次のセールの日程が分かったら、ここで登録しておけば、終了時点の順位の保存とアーカイブへの切り替えは自動で行われる（`FINAL_AT` は要らない）。表示がおかしいときの一時的な固定は `POST /api/admin/mode`（`{"mode":"waiting"}` など、戻すときは `{"mode":"auto"}`）。

## ローカル開発

```sh
npm ci
cp .dev.vars.example .dev.vars        # 値を入れる（git 管理外）
npm run db:migrate:local
npm run dev                           # http://localhost:8787
```

キーなしでパイプライン全体を試すときは、偽 API（`node scripts/mock-apis.mjs`、:8788）を立てて `.dev.vars` の URL をそこへ向ける（`scripts/mock-apis.mjs` 参照）。

- `npm test`：スコアリング・セール判定・API 応答の読み取り・Node の巡回（D1 の代わりと書き戻し）の単体テスト
- `npm run typecheck`
- `npm run demo:build`：`src/demo.json`（デモデータ）を作り直す

## 表示について

- 価格・ポイントは更新時点のもの。ポイントは通常会員の付与分、送料は不明なとき見込み額（`SHIPPING_ESTIMATE`）。
- 楽天・Yahoo! のクレジット表記をフッターに出している（各 API の利用条件）。
