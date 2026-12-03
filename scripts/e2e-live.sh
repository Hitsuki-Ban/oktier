#!/usr/bin/env bash
# 実キーで「巡回 → 価格取得 → Tier 組み立て → AI 補足 → 表示 JSON」を、公開しないローカル環境（wrangler dev ＋ローカル D1）で一通り動かす。
# GitHub Actions の手動実行用。キーは .dev.vars（実行環境の一時ファイル）にだけ書き、出力しない。
set -euo pipefail
umask 077
ADMIN=$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")
{
  echo "YAHOO_CLIENT_ID=${YAHOO_CLIENT_ID:-}"
  echo "OPENAI_API_KEY=${OPENAI_API_KEY:-}"
  echo "KEEPA_API_KEY=${KEEPA_API_KEY:-}"
  echo "RAKUTEN_APP_ID=${RAKUTEN_APP_ID:-}"
  echo "RAKUTEN_ACCESS_KEY=${RAKUTEN_ACCESS_KEY:-}"
  echo "ADMIN_TOKEN=$ADMIN"
  echo "VOTE_SALT=$ADMIN"
  echo "DISCOVER_GENRES_PER_RUN=${GENRES:-5}"   # Keepa の消費を抑える（1 候補 1 トークン）
  echo "ENRICH_PER_RUN=${ENRICH:-20}"
} > .dev.vars
npx wrangler d1 migrations apply oktier --local > /dev/null
npx wrangler dev --port 8787 > dev.log 2>&1 &
for i in $(seq 1 60); do curl -sf localhost:8787/api/health > /dev/null && break; sleep 2; done
post() { curl -sf -X POST -H "Authorization: Bearer $ADMIN" "localhost:8787/api/admin/$1"; echo; }
q() { npx wrangler d1 execute oktier --local --json --command "$1" 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s)[0].results;console.log(JSON.stringify(r))})"; }

echo "== 巡回"; post crawl
prev=-1
for i in $(seq 1 40); do   # 解決・価格取得が落ち着くまで待つ（最大 10 分）
  sleep 15
  n=$(q "SELECT COUNT(*) AS n FROM offers_daily" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d)[0].n))")
  echo "  価格の行数: $n"
  [ "$n" = "$prev" ] && [ "$n" != "0" ] && break
  prev=$n
done
echo "== Tier 組み立て（1 回目）"; post build
for i in $(seq 1 16); do   # AI 補足（enrich）のジョブを待つ（最大 4 分）
  sleep 15
  a=$(q "SELECT COUNT(*) AS n FROM products WHERE ai IS NOT NULL" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d)[0].n))")
  echo "  AI 補足済み: $a"
  [ "$a" -ge "${ENRICH:-20}" ] && break
done
echo "== Tier 組み立て（2 回目：AI の名前・説明入り）"; post build
curl -sf localhost:8787/api/tiers > tiers.json
echo "== D1 の集計"
q "SELECT (SELECT COUNT(*) FROM products) AS products, (SELECT COUNT(*) FROM source_codes WHERE product_id IS NULL) AS unresolved, (SELECT COUNT(*) FROM products WHERE ai IS NOT NULL) AS ai, (SELECT COUNT(DISTINCT product_id) FROM offers_daily WHERE seller='a') AS on_amazon"
q "SELECT origin, start_at, end_at, SUM(n) AS n FROM sale_signals GROUP BY origin, start_at, end_at ORDER BY n DESC LIMIT 5"
q "SELECT name, origin, start_at, end_at, source FROM sale_events"
q "SELECT value FROM crawl_state WHERE key = 'keepa_tokens'"
echo "== 警告・エラー（件数と先頭。外部 API のエラーはアプリ側で伏せ字済み）"
grep -ciE "warn|error|失敗|exceeded" dev.log || true
grep -iE "warn|error|失敗|exceeded" dev.log | grep -v "punycode" | head -15 || true
node scripts/summarize-tiers.mjs tiers.json
# 画面の確認用に、表示 JSON をそのままログに出す（商品の公開情報だけで、キーは入っていない）
echo "TIERS_JSON_BEGIN"; cat tiers.json; echo; echo "TIERS_JSON_END"
kill %1 || true
rm -f .dev.vars
