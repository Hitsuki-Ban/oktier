// GitHub Actions で 1 時間ごとに動かす巡回。Worker の pipeline.ts をそのまま Node で動かす。
//  1. 本番 D1 の必要な行を読み、メモリ上の SQLite に置く
//  2. 探索 → 解決 → 価格更新（Yahoo!・Keepa）→ Tier 組み立て → AI 補足 → 組み立て直し
//  3. 変わった行だけを本番 D1 に書き戻し、tiers / sale を KV に置く
// キー・トークンは環境変数（Actions の Secrets）から読むだけで、ログには出さない。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Env } from '../env';
import type { Job } from '../jobs';
import { dayIndexOfDay, jstDay, nowSec } from '../engine';
import { getJson, redact } from '../lib/http';
import { aiUsage, buildInput, enrich, PROMPT_VERSION, type AiInfo, type Effort, type Route } from '../ai';
import { domainFrom } from '../domain';
import { aiRoutes, assess, buildAndStore, buildRows, factsOf, runJob, scheduleCrawl, servedFinal, type ProductRow } from '../pipeline';
import { I18N_LANGS, i18nKey, i18nMap, srcOf, translateStage, type Src } from '../i18n/translate';
import { budgetReport } from '../aiBudget';
import { reconcileOnce } from '../aiReconcile';
import { contentShown } from '../engine/content';
import { listBaseOf, isBookGenre, soloKind, LIST_CAP_BOOK, LIST_CAP_RATIO } from '../engine/scoring';
import { computeMetrics, dayInfoOf, dropSolo, dropUntrusted, listCapOf, usualCapOf, finalize, recLabel, recordOf, recBonus, trustCap, yenBonus, scoringConfig, type Metrics, type ScoringConfig } from '../engine/scoring';
import { windows } from '../engine/sale';
import { dayIndex } from '../engine/time';
import { scoringOf } from '../domain';
import { d1Bookmark, d1Query, d1ReadAll, d1Reads, kvGet, kvGetBytes, kvPut, kvPutBytes, type CfConfig } from './cloudflare';
import { loadOffers, OD_CACHE_KEY, READS_KEY, readsAllow, readsOf } from './readCache';
import { GD_KEY, refreshDetails } from '../domains/steam/details';
import { GLOC_KEY, refreshLocal } from '../domains/steam/local';
import { GPRICE_KEY, PRICE_REGIONS, isPriceRegion, refreshPrices } from '../domains/steam/prices';
import { refreshWords } from '../domains/steam/words';
import { EPIC_KEY, EPIC_URL, refreshEpic } from '../domains/steam/epic';
import { LocalD1, LocalKV, LocalQueue, longShownSame, packSql } from './localD1';
/** preview の一覧を置く KV のキー（本番の Worker は読まない。テスト環境の Worker だけが読む） */
export const PREVIEW_KEY = 'tiers:preview';

/** セール終了時点の順位を置く KV のキー（tiers・mode より先に置く） */
const isFinalKey = (k: string) => k === 'tiers_final' || k.startsWith('final:');
import { KeepaAdapter, keepaDaily, keepaLong } from '../domains/shopping/adapters/keepa';
import { applyLong } from '../engine/tiers';
import { sizeCandidates, sizeCheck } from './sizeCheck';

const log = (msg: string) => console.log(redact(msg));

/** wrangler.toml の [vars] を読む（Worker と同じ設定値で動かす。envName があれば [env.<envName>.vars]。wrangler と同じく env の vars は上を引き継がない） */
export function tomlVars(toml: string, envName?: string): Record<string, string> {
  const out: Record<string, string> = {};
  const head = envName ? `\\[env\\.${envName}\\.vars\\]` : '\\[vars\\]';
  const sec = toml.split(new RegExp(`^${head}\\s*$`, 'm'))[1]?.split(/^\[/m)[0] ?? '';
  for (const m of sec.matchAll(/^([A-Z0-9_]+)\s*=\s*"([^"]*)"/gm)) out[m[1]] = m[2];
  return out;
}

/** 書き戻しの前に読む範囲（offers_daily は、出品者 1 人の日を見分けるのに直近 30 日だけ読む） */
export const SOLO_DAYS = 30;
export function loadPlan(now: number): [string, string][] {
  const d3 = jstDay(now - 3 * 86400);
  return [
    ['products', '1'],
    ['source_codes', '1'],
    ['crawl_state', '1'],
    ['keepa_miss', '1'],
    ['size_check', '1'],
    ['sale_events', '1'],
    ['votes', '1'],
    ['product_i18n', '1'],
    ['rank_daily', `day >= '${d3}'`],
    ['sale_signals', `day >= '${d3}'`],
    ['market_daily', `day >= '${jstDay(now - 40 * 86400)}'`],
    ['offers_daily', `day >= '${jstDay(now - SOLO_DAYS * 86400)}'`]
  ];
}

/** 手元の D1 の表（本番のマイグレーションと同じ）。本番の数字を入れるだけのマイグレーション（_seed_）は除く */
export function schema(dir = 'migrations'): string[] {
  return readdirSync(dir).filter((f) => f.endsWith('.sql') && !f.includes('_seed_')).sort().map((f) => readFileSync(join(dir, f), 'utf8'));
}

/** キューが空になるか時間切れまでジョブを処理する */
export async function drain(env: Env, q: LocalQueue<Job>, deadline: number) {
  let done = 0, failed = 0;
  while (q.items.length && Date.now() < deadline) {
    // 新しく見つけた候補の解決を先にする（価格更新が多い回でも、新しい物が後回しで溢れないように）
    const r = q.items.findIndex((j) => j.type === 'resolve');
    const job = r >= 0 ? q.items.splice(r, 1)[0] : q.items.shift()!;
    try { await runJob(env, job); done++; } catch (e) { failed++; log(`job ${job.type}: ${String(e)}`); }
  }
  return { done, failed, left: q.items.length };
}

const BUDGET_KEY = 'd1_writes';

/**
 * D1 の書き込みの日ごとの数（UTC の日。D1 の無料枠は UTC の 0 時に戻る）。
 * 書き込みは書いた時点の日付に足す：日付をまたいだ回は、またいだ後の書き込みだけを新しい日に数える（前の日の分を持ち越さない）
 */
/**
 * その日（UTC の YYYY-MM-DD）の D1 書き込みの上限。byDay は「日=行数」をカンマで並べたもの（セールの開始日だけ上げるなど）。
 * 書いていない日・読めない値は base（無ければ 85,000）
 */
export function d1BudgetOf(base: string | undefined, byDay: string | undefined, day: string): number {
  for (const part of (byDay ?? '').split(',')) {
    const [d, v] = part.split('=').map((x) => x.trim());
    if (d === day && v && Number.isFinite(Number(v)) && Number(v) > 0) return Number(v);
  }
  return Number(base ?? 85_000);
}

/** BUDGET_KEY（crawl_state の 1 行）を置くと D1 が数える書き込み（行と主キーの索引） */
export const BUDGET_PUT_ROWS = 2;

export class WriteCounter {
  constructor(public day: string, public n: number) {}
  /** day の日に n 行書いた。日付が変わっていれば、その日の 0 から数え直す */
  add(day: string, n: number): { day: string; n: number; rolled: boolean } {
    const rolled = day !== this.day;
    if (rolled) { this.day = day; this.n = 0; }
    this.n += n;
    return { day: this.day, n: this.n, rolled };
  }
  /** 本番に置いた値（{ day, n }）から、今日（UTC）の数を読む。別の日の値なら 0 */
  static fromStored(raw: string | undefined, today: string): WriteCounter {
    const v = raw ? (JSON.parse(raw) as { day: string; n: number }) : null;
    return new WriteCounter(today, v && v.day === today ? v.n : 0);
  }
}
const MARKS_KEY = 'refresh_marks';
/** 本番の last_refresh がこれより古くなったら、値段が変わらなくても商品の行を書く（Worker 側の「3 日以内」の判定がずれないように） */
const MARK_MAX_AGE = 86400;
/**
 * ゲーム版は 2 日。Steam の値段はセール中ずっと同じなので、1 日 1 回の全書き直しが書き込みの大半（1 日 約 7,000 件 × 2 行）になっていた。
 * 2 日なら「3 日以内」の判定（pipeline の組み立て）に 1 日の余裕が残る。評価の小さな揺れ（STEAM_SOFT）が本番に入るのも最長 2 日遅れになるが、
 * 一覧は巡回の手元で取り直した値から組み立てるので、画面には響かない
 */
const STEAM_MARK_MAX_AGE = 2 * 86400;
/** ゲーム版：日中の評価の小さな揺れ（好評率・レビュー数と、それから決まる Q・P）だけでは商品の行を書き直さない。日本時間の日替わりの全書き直しでまとめて入る */
const STEAM_SOFT = { card: ['r', 'rc'], metrics: ['Q', 'P'] };

async function main() {
  const e = process.env;
  const need = (k: string) => { const v = e[k]; if (!v) throw new Error(`${k} がありません`); return v; };
  const cf: CfConfig = { token: need('CLOUDFLARE_API_TOKEN'), accountId: need('CLOUDFLARE_ACCOUNT_ID'), d1Id: need('D1_DATABASE_ID'), kvId: need('KV_NAMESPACE_ID') };
  const mode = (['probe', 'build', 'preview', 'dry', 'enricheval', 'offers', 'scores', 'stats', 'dealprobe', 'strongprobe', 'sizeprobe', 'longprobe', 'steamprobe', 'oosprobe', 'wordprobe'] as const).find((m) => m === e.CRAWL_MODE) ?? 'crawl';
  // preview：組み立てだけ（外部 API・AI は呼ばない）。D1 には書かず、一覧は KV の tiers:preview にだけ置く（テスト環境 <名前>.test.hitsuki.space の確認用）
  const preview = mode === 'preview';
  const dry = mode === 'dry' || preview; // 実キーで巡回するが、本番の D1・KV には書かない（確認用）
  log(`mode: ${mode}`);
  if (mode === 'steamprobe') {
    // ゲーム版の確かめ（Steam の公開 API。D1・KV は読まない・書かない）
    const { runSteamProbe } = await import('./steamProbe');
    await runSteamProbe(log, { pages: Number(e.STEAM_PAGES ?? 5), priceCalls: Number(e.STEAM_PRICE_CALLS ?? 60), priceGapMs: Number(e.STEAM_PRICE_GAP_MS ?? 1500) });
    return;
  }
  const started = Date.now();
  const deadline = started + Number(e.CRAWL_MINUTES ?? 45) * 60_000;
  // その日（UTC）の上限。D1_WRITES_BY_DAY（例 '2026-12-17=50000'）に書いた日はその値、ほかの日は D1_WRITES_PER_DAY
  const budgetOf = (day: string) => d1BudgetOf(e.D1_WRITES_PER_DAY, e.D1_WRITES_BY_DAY, day);
  const budget = budgetOf(new Date().toISOString().slice(0, 10));
  const now = nowSec();

  const writes = mode === 'crawl' || mode === 'build';
  // 0. D1 の読み取りの歯止め：今日（UTC）の読み取りが上限に近ければ、この回は何もしない（表示は KV のまま。次の回か UTC の 0 時から戻る）。
  // 上限は D1_READS_PER_DAY（環境変数か wrangler.toml の vars）。0・無しなら止めない。数えるのはこの巡回が読んだ分だけ（Worker の分は入らない）
  const readCap = Number(e.D1_READS_PER_DAY ?? tomlVars(readFileSync('wrangler.toml', 'utf8'), e.CRAWL_ENV || undefined).D1_READS_PER_DAY ?? 0);
  const utcDay = () => new Date().toISOString().slice(0, 10);
  const reads0 = writes ? readsOf((await d1Query<{ value: string }>(cf, 'SELECT value FROM crawl_state WHERE key = ?', [READS_KEY]))[0]?.results[0]?.value, utcDay()) : null;
  if (reads0) {
    log(`今日（UTC）の D1 読み取り（巡回の分）: ${reads0.n} / ${readCap || '上限なし'} 行（前の回 ${reads0.last} 行）`);
    if (!readsAllow(reads0, readCap)) { log(`今日の D1 読み取りが上限に近いので、この回は巡回しない（UTC の 0 時に戻る）`); return; }
  }

  // 1. 本番の行を読む
  const db = new LocalD1(schema());
  for (const [t, where] of loadPlan(now)) {
    // 新しい表は、本番にマイグレーションが当たる前（ブランチでの確認など）だと無いので、空として進める
    const readT = (w: string, from = 0) => d1ReadAll(cf, t, w, 2000, from).catch((err) => {
      if (/no such table/i.test(String(err))) { log(`${t} はまだ本番にありません（空として進めます）`); return []; }
      throw err;
    });
    // offers_daily は、もう変わらない前の日までの行を KV の控えから戻し、D1 からは控えより後の rowid だけを読む（src/node/readCache.ts）
    const rows = t === 'offers_daily' && e.OD_CACHE !== '0'
      ? await loadOffers({
          now, start: jstDay(now - SOLO_DAYS * 86400), read: readT,
          getCache: () => kvGetBytes(cf, OD_CACHE_KEY),
          putCache: writes ? (b) => kvPutBytes(cf, OD_CACHE_KEY, b) : undefined
        }).then((r) => { log(`offers_daily: KV の控えから ${r.fromCache} 行、D1 から ${r.fromD1} 行${r.wrote ? '（控えを書き直した）' : ''}${r.note ? `。${r.note}` : ''}`); return r.rows; })
      : await readT(where);
    db.load(t, rows);
    log(`読み込み ${t}: ${rows.length} 行`);
  }
  const counter = WriteCounter.fromStored((db.db.prepare('SELECT value FROM crawl_state WHERE key = ?').get(BUDGET_KEY) as { value: string } | undefined)?.value, new Date().toISOString().slice(0, 10));
  const used = counter.n;
  // LocalD1 を通さず本番に直接書いた行（OpenAI の枠の予約・確定など）。flush で今日の数に足す
  let direct = 0;
  log(`今日（UTC）の D1 書き込み: ${used} / ${budget} 行`);
  // 読み取りの数を置く（読み込みが読み取りのほとんど。この 1 行の書き込みは今日の書き込みに足す）
  if (reads0) {
    const run = d1Reads.n;
    const s = readsOf(JSON.stringify(reads0), utcDay());
    const res = await d1Query(cf, 'INSERT INTO crawl_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [READS_KEY, JSON.stringify({ day: s.day, n: s.n + run, last: run })]);
    direct += res.reduce((a, x) => a + (x.meta.rows_written ?? 0), 0);
    log(`この回の D1 読み取り: ${run} 行（今日 ${s.n + run} 行）`);
  }
  // 戻すときの印（D1 Time Travel の bookmark）。この回が書き始める前の時点
  // bookmark は時点の印で秘密ではないが、長い英数字なので log の伏せ字に当たる。形を確かめてからそのまま出す
  {
    const bm = await d1Bookmark(cf).catch((err) => `読めなかった（${redact(String(err)).slice(0, 120)}）`);
    console.log(`D1 の復元点（書き始める前）: ${/^[0-9a-f]+(-[0-9a-f]+)+$/.test(bm) ? bm : redact(bm)}`);
  }
  // 値段が変わらなかった取り直しは商品の行を書き直さず、取り直した時刻だけを crawl_state の 1 行（refresh_marks）に覚えている。
  // 手元では、その時刻を last_refresh に戻してから始める（次に取り直す品の順番がずれないように）
  const marks = new Map<number, number>();
  {
    const r = db.db.prepare('SELECT value FROM crawl_state WHERE key = ?').get(MARKS_KEY) as { value: string } | undefined;
    const old = now - 7 * 86400;
    for (const [id, t] of Object.entries(r ? (JSON.parse(r.value) as Record<string, number>) : {})) if (t > old) marks.set(Number(id), t);
    const st = db.db.prepare('UPDATE products SET last_refresh = ? WHERE id = ? AND last_refresh < ?');
    for (const [id, t] of marks) st.run(t, id, t);
    log(`取り直しの時刻だけの記録: ${marks.size} 件`);
  }
  // この回の初めの優先の並び（終わったあとで、S/A の取り直し漏れを数える）
  const prioAtStart = (() => {
    const r = db.db.prepare("SELECT value FROM crawl_state WHERE key = 'priority'").get() as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as { S: number[]; A: number[] }) : null;
  })();
  db.track();

  const kv = new LocalKV((k) => kvGet(cf, k));
  const q = new LocalQueue<Job>();
  const vars = tomlVars(readFileSync('wrangler.toml', 'utf8'), e.CRAWL_ENV || undefined);
  const over = (k: string) => e[`CRAWL_${k}`] ?? vars[k];
  const env = {
    ...vars,
    REFRESH_PER_RUN: over('REFRESH_PER_RUN'),
    DISCOVER_GENRES_PER_RUN: over('DISCOVER_GENRES_PER_RUN'),
    DISCOVER_WORDS_PER_GENRE: over('DISCOVER_WORDS_PER_GENRE'),
    DEALS_PER_RUN: over('DEALS_PER_RUN'),
    DEALS_PAGES: over('DEALS_PAGES'),
    DEALS_TOKENS: over('DEALS_TOKENS'),
    KEEPA_RATING: over('KEEPA_RATING'),
    YAHOO_CALLS_PER_RUN: over('YAHOO_CALLS_PER_RUN'),
    ENRICH_PER_RUN: over('ENRICH_PER_RUN'),
    BUILD_LIMIT: over('BUILD_LIMIT'),
    PRIORITY_SLOT: over('PRIORITY_SLOT'),
    REFRESH_MODE: e.CRAWL_REFRESH === 'priority' ? 'priority' : 'legacy',
    JOB_BATCH: '10',
    DB: db as unknown as D1Database,
    KV: kv as unknown as KVNamespace,
    JOBS: q as unknown as Queue<Job>,
    RAKUTEN_APP_ID: e.RAKUTEN_APP_ID || undefined,
    RAKUTEN_ACCESS_KEY: e.RAKUTEN_ACCESS_KEY || undefined,
    YAHOO_CLIENT_ID: e.YAHOO_CLIENT_ID || undefined,
    OPENAI_API_KEY: preview ? undefined : e.OPENAI_API_KEY || undefined,
    // 格上げのモデル（空なら作り直さない）。Actions の env で上書きできる
    OPENAI_MODEL_HARD: over('OPENAI_MODEL_HARD'),
    // OpenAI の枠は LocalD1 でなく本番 D1 に直接予約・確定する（並列の巡回・Worker と同じ枠を見る）。dry でも OpenAI は本当に呼ぶので同じ
    // ここで書いた行（ai_budget・ai_usage・ai_reconcile）も今日の D1 書き込みに数える（LocalD1 を通らないので、次の flush でまとめて足す）
    // ゲーム版は AI_BUDGET_D1_ID（本体の本番 D1）の枠を見る（OpenAI の無料枠は本体と同じ）
    AI_BUDGET_DB: { query: async (sql: string, params: unknown[]) => {
      const res = await d1Query(e.AI_BUDGET_D1_ID ? { ...cf, d1Id: e.AI_BUDGET_D1_ID } : cf, sql, params);
      direct += res.reduce((a, x) => a + (x.meta.rows_written ?? 0), 0);
      return res[0]?.results ?? [];
    } },
    KEEPA_API_KEY: e.KEEPA_API_KEY || undefined,
    // AI 補足を作り直す品（crawl.yml の入力 reenrich_ids）
    REENRICH_IDS: e.REENRICH_IDS || undefined
  } as unknown as Env;

  if (mode === 'wordprobe') {
    // 確かめる用（KV・D1 に書かない。AI の枠の予約だけは本体の D1 に書く）：決めた数本で、今の一言と、今の作り方で作った一言を並べる
    const ids = (e.WORD_PROBE_IDS || '448510,1087760,645630,704850,870780,431240,658850,8850').split(',').map(Number).filter(Boolean);
    const cur = JSON.parse((await kvGet(cf, GD_KEY)) ?? '{}') as { items?: Record<string, { n?: string }>; w?: Record<string, { ja?: string; no?: string; v?: number }> };
    const old = { ...(cur.w ?? {}) };
    const tiers = JSON.parse((await env.KV.get('tiers')) ?? '{}') as { items?: { c: { key?: string; n?: string } }[] };
    const names = new Map((tiers.items ?? []).map((it) => [Number(String(it.c.key ?? '').split(':')[1]), it.c.n ?? '']));
    for (const id of ids) delete cur.w?.[id];
    let out = '';
    const { budget: aiBudget, budgetDb, limits } = aiRoutes(env);
    const r = await refreshWords({
      tiersJson: JSON.stringify({ items: ids.map((id: number) => ({ t: 'S', c: { key: `steam:${id}`, n: names.get(id) ?? '' } })) }),
      current: JSON.stringify(cur),
      fetchJson: (url) => getJson('steam-reviews', url, { headers: { 'Accept-Language': 'ja' } }, { timeoutMs: 15000, retries: 0, retry429: false }),
      put: async (v) => { out = v; },
      apiKey: env.OPENAI_API_KEY!,
      route: { model: e.GAME_WORDS_MODEL || 'gpt-5.6-luna', effort: (e.GAME_WORDS_EFFORT || 'low') as Effort },
      budget: aiBudget, perRun: ids.length, gapMs: 1200, deadline: Date.now() + 8 * 60_000, nowSec: now, log
    });
    log(`WP|${JSON.stringify(r)}`);
    const neu = (JSON.parse(out || '{}') as { w?: Record<string, { ja?: string; no?: string; en?: string; zh?: string; x?: 1 }> }).w ?? {};
    for (const id of ids) {
      log(`WP|#${id} ${names.get(id) ?? ''}`);
      log(`WP|  前：${old[id]?.ja ?? '（無し）'}`);
      log(`WP|  後：${neu[id]?.ja ?? '（無し）'}${neu[id]?.x ? '（作らず）' : ''}`);
      log(`WP|  向き：${neu[id]?.no ?? ''} / en：${neu[id]?.en ?? ''} / zh：${neu[id]?.zh ?? ''}`);
    }
    log(await budgetReport(budgetDb, limits));
    return;
  }
  if (mode === 'oosprobe') {
    // 確かめる用（書かない・外部 API を呼ばない）：本番の行で、値段の取れなかった品（最後の取り直しの日より offers_daily の最後の日が古い）に
    // oos を付けたとして、Tier の組み立てがどう変わるか
    const tierOf = async () => {
      await buildAndStore(env);
      const t = JSON.parse(kv.puts.get('tiers') ?? '{}') as { items?: { t: string; c: { id: number } }[] };
      return new Map((t.items ?? []).map((x) => [x.c.id, x.t]));
    };
    const dist = (m: Map<number, string>) => { const o: Record<string, number> = {}; for (const t of m.values()) o[t] = (o[t] ?? 0) + 1; return o; };
    const before = await tierOf();
    const miss = db.db.prepare(`SELECT p.id, p.last_refresh AS t, json_array_length(p.card, '$.sh') AS n, json_extract(p.card, '$.sh[0].k') AS k0,
        (SELECT MAX(day) FROM offers_daily o WHERE o.product_id = p.id) AS last
      FROM products p WHERE p.card IS NOT NULL AND p.last_refresh > ?`).all(now - 3 * 86400) as { id: number; t: number; n: number; k0: string; last: string | null }[];
    const oos = miss.filter((r) => !r.last || r.last < jstDay(r.t));
    const st = db.db.prepare(`UPDATE products SET card = json_set(card, '$.oos', ?) WHERE id = ?`);
    for (const r of oos) st.run(r.t, r.id);
    const after = await tierOf();
    log(`OOS|oos が付く品 ${oos.length} 件（Amazon だけ ${oos.filter((r) => r.n === 1 && r.k0 === 'a').length}）`);
    log(`OOS|一覧から外れる品 ${[...before.keys()].filter((id) => !after.has(id)).length} 件: ${JSON.stringify(Object.fromEntries(Object.entries(dist(new Map([...before].filter(([id]) => !after.has(id)))))))}`);
    for (const [id, t] of before) if (!after.has(id)) log(`OOS|  #${id} ${t}`);
    log(`OOS|分布 前 ${JSON.stringify(dist(before))} → 後 ${JSON.stringify(dist(after))}`);
    log(`OOS|#1517 前 ${before.get(1517) ?? '一覧に無い'} → 後 ${after.get(1517) ?? '一覧に無い'}`);
    return;
  }
  if (mode === 'dealprobe') {
    // 確かめる用（書かない）：Keepa Deals を何ページか取り、知らない ASIN を数え、10 件を今の採点に乗せてみる
    const { KeepaAdapter } = await import('../domains/shopping/adapters/keepa');
    const { usage } = await import('../domains/shopping/usage');
    if (!env.KEEPA_API_KEY) { log('Keepa のキーがありません'); return; }
    const ka = new KeepaAdapter(env.KEEPA_API_KEY);
    const pages = Number(e.DEALPROBE_PAGES ?? 4), tryN = Number(e.DEALPROBE_ITEMS ?? 10);
    const known = new Set((db.db.prepare("SELECT code FROM source_codes WHERE code LIKE 'asin:%'").all() as { code: string }[]).map((r) => r.code.slice(5)));
    const all: { asin: string; title?: string; current?: number[]; deltaPercent?: number[][] }[] = [];
    for (let p = 0; p < pages; p++) {
      const before = usage.keepa.consumed;
      let raw: Record<string, unknown> = {};
      const dr = await ka.deals(p, (d) => { raw = d as Record<string, unknown>; });
      const fresh = dr.filter((d) => !known.has(d.asin));
      console.log(`DEALS|page ${p}: ${dr.length} 件、知らない ASIN ${fresh.length} 件、トークン ${usage.keepa.consumed - before}（残り ${usage.keepa.left}、補充 ${String(raw.refillRate)}/分）`);
      if (p === 0 && dr[0]) {
        console.log(`DEALS|項目：${Object.keys(dr[0]).join(', ')}`);
        const x = dr[0] as unknown as Record<string, unknown>;
        console.log(`DEALS|例：${JSON.stringify(Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Array.isArray(v) ? JSON.stringify(v).slice(0, 160) : v])))}`.slice(0, 1500));
      }
      all.push(...dr);
      if (dr.length < 150) break;
    }
    const uniq = [...new Map(all.map((d) => [d.asin, d])).values()];
    const fresh = uniq.filter((d) => !known.has(d.asin));
    console.log(`DEALS|合計 ${uniq.length} 件（重なりを除く）、知らない ASIN ${fresh.length} 件`);
    const pick = fresh.slice(0, tryN);
    const before = usage.keepa.consumed;
    const found = await ka.byAsin(pick.map((d) => d.asin));
    console.log(`DEALS|ASIN→JAN：${pick.length} 件中 ${found.length} 件で JAN が分かった（トークン ${usage.keepa.consumed - before}）`);
    const tracked = new Set((db.db.prepare('SELECT item_key FROM products').all() as { item_key: string }[]).map((r) => r.item_key));
    const dom = domainFrom(env);
    const cur = scoringOf(dom);
    const rows = await buildRows(env, now);
    const base = rows.map((r) => ({ id: r.id, genre: r.genre, m: JSON.parse(r.metrics) as Metrics, ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, resale: r.resale }));
    const extra: (typeof base[number] & { name: string; jan: string })[] = [];
    const k0 = usage.keepa.consumed, y0 = usage.yahoo.calls;
    let i = 0;
    for (const f of found) {
      i++;
      if (tracked.has(f.jan)) { console.log(`DEALS|  ${f.jan} もう追跡している`); continue; }
      try {
        const col = await dom.collect(f.jan);
        if (!col.sellers.length) { console.log(`DEALS|  ${f.jan} 出品が取れない | ${f.title.slice(0, 30)}`); continue; }
        const p: ProductRow = { id: 900000 + i, item_key: f.jan, title: f.title, image: null, root_genre: null, leaf_genre: null, first_seen: now, hist: '[]', ai: null };
        const r = await assess(env, dom, p, col, now);
        const card = r.card as unknown as { sh: { k: string }[]; rc?: number; g?: string };
        extra.push({ id: p.id, genre: r.rootGenre, m: r.m, ser: null, reviews: card.rc ?? 0, virtual: false, accessory: false, shops: card.sh.length, resale: isBookGenre(r.rootGenre, col.leafGenre, f.title), name: f.title, jan: f.jan });
      } catch (err) { console.log(`DEALS|  ${f.jan} 失敗 ${redact(String(err)).slice(0, 120)}`); }
    }
    console.log(`DEALS|10 件の価格取得：Keepa ${usage.keepa.consumed - k0} トークン、Yahoo! ${usage.yahoo.calls - y0} 回`);
    const fin = finalize([...base, ...extra], cur);
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    for (const x of extra) {
      const v = fin.get(x.id)!;
      console.log(`DEALS|  ${x.jan} ${v.tier} 割引 ${pct(x.m.real)} 普段 ${x.m.usual}円（${x.m.usualSrc}/${x.m.ub?.how ?? '-'}、履歴 ${x.m.histDays} 日） 店 ${x.shops} レビュー ${x.reviews}${v.weak ? ` weak:${v.weak}` : ''}${v.resale ? ' 定価' : ''} | ${x.genre} | ${x.name.slice(0, 30)}`);
    }
    const t: Record<string, number> = {};
    for (const x of extra) { const k = fin.get(x.id)!.tier; t[k] = (t[k] ?? 0) + 1; }
    console.log(`DEALS|10 件の Tier ${JSON.stringify(t)}、2 店以上 ${extra.filter((x) => (x.shops ?? 1) >= 2).length} 件`);
    console.log(`DEALS|外部 API：${JSON.stringify(dom.usage?.() ?? {})}`);
    return;
  }

  if (mode === 'longprobe') {
    // 確かめる用（書かない）：Amazon の品 10 件を、days=120 と全期間（days なし）で 1 回ずつ呼び、使ったトークン・応答の大きさ・時間を比べる。
    // 1 件でもトークンが増えたら、そこで止める
    const L = (x: string) => console.log(`LONG|${redact(x)}`);
    if (!e.KEEPA_API_KEY) { L('KEEPA_API_KEY がありません'); return; }
    const k = new KeepaAdapter(e.KEEPA_API_KEY);
    if (e.LONG_PROBE_SET !== 'ten') {
      // 一覧に出ている品を全期間で 1 回ずつ取り、長期の要約を作って、今のカードに当てる（書かない）。
      // Keepa の残りが floor を割りそうなら補充を待つ（巡回の分を食わないように）
      const floor = Number(e.LONG_PROBE_FLOOR ?? 300);
      const until = started + Number(e.LONG_PROBE_MINUTES ?? 50) * 60_000;
      const tiers = JSON.parse((await kvGet(cf, 'tiers')) ?? '{"items":[]}') as { items: { t: string; c: Record<string, unknown> & { id: number; n?: string; sh?: { k: string; p: number; pt: number; s: number }[]; rec?: string } }[] };
      const keyOf = new Map((db.db.prepare('SELECT id, item_key FROM products').all() as { id: number; item_key: string }[]).map((r) => [r.id, r.item_key]));
      const today = dayIndex(now);
      let left = Infinity, rate = 0, used = 0, calls = 0, noProd = 0, hasAmz = 0, withLong = 0, changed = 0;
      const sizes: number[] = [];
      const yl: string[] = [], recx: string[] = [];
      const at = (s: string) => Math.floor(Date.parse(`${s}T12:00:00+09:00`) / 1000);
      const PAIRS: [string, number, number][] = [['11/10→11/11', at('2026-11-10'), at('2026-11-11')], ['11/20→11/21', at('2026-11-20'), at('2026-11-21')]];
      const pairs: Record<string, { n: number; any: number; shown: number; extra: number; f: Record<string, number> }> = {};
      const recCnt: Record<string, number> = {};
      const recBefore: Record<string, number> = {};
      const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`;
      const ymdS = (v: number) => `${Math.floor(v / 10000)}/${Math.floor(v / 100) % 100}/${v % 100}`;
      for (const it of tiers.items) {
        if (Date.now() > until) { L(`時間切れ（${calls} 件で止める）`); break; }
        const c = it.c;
        if (c.rec) recBefore[c.rec] = (recBefore[c.rec] ?? 0) + 1;
        const amz = c.sh?.find((s) => s.k === 'a');
        if (!amz) continue;
        hasAmz++;
        const key = keyOf.get(c.id);
        if (!key) continue;
        while (left < floor && rate > 0 && Date.now() < until) { const w = Math.ceil((floor + 20 - left) / rate) * 60_000; L(`Keepa の残り ${left}：${Math.round(w / 1000)} 秒待つ`); await new Promise((r) => setTimeout(r, w)); left += rate * (w / 60_000); }
        const r = await k.probeHistory(key).catch((err) => { L(`#${c.id} 取得できない：${String(err).slice(0, 120)}`); return null; });
        if (!r) continue;
        calls++; used += Math.max(0, r.tokens); left = r.left ?? left; rate = r.rate ?? rate;
        if (!r.product?.asin) { noProd++; continue; }
        const lg = keepaLong(r.product, now);
        if (!lg) continue;
        withLong++;
        const lj = JSON.stringify(lg);
        sizes.push(lj.length);
        if (JSON.stringify(keepaLong(r.product, now - 86400)) !== lj) changed++;
        // セールの影響が無い日の組（前の日 → 次の日）で、項目ごとに変わった数と、書き直す（画面に使う値が変わった）数
        for (const [k, a, b] of PAIRS) {
          const x = keepaLong(r.product, a), y = keepaLong(r.product, b);
          if (!x || !y) continue;
          const c = (pairs[k] ??= { n: 0, any: 0, shown: 0, extra: 0, f: {} });
          c.n++;
          if (JSON.stringify(x) !== JSON.stringify(y)) c.any++;
          const f = (name: string, u: unknown, v: unknown) => { if (JSON.stringify(u) !== JSON.stringify(v)) c.f[name] = (c.f[name] ?? 0) + 1; };
          f('y1.lo', x.y1?.lo, y.y1?.lo); f('y1.d', x.y1?.d, y.y1?.d); f('y1.n', x.y1?.n, y.y1?.n); f('y1.n>=300', (x.y1?.n ?? 0) >= 300, (y.y1?.n ?? 0) >= 300);
          f('y1.near', x.y1?.near, y.y1?.near); f('y1.med', x.y1?.med, y.y1?.med); f('all.lo', x.all?.lo, y.all?.lo); f('all.d', x.all?.d, y.all?.d); f('m', x.m, y.m);
          if (!longShownSame(JSON.stringify(x), JSON.stringify(y))) {
            c.shown++;
            // 値段がその日に変わった品は、long が無くても行を書くので増えない。増えるのは値段が同じ日の分だけ
            const day = (t: number) => { const ds = keepaDaily(r.product!, t + 86400, 2); return ds.at(-1)?.[1]; };
            if (day(a) === day(b)) c.extra++;
          }
        }
        const cc = JSON.parse(JSON.stringify(c)) as Record<string, unknown>;
        applyLong(cc, lj, today);
        if (cc.yl && yl.length < 10) yl.push(`#${c.id} ${it.t} ${(c.n ?? '').slice(0, 30)}｜Amazon の今 ${yen(amz.p)}｜1 年の最安 ${yen(lg.y1!.lo)}（${ymdS(lg.y1!.d)}）・価格のあった日 ${lg.y1!.n}・中央値 ${yen(lg.y1!.med)}${c.sh?.[0]?.k !== 'a' ? `｜カードの最安は ${c.sh?.[0]?.k} ${yen(c.sh![0].p)}` : ''}`);
        if (cc.yl) recCnt.yl = (recCnt.yl ?? 0) + 1;
        if (cc.recx) {
          const rx = String(cc.recx);
          recCnt[rx] = (recCnt[rx] ?? 0) + 1;
          const s0 = c.sh![0];
          if (recx.length < 5) recx.push(`#${c.id} ${it.t} ${(c.n ?? '').slice(0, 30)}｜${rx}｜今 ${yen(s0.p - s0.pt + s0.s)}（${s0.k}）｜全期間の最安 ${yen(lg.all!.lo)}（${ymdS(lg.all!.d)}）・1 年の最安 ${lg.y1 ? `${yen(lg.y1.lo)}（${ymdS(lg.y1.d)}）` : 'なし'}・最初の日 ${ymdS(lg.all!.first)}`);
        }
      }
      sizes.sort((a, b) => a - b);
      L(`一覧 ${tiers.items.length} 件、うち Amazon の出品あり ${hasAmz} 件。Keepa を ${calls} 回（${used} トークン、残り ${left}）。Amazon に無い ${noProd} 件`);
      L(`long が入る ${withLong} 件、大きさ 中央値 ${sizes[sizes.length >> 1] ?? 0}・最大 ${sizes.at(-1) ?? 0} バイト`);
      L(`long が毎日変わる割合：${changed}/${withLong} = ${withLong ? ((changed / withLong) * 100).toFixed(1) : '-'}%（昨日の時点で作った long と比べた）→ Amazon 付き約 4,260 件なら 1 日 +${withLong ? Math.round((4260 * changed) / withLong) : '-'} 行ほど`);
      L(`今の記録の数（一覧全体）：${JSON.stringify(recBefore)}`);
      L(`「1年で最安」${recCnt.yl ?? 0} 件、消える 史上最安 ${recCnt['史上最安'] ?? 0} 件・90日最安 ${recCnt['90日最安'] ?? 0} 件`);
      for (const [k, c] of Object.entries(pairs)) {
        const pc = (v: number) => `${((v / Math.max(1, c.n)) * 100).toFixed(1)}%`;
        L(`ふだんの日 ${k}：${c.n} 件のうち long が変わる ${c.any}（${pc(c.any)}）・画面に使う値が変わる（書き直す）${c.shown}（${pc(c.shown)}）・うち値段が同じ日で増える分 ${c.extra}（${pc(c.extra)}）→ 4,260 件なら 1 日 +${Math.round((4260 * c.extra) / Math.max(1, c.n))} 行（値段が変わった日も含めた書き直しは +${Math.round((4260 * c.shown) / Math.max(1, c.n))} 行）`);
        L(`  項目ごと：${Object.entries(c.f).sort((a, b) => b[1] - a[1]).map(([f, v]) => `${f} ${pc(v)}`).join('・')}`);
      }
      for (const x of yl) L(`  1年で最安 ${x}`);
      for (const x of recx) L(`  消える記録 ${x}`);
      return;
    }
    const rows = db.db.prepare(`SELECT id, item_key, title FROM products WHERE asin IS NOT NULL AND card LIKE '%amazon.co.jp/dp/%'
      ORDER BY (id * 2654435761) % 1000003 LIMIT ?`).all(Number(e.LONG_PROBE_N ?? 10)) as { id: number; item_key: string; title: string }[];
    const sum = { t120: 0, tAll: 0, b120: 0, bAll: 0, ms120: 0, msAll: 0 };
    const sizes: number[] = [];
    for (const r of rows) {
      const a = await k.probeHistory(r.item_key, 120);
      const b = await k.probeHistory(r.item_key);
      sum.t120 += a.tokens; sum.tAll += b.tokens; sum.b120 += a.bytes; sum.bAll += b.bytes; sum.ms120 += a.ms; sum.msAll += b.ms;
      const lg = b.product ? keepaLong(b.product, now) : undefined;
      const lj = lg ? JSON.stringify(lg) : '';
      if (lj) sizes.push(lj.length);
      L(`#${r.id} ${r.title.slice(0, 30)}｜トークン 120日 ${a.tokens} / 全期間 ${b.tokens}｜応答 ${a.bytes} / ${b.bytes} バイト｜${a.ms} / ${b.ms} ms｜long ${lj.length} バイト ${lj.slice(0, 400)}`);
      if (b.tokens > a.tokens) { L(`全期間でトークンが増えた（#${r.id}）ので止めます`); break; }
    }
    const med = sizes.sort((x, y) => x - y)[sizes.length >> 1] ?? 0;
    L(`合計：トークン 120日 ${sum.t120} / 全期間 ${sum.tAll}｜応答 ${sum.b120} / ${sum.bAll} バイト｜時間 ${sum.ms120} / ${sum.msAll} ms｜long の大きさ 中央値 ${med}・最大 ${sizes.at(-1) ?? 0} バイト（${sizes.length} 件）`);
    return;
  }
  if (mode === 'sizeprobe') {
    // 確かめる用（書かない）：服・バッグ・靴の S/A 候補を全部、サイズ・色違いの値段で判定し、印が付く品と S/A から B に下がる品を出す。
    // Keepa の残りが SIZE_FLOOR を割りそうなら補充を待つ（巡回の分を食わないように）
    const Z = (x: string) => console.log(`SIZE|${redact(x)}`);
    const floor = Number(e.SIZE_FLOOR ?? 300);
    const r = await sizeCheck(env, { now, write: false, all: true, perDay: Number(e.SIZE_PROBE_TOKENS ?? 800), perRun: Number(e.SIZE_PROBE_TOKENS ?? 800), floor, log, waitUntil: started + Number(e.SIZE_PROBE_MINUTES ?? 50) * 60_000 });
    const { rows, fin } = await sizeCandidates(env, now);
    Z(`候補（服・バッグ・靴の S/A、時計・アクセサリーを除く）${r.cands} 件、うち Amazon の売り手なし ${r.noAmz} 件（調べない・今のまま）。調べた ${r.results.length} 件${r.skipped ? `（${r.skipped}）` : ''}`);
    const odd = r.results.filter((x) => x.priced >= 2 && x.ok * 2 < x.priced);
    const noSib = r.results.filter((x) => x.priced < 2).length;
    Z(`一部サイズのみ ${odd.length} 件（S ${odd.filter((x) => x.tier === 'S').length}・A ${odd.filter((x) => x.tier === 'A').length}）／ 値段の分かる兄弟が無く今のまま ${noSib} 件 ／ 多くのサイズが同じ値段 ${r.results.length - odd.length - noSib} 件`);
    // 判定を入れた後の Tier（組み立てと同じ finalize）
    const flag = new Set(odd.map((x) => x.product_id));
    const after = finalize(rows.map((x) => ({ id: x.id, genre: x.genre, m: JSON.parse(x.metrics) as Metrics, ser: x.ser, reviews: x.reviews, virtual: x.virtual, accessory: x.accessory, shops: x.shops, resale: x.resale, fashion: x.fashion, amzOnly: x.amzOnly, amzStale: x.amzStale, packOdd: x.packOdd, sizeOdd: flag.has(x.id) })), scoringOf(domainFrom(env)));
    const cnt = (f: typeof fin) => { const c: Record<string, number> = {}; for (const v of f.values()) c[v.tier] = (c[v.tier] ?? 0) + 1; return c; };
    Z(`Tier の数：前 ${JSON.stringify(cnt(fin))} → 後 ${JSON.stringify(cnt(after))}`);
    const yen = (n: number) => n > 0 ? `¥${n.toLocaleString('ja-JP')}` : '在庫なし';
    for (const x of odd.sort((a, b) => b.S - a.S)) {
      const smp = JSON.parse(x.sample ?? '[]') as [string, number, string][];
      Z(`  #${x.product_id} ${x.tier}→${after.get(x.product_id)?.tier ?? '?'} ${x.name.slice(0, 36)} 表示 ${yen(x.price)}｜同じ値段で買える ${x.ok}/${x.priced}｜${smp.map(([, p, a], i) => `${i === 0 ? '（この品）' : ''}${a ? `${a} ` : ''}${yen(p)}`).join('、')}`.slice(0, 1200));
    }
    // サイズの名前が取れるか（attributes の次元と値の例）
    const dims: Record<string, number> = {};
    for (const x of r.results) for (const [, , a] of JSON.parse(x.sample ?? '[]') as [string, number, string][]) for (const part of a.split(' / ').filter(Boolean)) { const d = part.split(': ')[0]; dims[d] = (dims[d] ?? 0) + 1; }
    Z(`サイズ・色の名前（attributes の次元ごとの数）：${JSON.stringify(dims)}`);
    const ex = r.results.flatMap((x) => (JSON.parse(x.sample ?? '[]') as [string, number, string][]).map((s) => s[2])).filter(Boolean).slice(0, 8);
    Z(`  例 ${ex.join(' ｜ ') || '（名前なし）'}`);
    Z(`Keepa ${r.used} トークン（1 品あたり ${r.results.length ? (r.used / r.results.length).toFixed(1) : '-'}）・残り ${r.left ?? '-'}`);
    return;
  }
  if (mode === 'strongprobe') {
    // 確かめる用（書かない）：「十分な履歴」の候補（1 店・履歴基準・Amazon あり・割引 10% 以上・本と CD 以外）を Keepa（rating=1）と Yahoo! で
    // 取り直し、売れた形跡・Amazon 本体の日・レビュー数を付けて、境界ごとに S/A がどう動くかを数える
    const { usage } = await import('../domains/shopping/usage');
    if (!env.KEEPA_API_KEY) { log('Keepa のキーがありません'); return; }
    const dom0 = domainFrom(env);
    const dom1 = domainFrom({ ...env, KEEPA_RATING: '1' } as Env);
    const cur = scoringOf(dom0);
    const rows = await buildRows(env, now);
    type It = { id: number; genre: string; m: Metrics; ser: (typeof rows)[number]['ser']; reviews: number; virtual?: boolean; accessory?: boolean; shops?: number; resale?: boolean; fashion?: boolean; amzOnly?: boolean; name: string };
    const base: It[] = rows.map((r) => ({ id: r.id, genre: r.genre, m: JSON.parse(r.metrics) as Metrics, ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, resale: r.resale, fashion: r.fashion, amzOnly: r.amzOnly, name: (r as unknown as { title: string }).title }));
    const amzOf = new Set(rows.filter((r) => (JSON.parse(r.card) as { sh: { k: string }[] }).sh.some((x) => x.k === 'a')).map((r) => r.id));
    const cand = base.filter((it) => (it.shops ?? 1) < 2 && it.m.usualSrc === 'history' && !it.m.trap && ['win', 'stable'].includes(it.m.ub?.how ?? '')
      && it.m.histDays >= 60 && !it.resale && amzOf.has(it.id) && it.m.real >= 0.1);
    const max = Number(e.STRONG_MAX ?? 160), ctl = Number(e.STRONG_CONTROL ?? 5);
    console.log(`STRONG|候補 ${cand.length} 件（取り直すのは ${Math.min(max, cand.length)} 件、うち rating なしの比べ ${ctl} 件）`);
    const get = db.db.prepare('SELECT id, item_key, title, image, root_genre, leaf_genre, first_seen, hist, ai FROM products WHERE id = ?');
    const cost: Record<string, number[]> = { plain: [], rating: [] };
    const y0 = usage.yahoo.calls, k0 = usage.keepa.consumed;
    const fresh = new Map<number, It>();
    let i = 0;
    // 名指しで確かめる品（候補に入っていなくても取り直す）
    const show: number[] = String(e.STRONG_SHOW ?? '955,1517,319,1831,2265').split(',').map(Number).filter(Boolean);
    const picked = cand.slice(0, max);
    const extra = base.filter((it) => show.includes(it.id) && !picked.some((x) => x.id === it.id));
    console.log(`STRONG|名指し ${show.map((id) => `#${id}`).join(' ')}（うち候補の外 ${extra.length} 件、一覧に無い ${show.filter((id) => !base.some((x) => x.id === id)).length} 件）`);
    for (const it of [...picked, ...extra]) {
      const withR = i++ >= ctl;
      const dom = withR ? dom1 : dom0;
      const p = get.get(it.id) as unknown as ProductRow;
      const before = usage.keepa.consumed, calls = usage.keepa.calls;
      try {
        const col = await dom.collect(p.item_key);
        if (usage.keepa.calls > calls) cost[withR ? 'rating' : 'plain'].push(usage.keepa.consumed - before);
        if (!col.sellers.length) continue;
        const r = await assess(env, dom, p, col, now);
        const card = r.card as unknown as { sh: { k: string }[]; rc?: number };
        fresh.set(it.id, { ...it, m: r.m, reviews: card.rc ?? 0, shops: card.sh.length, amzOnly: card.sh.length === 1 && card.sh[0].k === 'a' });
      } catch (err) { console.log(`STRONG|  #${it.id} 失敗 ${redact(String(err)).slice(0, 100)}`); }
    }
    const tally = (xs: number[]) => JSON.stringify(xs.reduce((o: Record<string, number>, x) => { o[x] = (o[x] ?? 0) + 1; return o; }, {}));
    console.log(`STRONG|Keepa 1 回あたりのトークン：rating なし ${tally(cost.plain)}・rating=1 ${tally(cost.rating)}（全体 ${usage.keepa.consumed - k0} トークン、Yahoo! ${usage.yahoo.calls - y0} 回、残り ${usage.keepa.left}）`);
    const its = base.map((it) => fresh.get(it.id) ?? it);
    const ev = [...fresh.values()];
    const f0 = (k: string, xs: It[]) => `${k} ${xs.length}`;
    const s1 = ev.filter((it) => it.m.usualSrc === 'history' && (it.shops ?? 1) < 2 && ['win', 'stable'].includes(it.m.ub?.how ?? '') && !it.m.trap);
    const s2 = s1.filter((it) => it.m.histDays >= 90);
    const s3 = s2.filter((it) => it.m.ev && it.m.ev.n >= 21);
    const s4 = s3.filter((it) => it.m.ev!.own >= it.m.ev!.n * 0.8);
    const s5 = s4.filter((it) => it.m.ev!.in >= it.m.ev!.own * 0.7);
    const s6 = s5.filter((it) => (it.m.ev!.rc ?? 0) >= 1);
    const s7 = s6.filter((it) => (it.m.ev!.d90 ?? 0) >= 5);
    console.log(`STRONG|段階 ${[f0('取り直し後も 1 店・履歴基準', s1), f0('履歴 90 日', s2), f0('比べる期間 21 日', s3), f0('Amazon 本体 80%', s4), f0('安定 70%', s5), f0('レビュー 1 件', s6), f0('売れた形跡 5 回', s7)].join(' → ')}`);
    const q = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return a.length ? `中央値 ${a[Math.floor(a.length / 2)]}・上位 1/4 ${a[Math.floor(a.length * 0.75)]}` : '-'; };
    console.log(`STRONG|売れた形跡（90 日）：安定 70% まで通った ${s5.length} 件で ${q(s5.map((it) => it.m.ev!.d90 ?? 0))}、0 回 ${s5.filter((it) => !(it.m.ev!.d90 ?? 0)).length} 件。レビュー数 ${q(s5.map((it) => it.m.ev!.rc ?? 0))}（取れなかった ${s5.filter((it) => it.m.ev!.rc === undefined).length} 件）`);
    const dist = (f: Map<number, { tier: string }>) => { const c: Record<string, number> = { S: 0, A: 0, B: 0, C: 0, T: 0 }; for (const v of f.values()) c[v.tier]++; return c; };
    const off = finalize(its, scoringConfig({ ...cur, strong: { ...cur.strong, on: false } }));
    console.log(`STRONG|取り直し後・案なし 分布 ${JSON.stringify(dist(off))}`);
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    const evs = (it: It) => { const x = it.m.ev!; return `比べる期間 ${x.n} 日・本体 ${x.own} 日・±10% ${x.in} 日、売れた形跡 30/90/180 日 ${x.d30 ?? '-'}/${x.d90 ?? '-'}/${x.d180 ?? '-'} 回、レビュー ${x.rc ?? '-'}`; };
    const kindOf = new Map(rows.map((r) => [r.id, r.ai ? (JSON.parse(r.ai) as { kind?: string }).kind ?? '' : '']));
    const basis = (it: It) => { const m = it.m, x = m.ev!; return `普段 ${m.usual}円（${m.ub?.how}・${m.ub?.n} 日の中央値、うち Amazon 本体 ${x.own} 日・±10% ${x.in} 日${m.usualCapped ? `・${m.usualCapped} で抑えた` : ''}、履歴 ${m.histDays} 日）`; };
    const facts = (it: It) => { const x = it.m.ev!; return `売れた形跡 30/90/180 日 ${x.d30 ?? '-'}/${x.d90 ?? '-'}/${x.d180 ?? '-'} 回、レビュー ${x.rc ?? '-'} 件・評価 ${x.r ?? '-'}`; };
    const relief = (it: It) => { const k = soloKind(it); return k === 'brand' ? '【自社ブランド】' : k === 'only' ? '【Amazon 限定】' : ''; };
    const label = (it: It) => `${relief(it)}${it.genre}${kindOf.get(it.id) ? `/${kindOf.get(it.id)}` : ''}${it.fashion ? '・服など' : ''}`;
    const run = (over: Partial<typeof cur.strong>) => finalize(its, scoringConfig({ ...cur, strong: { ...cur.strong, on: true, ...over } }));
    const f = run({});
    const newS = its.filter((it) => f.get(it.id)!.tier === 'S' && off.get(it.id)!.tier !== 'S');
    const newA = its.filter((it) => f.get(it.id)!.tier === 'A' && !'SA'.includes(off.get(it.id)!.tier));
    const outS = its.filter((it) => off.get(it.id)!.tier === 'S' && f.get(it.id)!.tier !== 'S');
    const sr = its.filter((it) => f.get(it.id)!.tier === 'S').map((it) => it.m.real).sort((p, q2) => p - q2);
    console.log(`STRONG|案（十分な履歴・1 店でも条件つきで S）：十分な履歴 ${its.filter((it) => f.get(it.id)!.strong).length} 件、分布 ${JSON.stringify(dist(f))}、S に新しく ${newS.length}・A に新しく ${newA.length}・S から外れる ${outS.length}、S の割引 最小 ${sr.length ? pct(sr[0]) : '-'} 中央値 ${sr.length ? pct(sr[Math.floor(sr.length / 2)]) : '-'}`);
    for (const it of newS) console.log(`STRONG|  S に #${it.id} ${off.get(it.id)!.tier}→S ${label(it)} 割引 ${pct(it.m.real)} ${basis(it)} ${facts(it)} | ${it.name.slice(0, 30)}`);
    for (const it of newA) console.log(`STRONG|  A に #${it.id} ${off.get(it.id)!.tier}→A ${label(it)} 割引 ${pct(it.m.real)} ${basis(it)} ${facts(it)} | ${it.name.slice(0, 30)}`);
    // 緩和（自社ブランド 5 件・Amazon 限定 10 件）が無ければ S に届かなかった品
    const strict = run({ brandReviews: cur.strong.sMinReviews, onlyReviews: cur.strong.sMinReviews });
    const byRelief = (t: string) => { const xs = its.filter((it) => f.get(it.id)!.tier === t && strict.get(it.id)!.tier !== t && off.get(it.id)!.tier !== t); return `${xs.length} 件（自社ブランド ${xs.filter((it) => soloKind(it) === 'brand').length}・Amazon 限定 ${xs.filter((it) => soloKind(it) === 'only').length}）`; };
    console.log(`STRONG|緩和で入った品：S ${byRelief('S')}、A ${byRelief('A')}。十分な履歴の品のうち 自社ブランド ${its.filter((it) => f.get(it.id)!.strong && soloKind(it) === 'brand').length}・Amazon 限定 ${its.filter((it) => f.get(it.id)!.strong && soloKind(it) === 'only').length}`);
    for (const it of outS) console.log(`STRONG|  S から #${it.id} S→${f.get(it.id)!.tier} 割引 ${pct(it.m.real)} 店 ${it.shops} | ${it.name.slice(0, 30)}`);
    // 十分な履歴の品で、S の条件のどれに引っかかったか
    for (const it of its.filter((x) => f.get(x.id)!.strong && f.get(x.id)!.tier !== 'S')) {
      const x = it.m.ev!, c = cur.strong;
      const why = [it.m.usualCapped === 'list' || it.m.ub?.cap === 'list' ? '参考価格で抑えた' : '', (x.rc ?? 0) < (soloKind(it) === 'brand' ? c.brandReviews : soloKind(it) === 'only' ? c.onlyReviews : c.sMinReviews) ? `レビュー ${x.rc ?? 0} 件` : '', (x.r ?? 0) < c.sMinRating ? `評価 ${x.r ?? '-'}` : '',
        it.fashion && it.m.real > c.fashionReal && ((x.d90 ?? 0) < c.fashionDrops || (x.rc ?? 0) < c.fashionReviews) ? '服などの 60% 超' : ''].filter(Boolean).join('・') || '総合点・枠';
      console.log(`STRONG|  S に届かない #${it.id} ${f.get(it.id)!.tier} ${label(it)} 割引 ${pct(it.m.real)}：${why}`);
    }
    // 服・バッグ・靴で根拠が Amazon だけ・割引 50% 以上・Amazon 本体でない品は B まで（この規則が無ければどうだったか）
    const noAmz = run({ fashionAmzReal: 9 });
    const thin = its.filter((it) => f.get(it.id)!.weak === 'amzThin');
    console.log(`STRONG|1 店・割引 70% 以上で Amazon 本体の裏付けが足りない（疑わしい割引）：${thin.length} 件（Keepa の裏付けなし ${thin.filter((it) => !it.m.ev).length}・あり ${thin.filter((it) => it.m.ev).length}）。案なしで S/A だった ${thin.filter((it) => 'SA'.includes(off.get(it.id)!.tier)).length} 件`);
    const hit = its.filter((it) => 'SA'.includes(noAmz.get(it.id)!.tier) && f.get(it.id)!.tier === 'B');
    console.log(`STRONG|服など・Amazon だけ・50% 以上・本体でない → B：${hit.length} 件（S から ${hit.filter((it) => noAmz.get(it.id)!.tier === 'S').length}・A から ${hit.filter((it) => noAmz.get(it.id)!.tier === 'A').length}）`);
    for (const it of hit) console.log(`STRONG|  B に #${it.id} ${noAmz.get(it.id)!.tier}→B ${label(it)} 割引 ${pct(it.m.real)} 本体 ${it.m.ev?.body ? 'はい' : it.m.ev ? 'いいえ' : '不明'} | ${it.name.slice(0, 30)}`);
    for (const id of show) {
      const it = its.find((x) => x.id === id);
      if (!it) { console.log(`STRONG|  名指し #${id}：組み立ての対象に無い（3 日以上取り直していない・カードが無いなど）`); continue; }
      const x = it.m.ev;
      console.log(`STRONG|  名指し #${id} ${label(it)} 判定 ${f.get(id)!.tier}（規則なしなら ${noAmz.get(id)!.tier}・案なし ${off.get(id)!.tier}）割引 ${pct(it.m.real)} 店 ${it.shops} 売り手 ${it.amzOnly ? 'Amazon だけ' : 'Amazon だけではない'} 本体 ${x?.body ? 'はい' : x ? 'いいえ' : '不明'} 120 日の裏付け ${x?.in120 ?? '-'} 日 ${f.get(id)!.weak ? `疑わしい割引（${f.get(id)!.weak}）` : ''} 服など ${it.fashion ? 'はい' : 'いいえ'} 十分な履歴 ${f.get(id)!.strong ? 'はい' : 'いいえ'}${x ? `、${facts(it)}` : ''} 取り直し ${fresh.has(id) ? 'した' : 'せず'} | ${it.name.slice(0, 30)}`);
    }
    for (const n of [10, 20, 50]) {
      const g = run({ sMinReviews: n });
      const s2 = its.filter((it) => g.get(it.id)!.tier === 'S' && off.get(it.id)!.tier !== 'S');
      const o2 = its.filter((it) => off.get(it.id)!.tier === 'S' && g.get(it.id)!.tier !== 'S');
      console.log(`STRONG|レビュー ${n} 件以上なら：S に新しく ${s2.length}（${s2.map((it) => `#${it.id}`).join(' ') || '-'}）・S から外れる ${o2.length}、分布 ${JSON.stringify(dist(g))}`);
    }
    console.log(`STRONG|外部 API：${JSON.stringify(dom0.usage?.() ?? {})}`);
    return;
  }

  // OpenAI の公式の使用量との照合（巡回 1 回につき 1 度。Admin key が無ければ飛ばす）。枠の使用量を公式まで上げてから AI 補足に入る
  if (mode === 'crawl') log((await reconcileOnce(e.OPENAI_ADMIN_KEY || undefined, (env as Env).AI_BUDGET_DB!)) ?? 'OpenAI の照合：OPENAI_ADMIN_KEY が無いので飛ばす');

  if (mode === 'offers') {
    // 確かめる用（書かない）：「相場と差が大きすぎる」の品目について、JAN の出品をまとめずに出す
    const tiersNow = await kvGet(cf, 'tiers');
    const items = tiersNow ? (JSON.parse(tiersNow) as { items: { why: string; c: { id: number; key: string; n: string } }[] }).items : [];
    const flagged = items.filter((x) => /相場と差/.test(x.why));
    log(`「相場と差が大きすぎる」: ${flagged.length} 件`);
    const d = domainFrom(env);
    for (const x of flagged) {
      const offers = (await d.offers?.(x.c.key)) ?? [];
      console.log(`OFFERS|#${x.c.id} ${x.c.key} ${x.c.n.slice(0, 40)}（${offers.length} 件）`);
      for (const o of offers.sort((a, b) => a.price - b.price)) {
        console.log(`OFFERS|  ${o.shop} ${o.price}円 送料${o.ship} 通常${o.regularPrice ?? '-'} 定価${o.listPrice ?? '-'} ${o.title.slice(0, 70)}`);
      }
    }
    return;
  }

  if (mode === 'scores' || mode === 'stats') {
    // 確かめる用（書かない）：前の採点と今の採点で Tier を比べる。最安の記録は、保存してある価格履歴から計算し直す。
    // stats は D1 を読むだけ（取り直しをしないので、Keepa・Yahoo! を呼ばない）
    const cur = scoringOf(domainFrom(env));
    const old: ScoringConfig = scoringConfig({ ...cur, weights: { D: 0.4, Q: 0.2, P: 0.15, V: 0.25 }, bonus: { ...cur.bonus, recAll: 0, rec90: 0, recMin: 0, yenMax: 0 }, tier: { ...cur.tier, minReviews: 0, minReal: 0 } });
    const rows = await buildRows(env, now);
    const hist = new Map((db.db.prepare('SELECT id, hist FROM products').all() as { id: number; hist: string }[]).map((r) => [r.id, JSON.parse(r.hist) as [number, number][]]));
    const items = rows.map((r) => {
      const m = JSON.parse(r.metrics) as Metrics;
      const h = hist.get(r.id) ?? [];
      const last = h[h.length - 1];
      if (last && m.usualSrc === 'history' && m.real >= cur.bonus.recMinReal) m.rec = recordOf(h.slice(0, -1), last[0], last[1], cur.bonus.recMinDays);
      return { id: r.id, genre: r.genre, m, ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, resale: r.resale, name: (r.ai && (JSON.parse(r.ai) as { name?: string }).name) || r.title };
    });
    // 価格の守り。① 保存してあるデータで全件（Amazon 3 倍・出品者 1 人の日・相場 1.5 倍・参考価格 1.2 倍・続いている値段）、
    // ② 点検パターン（A〜E）に当たる品と見張りの品は、出品と Keepa を取り直して refresh と同じ計算（assess）で採点し直す（書かない）
    const od = (await d1ReadAll(cf, 'offers_daily', `day >= '${jstDay(now - 200 * 86400)}'`)) as { product_id: number; day: string; seller: string; price: number; ship: number; regular_price: number | null; list_price: number | null; market_median: number | null; offers_n: number | null; reviews: number | null }[];
    console.log(`SCORES|offers_daily 200 日分 ${od.length} 行（30 日分 ${od.filter((o) => o.day >= jstDay(now - 30 * 86400)).length} 行）`);
    const byId = new Map<number, typeof od>();
    for (const o of od) byId.set(o.product_id, [...(byId.get(o.product_id) ?? []), o]);
    const lastDay = new Map<number, string>();
    for (const o of od) if ((lastDay.get(o.product_id) ?? '') < o.day) lastDay.set(o.product_id, o.day);
    const latest = new Map<number, typeof od>();
    for (const o of od) if (lastDay.get(o.product_id) === o.day) latest.set(o.product_id, [...(latest.get(o.product_id) ?? []), o]);
    const saleKv = await kvGet(cf, 'sale');
    const sale = saleKv ? JSON.parse(saleKv) : null;
    type It = (typeof items)[number];
    // 点検パターン：A 安値が 14 日以上続いているのに 30% 以上の割引、B 普段 > 参考価格 × 1.5、C 相場 > Yahoo! の最安 × 2、
    // D Amazon と Yahoo! の差が 3 倍超、E 普段 > 今日の相場 × 1.5
    const patterns = (it: It, h: [number, number][], rows: typeof od, mm: number | undefined, amz?: number, yah?: number) => {
      const out: string[] = [];
      const last = h[h.length - 1];
      const run = last ? h.slice(0, -1).filter(([d]) => d >= last[0] - 14) : [];
      if (last && run.length >= 14 && run.every(([, p]) => Math.abs(p / last[1] - 1) <= 0.03) && it.m.real >= 0.3) out.push('A');
      const list = rows.find((o) => o.seller === 'a')?.list_price;
      if (list && it.m.usual > list * 1.5) out.push('B');
      if (mm && yah && mm > yah * 2) out.push('C');
      if (amz && yah && Math.max(amz / yah, yah / amz) > 3) out.push('D');
      if (mm && it.m.usual > mm * 1.5) out.push('E');
      return out;
    };
    const ymin = (rows: typeof od) => { const y = rows.filter((o) => o.seller === 'y'); return y.length ? Math.min(...y.map((o) => o.price + o.ship)) : undefined; };
    const amzOf = (rows: typeof od) => { const x = rows.find((o) => o.seller === 'a'); return x ? x.price + x.ship : undefined; };
    const mmOf = (rows: typeof od) => rows.find((o) => o.seller !== 'a' && o.market_median)?.market_median ?? rows.find((o) => o.market_median)?.market_median ?? undefined;
    const patBefore = new Map<number, string[]>();
    for (const it of items) { const rows = latest.get(it.id) ?? []; patBefore.set(it.id, patterns(it, hist.get(it.id) ?? [], rows, mmOf(rows), amzOf(rows), ymin(rows))); }

    // ① 保存データで全件
    const rootOf = new Map((db.db.prepare('SELECT id, root_genre, leaf_genre, title FROM products').all() as { id: number; root_genre: string | null; leaf_genre: string | null; title: string }[]).map((r) => [r.id, r]));
    const cnt = { trustItems: 0, trustDays: 0, soloItems: 0, soloDays: 0 };
    const stored = items.map((it) => {
      const rows = latest.get(it.id);
      const h = hist.get(it.id) ?? [];
      if (!rows?.length || !h.length) return it;
      const last = h[h.length - 1];
      const other = rows.find((o) => o.seller !== 'a' && o.market_median)?.market_median ?? undefined;
      const cap = trustCap(other);
      const t1 = dropUntrusted(h.slice(0, -1), cap);
      if (t1.dropped) { cnt.trustItems++; cnt.trustDays += t1.dropped; }
      const mm = mmOf(rows);
      const offersN = rows.reduce((n, o) => n + (o.offers_n ?? 1), 0);
      const reviewsNow = rows.reduce((n, o) => Math.max(n, o.reviews ?? 0), 0);
      const t2 = dropSolo(t1.hist, dayInfoOf((byId.get(it.id) ?? []).filter((o) => o.day >= jstDay(now - 30 * 86400)), dayIndexOfDay), mm, offersN, { offers: 1, reviews: reviewsNow });
      if (t2.dropped) { cnt.soloItems++; cnt.soloDays += t2.dropped; }
      const amzList = rows.find((o) => o.seller === 'a')?.list_price ?? undefined;
      const regs = rows.map((o) => o.regular_price).filter((x): x is number => !!x && x <= cap).sort((p, q) => p - q);
      const lists = rows.map((o) => o.list_price).filter((x): x is number => !!x && x <= cap);
      const m2 = computeMetrics({
        hist: [...t2.hist, last], today: last[0], now: last[1], nowBody: last[1], marketMedian: mm,
        usualCap: usualCapOf(mm, offersN), listCap: listCapOf(listBaseOf(amzList, rows.filter((o) => o.seller !== 'a').map((o) => o.list_price), cap), isBookGenre(rootOf.get(it.id)?.root_genre, rootOf.get(it.id)?.leaf_genre, rootOf.get(it.id)?.title) ? LIST_CAP_BOOK : LIST_CAP_RATIO),
        regular: regs.length ? regs[Math.floor(regs.length / 2)] : undefined, listPrice: lists.length ? Math.max(...lists) : undefined,
        reviews: it.reviews, windows: windows(sale, last[0], sale ? dayIndex(sale.start) : undefined)
      }, cur);
      if ((e.SCORES_DEBUG ?? '149,69').split(',').map(Number).includes(it.id)) {
        const h2 = [...t2.hist, last];
        const near = h2.slice(0, -1).filter(([d, p]) => d >= last[0] - 28 && p <= last[1] * 1.06);
        console.log(`SCORES|DEBUG #${it.id} 今 ${last[1]}円（日 ${last[0]}） 本番 普段 ${it.m.usual}円 ${it.m.ub?.how ?? '-'} 割引 ${(it.m.real * 100).toFixed(0)}% → 計算し直し 普段 ${m2.usual}円 ${m2.ub?.how ?? '-'} cap ${m2.usualCapped ?? '-'} stable ${!!m2.usualStable} 割引 ${(m2.real * 100).toFixed(0)}% 相場 ${mm ?? '-'} 出品 ${offersN} 外した日 ${t1.dropped}+${t2.dropped} 直近 28 日の記録 ${h2.filter(([d]) => d >= last[0] - 28).length} 日・今の 1.06 倍以下 ${near.length} 日`);
        console.log(`SCORES|DEBUG #${it.id} 直近 35 日 ${JSON.stringify(h2.filter(([d]) => d >= last[0] - 35).map(([d, p]) => `${d - last[0]}:${p}`))}`);
      }
      if (!t1.dropped && !t2.dropped && !m2.usualCapped && !m2.usualStable && !m2.ub?.promo) return it;
      return { ...it, m: { ...m2, Q: it.m.Q, P: it.m.P }, hist2: [...t2.hist, last] };
    });

    // ② 取り直し（Keepa・Yahoo! を呼ぶ。Keepa は 1 件おおむね 1 トークン）
    const watchTrust = (e.SCORES_TRUST ?? '678,64,105,58').split(',').map(Number);
    const liveIds = [...new Set([...watchTrust, ...items.filter((it) => patBefore.get(it.id)!.length).map((it) => it.id)])].slice(0, mode === 'stats' ? 0 : Number(e.SCORES_LIVE_MAX ?? 120));
    const dom = domainFrom(env);
    const live = new Map<number, { m: Metrics; mm?: number; amz?: number; yah?: number; g?: NonNullable<Awaited<ReturnType<typeof dom.collect>>['guard']>; a: Awaited<ReturnType<typeof assess>>['guard'] }>();
    for (const id of liveIds) {
      const p = db.db.prepare('SELECT id, item_key, title, image, root_genre, leaf_genre, first_seen, hist, ai FROM products WHERE id = ?').get(id) as ProductRow | undefined;
      if (!p) continue;
      try {
        const col = await dom.collect(p.item_key);
        if (!col.sellers.length) continue;
        const r = await assess(env, dom, p, col, now);
        const eff = (k: string) => { const s = col.sellers.find((x) => x.seller === k); return s ? s.price + s.ship : undefined; };
        live.set(id, { m: r.m, mm: col.marketMedian, amz: eff('a'), yah: eff('y'), g: col.guard, a: r.guard });
      } catch (err) { log(`取り直し #${id}: ${redact(String(err))}`); }
    }
    const fixed = stored.map((it) => { const l = live.get(it.id); return l ? { ...it, m: l.m } : it; });
    console.log(`SCORES|取り直しの外部 API: ${JSON.stringify(dom.usage?.() ?? {})}`);
    const patAfter = new Map<number, string[]>();
    for (const it of fixed) {
      const l = live.get(it.id);
      const rows = latest.get(it.id) ?? [];
      const h = (it as { hist2?: [number, number][] }).hist2 ?? hist.get(it.id) ?? [];
      patAfter.set(it.id, l ? patterns(it, h, rows, l.mm, l.amz, l.yah) : patterns(it, h, rows, mmOf(rows), amzOf(rows), ymin(rows)));
    }
    const pc = (m: Map<number, string[]>) => Object.fromEntries('ABCDE'.split('').map((k) => [k, [...m.values()].filter((v) => v.includes(k)).length]));
    console.log(`SCORES|点検パターン 前 ${JSON.stringify(pc(patBefore))} 当たる品 ${[...patBefore.values()].filter((v) => v.length).length}`);
    console.log(`SCORES|点検パターン 後 ${JSON.stringify(pc(patAfter))} 当たる品 ${[...patAfter.values()].filter((v) => v.length).length}`);
    const ls = [...live.values()];
    const sumG = (k: 'own' | 'sellerOk' | 'sellerWeakKept' | 'dropped') => ls.reduce((n, l) => n + (l.g?.[k] ?? 0), 0);
    console.log(`SCORES|取り直し ${live.size} / ${liveIds.length} 件（Keepa・Yahoo! を呼んだ品）`);
    console.log(`SCORES|Amazon 3 倍ルール（保存データ）：${cnt.trustItems} 品 ${cnt.trustDays} 日を外す`);
    console.log(`SCORES|追加2-2 出品者 1 人の日：保存データ ${cnt.soloItems} 品 ${cnt.soloDays} 日、取り直し ${ls.filter((l) => l.a.solo).length} 品 ${ls.reduce((n, l) => n + l.a.solo, 0)} 日`);
    const rule = (f: (m: Metrics) => boolean) => `${items.filter((it) => f(it.m)).length}→${fixed.filter((it) => f(it.m)).length}`;
    console.log(`SCORES|追加3-1 続いている値段を普段に（前→後）：${rule((m) => !!m.usualStable)}`);
    console.log(`SCORES|追加3-2 参考価格 1.2 倍で抑えた：${rule((m) => m.usualCapped === 'list')}`);
    console.log(`SCORES|値下げの繰り返し（安い日の値段を普段に）：${rule((m) => !!m.ub?.promo)}`);
    console.log(`SCORES|追加3-5（追加2-1）相場 1.5 倍で抑えた：${rule((m) => m.usualCapped === 'market')}`);
    console.log(`SCORES|追加3-3・追加4 Keepa の過去の日（取り直し分）：本体 ${sumG('own')}・出品者 裏付けあり ${sumG('sellerOk')}・裏付けなしで相場が裏付け ${sumG('sellerWeakKept')}・外した ${sumG('dropped')} 日（外した品 ${ls.filter((l) => l.g?.dropped).length}）`);
    console.log(`SCORES|追加4-3 今の Amazon の出品者価格を比べなかった品 ${ls.filter((l) => l.g?.weakNowDropped).length}`);
    console.log(`SCORES|追加3-4 同じ入数だけの相場で中央値が 5% 以上変わった品 ${liveIds.filter((id) => { const l = live.get(id); const o = mmOf(latest.get(id) ?? []); return l?.mm && o && Math.abs(l.mm / o - 1) >= 0.05; }).length}（取り直し分）`);
    // 普段の価格の出どころ（後）：本体 → 出品者の裏付けあり → 相場
    const srcOf = (id: number, m: Metrics) => {
      if (m.usualSrc === 'market') return '相場';
      const l = live.get(id);
      if (!l?.g) return '本体・自前（取り直していない）';
      const base = windows(sale, dayIndex(now), sale ? dayIndex(sale.start) : undefined).baseline;
      const sd = l.g.sellerDays.map((t) => dayIndex(t)).filter((d) => d >= base[0] && d < base[1]).length;
      return sd * 2 > base[1] - base[0] ? '出品者（裏付けあり）' : '本体・自前';
    };
    const tally = (xs: string[]) => xs.reduce((o: Record<string, number>, k) => { o[k] = (o[k] ?? 0) + 1; return o; }, {});
    console.log(`SCORES|普段の出どころ 前 ${JSON.stringify(tally(items.map((it) => it.m.usualSrc === 'market' ? '相場' : '履歴')))}`);
    console.log(`SCORES|普段の出どころ 後 ${JSON.stringify(tally(fixed.map((it) => srcOf(it.id, it.m))))}`);
    console.log(`SCORES|普段の出どころが変わった（取り直し分）${JSON.stringify(tally(liveIds.filter((id) => live.has(id)).map((id) => `${items.find((i) => i.id === id)!.m.usualSrc === 'market' ? '相場' : '履歴'}→${srcOf(id, live.get(id)!.m)}`)))}`);
    const a = finalize(items, old), b0 = finalize(items, cur), b = finalize(fixed, cur);
    const dist = (f: typeof a) => { const c: Record<string, number> = { S: 0, A: 0, B: 0, C: 0, T: 0 }; for (const v of f.values()) c[v.tier]++; return c; };
    console.log(`SCORES|追加2-3 盛り（TRAP hike）：前 ${items.filter((it) => it.m.trap?.kind === 'hike').length} → 後 ${fixed.filter((it) => it.m.trap?.kind === 'hike').length}（TRAP 全体 ${items.filter((it) => it.m.trap).length} → ${fixed.filter((it) => it.m.trap).length}）`);
    for (const k of 'ABCDE') {
      const xs = items.filter((it) => patBefore.get(it.id)!.includes(k)).slice(0, 5);
      console.log(`SCORES|パターン ${k} の例`);
      for (const x of xs) {
        const y = fixed.find((i) => i.id === x.id)!;
        console.log(`SCORES|  #${x.id} 普段 ${x.m.usual}→${y.m.usual}円 割引 ${(x.m.real * 100).toFixed(0)}%→${(y.m.real * 100).toFixed(0)}% Tier ${b0.get(x.id)!.tier}→${b.get(x.id)!.tier} 後のパターン ${patAfter.get(x.id)!.join('') || '-'}${live.has(x.id) ? '' : '（取り直していない）'} | ${String(x.name).slice(0, 28)}`);
      }
    }
    for (const id of watchTrust) {
      const x = items.find((i) => i.id === id), y = fixed.find((i) => i.id === id);
      if (!x || !y) { console.log(`SCORES|  #${id} 読み込んだ行に無い`); continue; }
      console.log(`SCORES|  #${id} ${a.get(id)!.tier}（今の本番の採点）→ ${b0.get(id)!.tier}（この PR・守りの前）→ ${b.get(id)!.tier}（守りの後） 割引 ${(x.m.real * 100).toFixed(0)}%→${(y.m.real * 100).toFixed(0)}% 普段 ${x.m.usual}→${y.m.usual}円 基準 ${y.m.usualSrc} 傾向 ${x.m.trend}→${y.m.trend} | ${String(x.name).slice(0, 30)}`);
    }
    // S・A から外れた品（今の本番の採点 → この版）と、点検パターン E（普段 > その日の相場 × 1.5）の S・A
    const pct = (r: number) => `${(r * 100).toFixed(0)}%`;
    const outSA = fixed.filter((y) => 'SA'.includes(b0.get(y.id)!.tier) && !'SA'.includes(b.get(y.id)!.tier));
    console.log(`SCORES|S・A から外れた ${outSA.length} 件（S から ${outSA.filter((y) => b0.get(y.id)!.tier === 'S').length}）`);
    for (const y of outSA.slice(0, 15)) {
      const x = items.find((i) => i.id === y.id)!;
      console.log(`SCORES|  #${y.id} ${b0.get(y.id)!.tier}→${b.get(y.id)!.tier} 割引 ${pct(x.m.real)}→${pct(y.m.real)} 普段 ${x.m.usual}→${y.m.usual}円（${y.m.ub?.how ?? '-'}） | ${String(y.name).slice(0, 30)}`);
    }
    for (const [label, pat, fin, list] of [['今の本番', patBefore, b0, items], ['この版', patAfter, b, fixed]] as const) {
      const es = list.filter((it) => pat.get(it.id)!.includes('E') && 'SA'.includes(fin.get(it.id)!.tier));
      console.log(`SCORES|パターン E の S・A（${label}）：${es.length} 件（S ${es.filter((it) => fin.get(it.id)!.tier === 'S').length}・A ${es.filter((it) => fin.get(it.id)!.tier === 'A').length}）、E 全体 ${list.filter((it) => pat.get(it.id)!.includes('E')).length} 件`);
      for (const it of es.slice(0, 10)) {
        const mm = mmOf(latest.get(it.id) ?? []);
        console.log(`SCORES|  #${it.id} ${fin.get(it.id)!.tier} 普段 ${it.m.usual}円 相場 ${mm ?? '-'}円 割引 ${pct(it.m.real)}（${it.m.ub?.how ?? '-'}） | ${String(it.name).slice(0, 30)}`);
      }
      const sr = list.filter((it) => fin.get(it.id)!.tier === 'S').map((it) => it.m.real).sort((p, q) => p - q);
      if (sr.length) console.log(`SCORES|S の割引（${label}）：${sr.length} 件、最小 ${pct(sr[0])}、中央値 ${pct(sr[Math.floor(sr.length / 2)])}`);
    }
    // 大点検の 3 点（読むだけ）：量あたりの価格・参考価格 1.2 倍・相場 1.5 倍が、なぜ残っているか
    {
      const T33 = Date.parse('2026-12-04T02:21:35Z') / 1000, T32 = Date.parse('2026-12-04T02:38:53Z') / 1000;
      const prows = new Map((db.db.prepare('SELECT id, last_refresh, card, ai, leaf_genre, title, root_genre FROM products').all() as { id: number; last_refresh: number | null; card: string | null; ai: string | null; leaf_genre: string | null; title: string; root_genre: string | null }[]).map((r) => [r.id, r]));
      const age = (id: number) => { const lr = prows.get(id)?.last_refresh ?? 0; return lr ? `${((now - lr) / 3600).toFixed(1)}h前` : '未'; };
      const tierB = (id: number) => b.get(id)?.tier ?? '-';
      // ① 量あたり
      const u1 = fixed.flatMap((it) => {
        const p = prows.get(it.id); if (!p?.card) return [];
        const ct = (JSON.parse(p.card) as { ct?: { n: number; u: string } }).ct;
        if (!ct || (ct.u !== 'ml' && ct.u !== 'g')) return [];
        const kind = p.ai ? (JSON.parse(p.ai) as { kind?: string }).kind : undefined;
        if (contentShown(ct, { kind, leaf: p.leaf_genre, title: p.title })) return [];
        return [{ it, p, ct, kind, stale: (p.last_refresh ?? 0) < T33 }];
      });
      console.log(`SCORES|AUDIT 量あたり（ml・g）を出しているが今の決まりでは出さない品 ${u1.length} 件（S/A ${u1.filter((x) => 'SA'.includes(tierB(x.it.id))).length}）、#33 より前の取り直しのまま ${u1.filter((x) => x.stale).length} 件`);
      for (const x of u1.slice(0, 8)) console.log(`SCORES|  #${x.it.id} ${tierB(x.it.id)} ${x.ct.n}${x.ct.u} 種類 ${x.kind ?? '-'} ジャンル ${x.p.leaf_genre ?? '-'} 取り直し ${age(x.it.id)} | ${String(x.it.name).slice(0, 24)}`);
      // 決まりの方で漏れる品（今の決まりでも出す ml・g の品のうち、種類が消耗品でない）
      const u2 = fixed.flatMap((it) => {
        const p = prows.get(it.id); if (!p?.card) return [];
        const ct = (JSON.parse(p.card) as { ct?: { n: number; u: string } }).ct;
        if (!ct) return [];
        const kind = p.ai ? (JSON.parse(p.ai) as { kind?: string }).kind : undefined;
        return contentShown(ct, { kind, leaf: p.leaf_genre, title: p.title }) ? [{ it, p, ct, kind }] : [];
      });
      console.log(`SCORES|AUDIT 今の決まりでも量あたりを出す品 ${u2.length} 件 単位 ${JSON.stringify(tally(u2.map((x) => x.ct.u)))} 種類 ${JSON.stringify(tally(u2.map((x) => x.kind ?? '(なし)')))}`);
      for (const x of u2.filter((x) => (x.ct.u === 'ml' || x.ct.u === 'g') && !x.kind).slice(0, 15)) console.log(`SCORES|  種類なし #${x.it.id} ${tierB(x.it.id)} ${x.ct.n}${x.ct.u} ジャンル ${x.p.leaf_genre ?? '-'} | ${String(x.it.name).slice(0, 24)}`);
      // ② 参考価格の 1.2 倍
      const fx = new Map(fixed.map((it) => [it.id, it]));
      const l1 = items.flatMap((it) => {
        const rows = latest.get(it.id) ?? [];
        const lists = rows.map((o) => o.list_price).filter((x): x is number => !!x);
        if (!lists.length || it.m.trap) return [];
        const lmax = Math.max(...lists), lmin = Math.min(...lists);
        if (it.m.usual <= lmin * 1.2) return [];
        const amz = rows.find((o) => o.seller === 'a')?.list_price ?? undefined;
        const why = !amz ? 'Amazon の参考価格なし（他店のだけ）' : it.m.usualCapped === 'list' ? '抑えた後も上（今の価格が上限より高い）' : (prows.get(it.id)?.last_refresh ?? 0) < T32 ? '#32 より前の取り直しのまま' : amz * 1.2 / 1.2 < (hist.get(it.id)?.slice(-1)[0]?.[1] ?? 0) / 2 ? '参考価格が今の半分未満で使わない' : it.m.usual <= amz * 1.2 ? 'Amazon 以外の参考価格の方が安い' : 'その他';
        return [{ it, lmin, lmax, amz, why, ok: fx.get(it.id)!.m.usual <= lmin * 1.2 }];
      });
      console.log(`SCORES|AUDIT 普段 > 参考価格 × 1.2 ${l1.length} 件（S/A ${l1.filter((x) => 'SA'.includes(tierB(x.it.id))).length}） 理由 ${JSON.stringify(tally(l1.map((x) => x.why)))}、保存データで計算し直すと収まる ${l1.filter((x) => x.ok).length} 件`);
      for (const x of l1.slice().sort((p, q) => 'SABCT'.indexOf(tierB(p.it.id)) - 'SABCT'.indexOf(tierB(q.it.id))).slice(0, 10)) console.log(`SCORES|  #${x.it.id} ${tierB(x.it.id)} 普段 ${x.it.m.usual}円 参考 ${x.lmin}〜${x.lmax}円（Amazon ${x.amz ?? '-'}） ${x.it.m.ub?.how ?? '-'} ${x.why} ジャンル ${prows.get(x.it.id)?.root_genre ?? '-'} 取り直し ${age(x.it.id)} | ${String(x.it.name).slice(0, 24)}`);
      // ③ 相場の 1.5 倍
      const m1 = items.flatMap((it) => {
        const rows = latest.get(it.id) ?? [];
        const mm = mmOf(rows);
        if (!mm || it.m.trap || it.m.usual <= mm * 1.5) return [];
        const offersN = rows.reduce((n, o) => n + (o.offers_n ?? 1), 0);
        const why = it.m.usualSrc === 'market' ? '普段が相場基準（参考価格・通常価格）' : offersN < 3 ? `出品 ${offersN} 件（3 件未満で上限なし）` : it.m.usualCapped ? '抑えた後も上（今の価格が上限より高い）' : (prows.get(it.id)?.last_refresh ?? 0) < T32 ? '#32 より前の取り直しのまま' : 'その他';
        return [{ it, mm, offersN, why, ok: fx.get(it.id)!.m.usual <= mm * 1.5 }];
      });
      console.log(`SCORES|AUDIT 普段 > 相場 × 1.5 ${m1.length} 件（S/A ${m1.filter((x) => 'SA'.includes(tierB(x.it.id))).length}） 理由 ${JSON.stringify(tally(m1.map((x) => x.why)))}、保存データで計算し直すと収まる ${m1.filter((x) => x.ok).length} 件`);
      for (const x of m1.slice().sort((p, q) => 'SABCT'.indexOf(tierB(p.it.id)) - 'SABCT'.indexOf(tierB(q.it.id))).slice(0, 10)) console.log(`SCORES|  #${x.it.id} ${tierB(x.it.id)} 普段 ${x.it.m.usual}円 相場 ${x.mm}円 出品 ${x.offersN} 件 ${x.it.m.usualSrc}/${x.it.m.ub?.how ?? '-'} ${x.why} 取り直し ${age(x.it.id)} | ${String(x.it.name).slice(0, 24)}`);
      {
        const bpn = finalize(items, scoringConfig({ ...cur, weak: { ...cur.weak, on: false } }));
        const sa = items.filter((it) => 'SA'.includes(bpn.get(it.id)!.tier));
        const ag = (it: (typeof items)[number]) => (now - (prows.get(it.id)?.last_refresh ?? 0)) / 3600;
        console.log(`SCORES|AUDIT S/A ${sa.length} 件の取り直しからの時間：1 時間以内 ${sa.filter((it) => ag(it) <= 1).length}・1〜3 時間 ${sa.filter((it) => ag(it) > 1 && ag(it) <= 3).length}・3〜6 時間 ${sa.filter((it) => ag(it) > 3 && ag(it) <= 6).length}・6 時間超 ${sa.filter((it) => ag(it) > 6).length}（S ${sa.filter((it) => bpn.get(it.id)!.tier === 'S' && ag(it) > 1).length} 件が 1 時間超） 例 ${sa.filter((it) => ag(it) > 1).sort((p, q) => ag(q) - ag(p)).slice(0, 8).map((it) => `#${it.id}(${bpn.get(it.id)!.tier},${ag(it).toFixed(1)}h)`).join(' ')}`);
      }
      console.log(`SCORES|AUDIT 取り直しの古さ：#32 より前 ${[...prows.values()].filter((p) => (p.last_refresh ?? 0) < T32).length} / ${prows.size} 件、6 時間超 ${[...prows.values()].filter((p) => now - (p.last_refresh ?? 0) > 6 * 3600).length} 件`);
    }
    // 根拠の弱い普段（weak）：入れる前（weak off）と比べる
    {
      const bw = finalize(fixed, scoringConfig({ ...cur, weak: { ...cur.weak, on: false } }));
      // この PR 全体：今の本番（保存してある採点・weak なし）→ この PR（保存データで計算し直し・weak あり）
      const bp = finalize(items, scoringConfig({ ...cur, weak: { ...cur.weak, on: false } }));
      // 案 A（相場基準・1 店は B まで、定価で売る品の相場の差は割引 0）の前後：今の本番（#43）→ 案 A
      {
        const pre = finalize(fixed.map((it) => ({ ...it, resale: false })), scoringConfig({ ...cur, weak: { ...cur.weak, marketSoloB: false } }));
        const mvA = fixed.filter((it) => pre.get(it.id)!.tier !== b.get(it.id)!.tier);
        console.log(`SCORES|案A ${JSON.stringify(dist(pre))} → ${JSON.stringify(dist(b))}、Tier が動いた ${mvA.length} 件 ${JSON.stringify(tally(mvA.map((it) => `${pre.get(it.id)!.tier}→${b.get(it.id)!.tier}`)))}、定価で割引 0 にした ${[...b.values()].filter((v) => v.resale).length} 件`);
        for (const it of mvA.filter((x) => 'SA'.includes(pre.get(x.id)!.tier) || 'SA'.includes(b.get(x.id)!.tier)).slice(0, 25)) console.log(`SCORES|  案A #${it.id} ${pre.get(it.id)!.tier}→${b.get(it.id)!.tier}${b.get(it.id)!.resale ? ' 定価' : ''} 割引 ${pct(it.m.real)} ${it.m.usualSrc} 店 ${it.shops ?? '-'} | ${String(it.name).slice(0, 28)}`);
      }
      const mv = fixed.filter((it) => bp.get(it.id)!.tier !== b.get(it.id)!.tier);
      console.log(`SCORES|PR 全体 本番 ${JSON.stringify(dist(bp))} → この PR ${JSON.stringify(dist(b))}、Tier が動いた ${mv.length} 件 ${JSON.stringify(tally(mv.map((it) => `${bp.get(it.id)!.tier}→${b.get(it.id)!.tier}`)))}`);
      const why = (it: (typeof fixed)[number]) => b.get(it.id)!.weak ? `weak:${b.get(it.id)!.weak}` : it.m.usualCapped ? `cap:${it.m.usualCapped}` : '枠の繰り上がり・その他';
      console.log(`SCORES|PR 全体 動いた理由 ${JSON.stringify(tally(mv.map(why)))}`);
      const inSA = mv.filter((it) => 'SA'.includes(b.get(it.id)!.tier) && (!'SA'.includes(bp.get(it.id)!.tier) || (b.get(it.id)!.tier === 'S' && bp.get(it.id)!.tier === 'A')));
      console.log(`SCORES|PR 全体 S/A に新しく入る（S への昇格を含む） ${inSA.length} 件`);
      for (const it of inSA) { const x = items.find((i) => i.id === it.id)!; console.log(`SCORES|  IN #${it.id} ${bp.get(it.id)!.tier}→${b.get(it.id)!.tier} 割引 ${pct(x.m.real)}→${pct(it.m.real)} 普段 ${it.m.usual}円（${it.m.usualSrc}/${it.m.ub?.how ?? '-'}） 店 ${it.shops ?? '-'} レビュー ${it.reviews} | ${String(it.name).slice(0, 30)}`); }
      for (const it of mv.filter((x) => 'SA'.includes(bp.get(x.id)!.tier) && !b.get(x.id)!.weak).slice(0, 12)) {
        const x = items.find((i) => i.id === it.id)!;
        console.log(`SCORES|  #${it.id} ${bp.get(it.id)!.tier}→${b.get(it.id)!.tier} ${why(it)} 割引 ${pct(x.m.real)}→${pct(it.m.real)} 普段 ${x.m.usual}→${it.m.usual}円 | ${String(it.name).slice(0, 28)}`);
      }
      const ws = fixed.filter((it) => b.get(it.id)!.weak);
      const kinds = tally(ws.map((it) => b.get(it.id)!.weak!));
      console.log(`SCORES|WEAK 当たる品 ${ws.length} 件 ${JSON.stringify(kinds)}（spread ${cur.weak.spread} 倍・相場 1 店 ${pct(cur.weak.marketSoloMaxReal)} 超・相場 ${pct(cur.marketOnlyMaxReal)} 超）`);
      console.log(`SCORES|WEAK Tier の動き ${JSON.stringify(tally(ws.map((it) => `${bw.get(it.id)!.tier}→${b.get(it.id)!.tier}`)))}`);
      console.log(`SCORES|WEAK 全体 off ${JSON.stringify(dist(bw))} → on ${JSON.stringify(dist(b))}`);
      const other = fixed.filter((it) => !b.get(it.id)!.weak && bw.get(it.id)!.tier !== b.get(it.id)!.tier);
      console.log(`SCORES|WEAK 当たらないのに Tier が動いた品（枠の繰り上がり） ${other.length} 件 ${JSON.stringify(tally(other.map((it) => `${bw.get(it.id)!.tier}→${b.get(it.id)!.tier}`)))}`);
      const ex = [...ws].sort((p, q) => 'SABCT'.indexOf(bw.get(p.id)!.tier) - 'SABCT'.indexOf(bw.get(q.id)!.tier) || q.m.real - p.m.real);
      for (const it of (['spread', 'marketSolo', 'marketFar'] as const).flatMap((k) => ex.filter((x) => b.get(x.id)!.weak === k).slice(0, 6))) {
        const sp = it.m.low > 0 ? (it.m.high / it.m.low).toFixed(1) : '-';
        console.log(`SCORES|  #${it.id} ${b.get(it.id)!.weak} ${bw.get(it.id)!.tier}→${b.get(it.id)!.tier} 割引 ${pct(it.m.real)} 普段 ${it.m.usual}円（${it.m.usualSrc}/${it.m.ub?.how ?? '-'}） 店 ${it.shops ?? '-'} レビュー ${it.reviews} 最高/最安 ${sp} | ${String(it.name).slice(0, 30)}`);
      }
      // しきい値の目安：相場基準・1 店の割引の分布、履歴基準・1 店・レビュー 0 の最高/最安の分布（割引 30% 以上、TRAP 以外）
      const ms = fixed.filter((it) => !it.m.trap && it.m.usualSrc === 'market' && (it.shops ?? 1) <= 1 && it.m.real > 0);
      console.log(`SCORES|WEAK 相場・1 店の割引 ${ms.length} 件 ${JSON.stringify(Object.fromEntries([0.1, 0.2, 0.3, 0.4, 0.5].map((t) => [`>${t * 100}%`, ms.filter((it) => it.m.real > t).length])))}`);
      const hs = fixed.filter((it) => !it.m.trap && it.m.usualSrc === 'history' && (it.shops ?? 1) <= 1 && it.reviews === 0 && it.m.real >= 0.3 && it.m.low > 0);
      console.log(`SCORES|WEAK 履歴・1 店・レビュー 0・割引 30% 以上 ${hs.length} 件 最高/最安 ${JSON.stringify(Object.fromEntries([1.5, 2, 2.5, 3, 4].map((t) => [`>=${t}`, hs.filter((it) => it.m.high / it.m.low >= t).length])))}`);
      const big = fixed.filter((it) => !it.m.trap && it.m.real >= 0.3);
      console.log(`SCORES|WEAK 割引 30% 以上（TRAP 以外） ${big.length} 件のうち weak ${big.filter((it) => b.get(it.id)!.weak).length} 件`);
    }
    console.log(`SCORES|後（守りの前） ${JSON.stringify((() => { const c: Record<string, number> = { S: 0, A: 0, B: 0, C: 0, T: 0 }; for (const v of b0.values()) c[v.tier]++; return c; })())}`);
    items.splice(0, items.length, ...fixed);
    console.log(`SCORES|件数 ${items.length}（今日 ${dayIndex(now)}）`);
    console.log(`SCORES|前 ${JSON.stringify(dist(a))}`);
    console.log(`SCORES|後 ${JSON.stringify(dist(b))}`);
    // レビュー 0 件の上限（B 止まり）だけの効き目：上限なしの今の採点と比べる
    const nr = finalize(items, scoringConfig({ ...cur, tier: { ...cur.tier, minReviews: 0 } }));
    const capped = items.filter((it) => it.reviews === 0 && ['S', 'A'].includes(nr.get(it.id)!.tier) && b.get(it.id)!.tier === 'B');
    console.log(`SCORES|後（レビュー0件の上限なし） ${JSON.stringify(dist(nr))}`);
    console.log(`SCORES|レビュー0件: ${items.filter((it) => it.reviews === 0).length} 件、うち上限で B に止めた ${capped.length} 件 ${JSON.stringify(capped.reduce((o, it) => { const k = nr.get(it.id)!.tier; o[k] = (o[k] ?? 0) + 1; return o; }, {} as Record<string, number>))}`);
    for (const it of capped.slice(0, 15)) console.log(`SCORES|  #${it.id} ${nr.get(it.id)!.tier}→B ${it.name.slice(0, 36)}`);
    const recs = items.filter((x) => x.m.rec);
    console.log(`SCORES|最安の記録 ${recs.length} 件: ${JSON.stringify(recs.reduce((o: Record<string, number>, x) => { const l = recLabel(x.m.rec)!.replace(/^\d+日ぶり/, 'N日ぶり'); o[l] = (o[l] ?? 0) + 1; return o; }, {}))}`);
    const ord = 'SABCT';
    const line = (x: (typeof items)[number]) => {
      const p = a.get(x.id)!, n = b.get(x.id)!;
      return `SCORES|#${x.id} ${p.tier}→${n.tier} S ${p.S.toFixed(1)}→${n.S.toFixed(1)} D ${x.m.D.toFixed(0)}→${n.D.toFixed(0)} Q ${x.m.Q.toFixed(0)} P ${x.m.P.toFixed(0)} V ${n.V.toFixed(0)} 割引 ${(x.m.real * 100).toFixed(0)}% 普段 ${x.m.usual}円 基準 ${x.m.usualSrc} 記録 ${recLabel(x.m.rec) ?? '-'} 加点 rec+${recBonus(x.m, cur).toFixed(1)} 円+${yenBonus(x.m, cur).toFixed(1)} | ${String(x.name).slice(0, 36)} | ${n.reason}`;
    };
    // S の割引の幅（加点で小さな割引が S に入っていないか）
    const sReal = items.filter((x) => b.get(x.id)!.tier === 'S').map((x) => x.m.real).sort((p, q) => p - q);
    if (sReal.length) console.log(`SCORES|S ${sReal.length} 件の割引：最小 ${(sReal[0] * 100).toFixed(0)}%、中央値 ${(sReal[Math.floor(sReal.length / 2)] * 100).toFixed(0)}%、15% 未満 ${sReal.filter((r) => r < 0.15).length} 件`);
    // 上がった・下がった：Tier の段数、同じなら総合点の差の大きい順
    const step = (x: (typeof items)[number]) => ord.indexOf(a.get(x.id)!.tier) - ord.indexOf(b.get(x.id)!.tier);
    const dS = (x: (typeof items)[number]) => b.get(x.id)!.S - a.get(x.id)!.S;
    const moved = items.filter((x) => step(x) !== 0);
    const up = moved.filter((x) => step(x) > 0).sort((x, y) => step(y) - step(x) || dS(y) - dS(x));
    const down = moved.filter((x) => step(x) < 0).sort((x, y) => step(x) - step(y) || dS(x) - dS(y));
    console.log(`SCORES|Tier が変わった ${moved.length} 件（上がった ${up.length}・下がった ${down.length}）`);
    console.log('SCORES|上がった上位 10 件');
    for (const x of up.slice(0, 10)) console.log(line(x));
    console.log('SCORES|下がった上位 10 件');
    for (const x of down.slice(0, 10)) console.log(line(x));
    const watch = (e.SCORES_WATCH ?? '').split(',').map(Number).filter(Boolean);
    if (watch.length) {
      console.log('SCORES|見張り（包装違いだった品目）');
      for (const id of watch) { const x = items.find((i) => i.id === id); console.log(x ? line(x) : `SCORES|#${id} 読み込んだ行に無い`); }
    }
    return;
  }

  if (mode === 'enricheval') {
    // enrich v2 の確かめ（読むだけ。D1・KV には書かない）。性質の違う品目を 6 組から選び、事実を取り直して
    // v2 で作り、今の AI 情報（v1）と並べた Markdown を EVAL| の行で出す（docs/enrich-eval.md の元）
    const key = env.OPENAI_API_KEY;
    if (!key) throw new Error('OPENAI_API_KEY がありません');
    const per = Number(e.EVAL_PER_GROUP ?? 5);
    const effort = (env.OPENAI_EFFORT || 'low') as Effort;
    const d = domainFrom(env);
    const groups: [string, string][] = [
      ['TRAP', "json_extract(metrics, '$.trap') IS NOT NULL"],
      // 実体のない物は AI の判定が少ないので、商品名・ジャンルの語でも拾う
      ['実体なし', "json_extract(ai, '$.virtual') = 1 OR title LIKE '%レンタル%' OR title LIKE '%ギフト券%' OR title LIKE '%ギフトカード%' OR title LIKE '%データチャージ%' OR title LIKE '%ダウンロード版%' OR title LIKE '%利用券%' OR title LIKE '%延長保証%' OR leaf_genre LIKE '%レンタル%' OR leaf_genre LIKE '%ギフト券%'"],
      ['付属品', "json_extract(ai, '$.accessory') = 1"],
      ['Amazonのみ', "json_array_length(card, '$.sh') = 1 AND json_extract(card, '$.sh[0].k') = 'a'"],
      ['Yahooのみ', "json_array_length(card, '$.sh') = 1 AND json_extract(card, '$.sh[0].k') = 'y'"],
      ['通常', "json_array_length(card, '$.sh') >= 2 AND json_extract(metrics, '$.trap') IS NULL AND COALESCE(json_extract(ai, '$.virtual'), 0) = 0 AND COALESCE(json_extract(ai, '$.accessory'), 0) = 0"]
    ];
    type Row = { id: number; item_key: string; title: string; root_genre: string | null; leaf_genre: string | null; card: string; ai: string; detail: string | null; metrics: string | null };
    const picked: [string, Row][] = [];
    const seen = new Set<number>();
    // EVAL_IDS（「id:組,id:組…」）があれば、その品目だけを並び順どおりに使う（前回と同じ品目で比べ直すため）
    const ids = (e.EVAL_IDS ?? '').split(',').map((x: string) => x.trim()).filter(Boolean).map((x: string) => {
      const [id, g] = x.split(':');
      return [Number(id), g?.trim() || '指定'] as const;
    }).filter(([id]: readonly [number, string]) => id > 0);
    for (const [id, g] of ids) {
      const r = db.db.prepare('SELECT id, item_key, title, root_genre, leaf_genre, card, ai, detail, metrics FROM products WHERE id = ? AND ai IS NOT NULL AND card IS NOT NULL').get(id) as Row | undefined;
      if (r && !seen.has(r.id)) { seen.add(r.id); picked.push([g, r]); } else log(`  #${id} が見つからない（AI 情報・カードが無い）`);
    }
    if (ids.length) log(`指定の品目: ${picked.length}/${ids.length} 件`);
    for (const [g, where] of ids.length ? [] : groups) {
      // ジャンルが偏らないよう、ジャンルごとの順位で並べてから上位を取る
      const rows = db.db.prepare(
        `SELECT id, item_key, title, root_genre, leaf_genre, card, ai, detail, metrics FROM products
          WHERE ai IS NOT NULL AND card IS NOT NULL AND metrics IS NOT NULL AND last_refresh > ? AND (${where})
          ORDER BY ROW_NUMBER() OVER (PARTITION BY root_genre ORDER BY json_extract(metrics, '$.D') DESC), json_extract(metrics, '$.D') DESC LIMIT ?`
      ).all(now - 3 * 86400, per * 3) as Row[];
      let n = 0;
      for (const r of rows) if (n < per && !seen.has(r.id)) { seen.add(r.id); picked.push([g, r]); n++; }
      log(`組 ${g}: ${n} 件`);
    }
    // 足りない組の分は「通常」から足して 6 組 × per 件にする
    const fill = ids.length ? 0 : groups.length * per - picked.length;
    if (fill > 0) {
      const rows = db.db.prepare(
        `SELECT id, item_key, title, root_genre, leaf_genre, card, ai, detail, metrics FROM products
          WHERE ai IS NOT NULL AND card IS NOT NULL AND metrics IS NOT NULL AND last_refresh > ? AND (${groups[groups.length - 1][1]})
          ORDER BY json_extract(metrics, '$.D') ASC LIMIT ?`
      ).all(now - 3 * 86400, fill * 3) as Row[];
      let n = 0;
      for (const r of rows) if (n < fill && !seen.has(r.id)) { seen.add(r.id); picked.push(['通常（補充）', r]); n++; }
      log(`組 通常（補充）: ${n} 件`);
    }
    const cell = (x: unknown) => String(x ?? '').replace(/\|/g, '／').replace(/\s+/g, ' ').trim() || '—';
    // 比べるモデル（単体）と、本番の振り分け（bulk → 必要なら hard で 1 回作り直す）
    const { bulk, hard, budget } = aiRoutes(env);
    const solo: Route[] = (e.EVAL_MODELS ?? 'gpt-5.6-luna').split(',').map((m: string) => ({ model: m.trim(), effort }));
    // 今の Tier（比べる商品を Tier ごとに選ぶのに使う）
    const tiersNow = await kvGet(cf, 'tiers');
    const tierOf = new Map<number, string>(tiersNow ? (JSON.parse(tiersNow) as { items: { t: string; c: { id: number } }[] }).items.map((x) => [x.c.id, x.t]) : []);
    const fmt = (a: AiInfo | null) => (a ? `${cell(a.name || `（元の名前: ${a.issues?.join('、')}）`)} ／ ${cell(a.kind)}${a.confidence === 'low' ? ' ／ low' : ''}${a.virtual ? ' ／ 実体なし' : ''}${a.accessory ? ' ／ 付属品' : ''}` : '（失敗）');
    const out: string[] = [];
    const descs: string[] = [];
    const detailOut: string[] = [];
    const stat: Record<string, { ok: number; ms: number; low: number; fb: number }> = {};
    let esc = 0, escHard = 0;
    const escWhy: Record<string, number> = {};
    out.push(`| # | 組 | 元の商品名 | 旧（v1） | ${solo.map((r) => r.model).join(' | ')} | 振り分け（${bulk.model}→${hard?.model ?? '—'}） |`, `|---|---|---|---|${solo.map(() => '---|').join('')}---|`);
    descs.push(`| # | 旧 説明 | ${solo.map((r) => r.model).join(' | ')} |`, `|---|---|${solo.map(() => '---|').join('')}`);
    for (const [i, [g, r]] of picked.entries()) {
      const card = JSON.parse(r.card);
      const old = JSON.parse(r.ai) as AiInfo;
      // EVAL_FRESH=0 なら取り直さず、保存してある事実（本番の AI 補足が見るもの）を使う。版の比べ直しで入力をそろえるため
      const col = e.EVAL_FRESH === '0' ? null : await d.collect(r.item_key).catch((err) => { log(`  #${r.id} 取り直し失敗: ${redact(String(err))}`); return null; });
      const detail = col?.detail && Object.keys(col.detail).length ? JSON.stringify(col.detail) : r.detail;
      const facts = factsOf({ ...r, detail }, card);
      const res: (AiInfo | null)[] = [];
      for (const route of solo) {
        const t = Date.now();
        // 単体の比較：作り直しはせず、そのモデルの 1 回目（検査に通らなければ medium で 1 回）
        // 評価も本番の枠で予約・確定する（枠が無ければ null）
        const a = await enrich(key, route, facts, { budget }).catch((err) => { log(`  #${r.id} ${route.model} エラー: ${redact(String(err))}`); return null; });
        const s2 = (stat[route.model] ??= { ok: 0, ms: 0, low: 0, fb: 0 });
        s2.ms += Date.now() - t; if (a) s2.ok++; if (a?.confidence === 'low') s2.low++; if (a?.issues) s2.fb++;
        res.push(a);
      }
      const guess = d.classify?.({ title: r.title, leaf: r.leaf_genre, ai: null });
      const routed = await enrich(key, bulk, facts, { hard, guess, budget }).catch((err) => { log(`  #${r.id} 振り分け エラー: ${redact(String(err))}`); return null; });
      if (routed?.esc) { esc++; for (const w of routed.esc) escWhy[w] = (escWhy[w] ?? 0) + 1; if (routed.model === hard?.model) escHard++; }
      out.push(`| ${i + 1} | ${g} | ${cell(r.title.slice(0, 40))} | ${cell(old.name)} ／ ${cell(old.kind)} | ${res.map(fmt).join(' | ')} | ${fmt(routed)}${routed?.esc ? `（${routed.model === hard?.model ? '作り直し' : '作り直し不採用'}: ${routed.esc.join('・')}）` : ''} |`);
      descs.push(`| ${i + 1} | ${cell(old.desc)} | ${res.map((a) => cell(a?.desc)).join(' | ')} |`);
      detailOut.push('', `<details><summary>${i + 1}. ${cell(r.title.slice(0, 40))}</summary>`, '', '```', buildInput(facts), '```', '',
        ...solo.map((route, k) => `- ${route.model}: \`${res[k] ? JSON.stringify({ ...res[k], model: undefined, pv: undefined }) : '（失敗）'}\``), '', '</details>');
      log(`  ${i + 1}/${picked.length} ${g} #${r.id}`);
    }
    const n = picked.length;
    const lines = [
      `プロンプト ${PROMPT_VERSION}・reasoning_effort ${effort}・${n} 件。`,
      '',
      '| モデル | 成功 | 平均時間 | confidence low | 元の商品名に戻した |', '|---|---|---|---|---|',
      ...Object.entries(stat).map(([m, x]) => `| ${m} | ${x.ok}/${n} | ${Math.round(x.ms / Math.max(1, n))}ms | ${x.low} | ${x.fb} |`),
      '',
      `振り分け（${bulk.model} → ${hard?.model ?? '—'}）：作り直しの対象 ${esc}/${n}（${Math.round((esc / Math.max(1, n)) * 100)}%）、うち強いモデルの結果を採用 ${escHard}。理由の内訳 ${JSON.stringify(escWhy)}`,
      `OpenAI: ${JSON.stringify(aiUsage)}`,
      '', '## 名前・種類', '', ...out, '', '## 説明', '', ...descs, '', '## 入力（事実）と出力', ...detailOut
    ];
    for (const l of lines.join('\n').split('\n')) console.log(`EVAL|${l}`);
    { const { budgetDb, limits } = aiRoutes(env); log(await budgetReport(budgetDb, limits)); }
    const u = d.usage?.();
    if (u) log(`外部 API: ${JSON.stringify(u)}`);
    return;
  }

  if (mode === 'probe') {
    // 読み込みと書き込みの通り道だけ確かめる（外部 API は呼ばない・本番の行は変えない）
    const kvTiers = await kvGet(cf, 'tiers');
    const r = await d1Query(cf, "UPDATE crawl_state SET value = value WHERE key = '__probe__';\nUPDATE crawl_state SET value = value WHERE key = '__probe__';");
    log(`probe: KV tiers ${kvTiers ? `${kvTiers.length} バイト` : 'なし'}、複数文の送信 ${r.length} 件の結果、書き込み ${r.reduce((a, x) => a + (x.meta.rows_written ?? 0), 0)} 行`);
    const products = (db.db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }).n;
    log(`probe: 商品 ${products} 件。ここまで`);
    return;
  }

  // 変わった行を本番に書き戻す（途中で落ちても進んだ分が残るよう、巡回中にも区切りごとに呼ぶ）
  let written = 0;
  const today = () => new Date().toISOString().slice(0, 10); // D1 の無料枠は UTC の 0 時に戻る
  const skipped = { same: 0, marked: 0 };
  let stopped = false;
  // 1 回分（packSql の 1 まとまり）で書いた行の多い方。最初は見込み（12/10 のゲーム版で 1 回分 170〜210 行）
  let packMax = Number(e.D1_PACK_ROWS_GUESS ?? 250);
  const flush = async (label: string) => {
    // legacy は前のやり方（変わった行はすべて書く）
    const changes = env.REFRESH_MODE === 'priority' ? db.takeChanges({ markMaxAge: (env as Env).DOMAIN === 'steam' ? STEAM_MARK_MAX_AGE : MARK_MAX_AGE, soft: (env as Env).DOMAIN === 'steam' ? STEAM_SOFT : undefined }) : db.takeChanges({ keepAll: true });
    const { same, marks: newMarks } = db.lastTake;
    skipped.same += same; skipped.marked += newMarks.size;
    for (const [id, t] of newMarks) marks.set(id, t);
    const byTable: Record<string, number> = {};
    for (const c of changes) byTable[c.table] = (byTable[c.table] ?? 0) + 1;
    const skip = `（同じ中身で送らない ${same} 行、取り直しの時刻だけ ${newMarks.size} 件）`;
    let n = 0;
    const packs = packSql(changes.filter((c) => !c.bound).map((c) => c.sql));
    // 1 文が長すぎる行（埋め込むと D1 が SQLITE_TOOBIG で断る）は、値を ? で渡して 1 行ずつ送る
    const bounds = changes.flatMap((c) => (c.bound ? [c.bound] : []));
    if (dry) {
      const bytes = packs.reduce((a, p) => a + Buffer.byteLength(p), 0);
      log(`違った列（累計）: ${JSON.stringify(Object.entries(db.diffs).sort((x, y) => y[1] - x[1]).slice(0, 40))}`);
      log(`書き戻し（${label}、dry なので送らない）: ${changes.length} 行 ${JSON.stringify(byTable)}${skip}、${packs.length} 回分 ${bytes} バイト${bounds.length ? `、長い行 ${bounds.length} 件は 1 行ずつ` : ''}`);
      return;
    }
    // D1_STOP_MID='1'（ゲーム版）：送っている途中でも今日の上限を越えたら、残りは送らない（次の回が本番を読み直して拾う）
    // 送る前に「上限 − 1 回分（これまでで一番多かった回分の行数）」で止める。上限を 1 回分越えないように
    const stopMid = e.D1_STOP_MID === '1';
    for (const [i, sql] of packs.entries()) {
      if (stopMid && counter.add(today(), 0).n + n + packMax + BUDGET_PUT_ROWS >= budgetOf(today())) { log(`今日の D1 書き込みが上限（1 回分 ${packMax} 行の余りを残す）に達したので、残り ${packs.length - i} 回分を送らない`); stopped = true; break; }
      const res = await d1Query(cf, sql);
      const w = res.reduce((a, x) => a + (x.meta.rows_written ?? 0), 0);
      packMax = Math.max(packMax, w);
      n += w;
    }
    for (const [i, b] of bounds.entries()) {
      if (stopped) break;
      if (stopMid && counter.add(today(), 0).n + n + packMax + BUDGET_PUT_ROWS >= budgetOf(today())) { log(`今日の D1 書き込みが上限に達したので、長い行の残り ${bounds.length - i} 件を送らない`); stopped = true; break; }
      const res = await d1Query(cf, b.sql, b.params);
      n += res.reduce((a, x) => a + (x.meta.rows_written ?? 0), 0);
    }
    const put = async (key: string, value: string) => {
      const res = await d1Query(cf, 'INSERT INTO crawl_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
      n += res.reduce((a, x) => a + (x.meta.rows_written ?? 0), 0);
    };
    if (newMarks.size) await put(MARKS_KEY, JSON.stringify(Object.fromEntries(marks)));
    n += direct; direct = 0;
    // 下の BUDGET_KEY の書き込み（crawl_state の 1 行と主キーの索引で 2 行）も先に数えておく。数えずに置くと、毎回の分が実測より少なくなる
    const c = counter.add(today(), n + BUDGET_PUT_ROWS);
    if (c.rolled) log(`UTC の日付が変わったので、ここからの書き込みは ${c.day} に数える`);
    const before = n;
    await put(BUDGET_KEY, JSON.stringify({ day: c.day, n: c.n }));
    // 見込みと違ったら、その差を次の回に持ち越す
    direct += (n - before) - BUDGET_PUT_ROWS;
    written += n;
    // 本番と違った列（書き込みが増えた原因を見るための一時的な記録。この回の累計）
    log(`違った列（累計）: ${JSON.stringify(Object.entries(db.diffs).sort((x, y) => y[1] - x[1]).slice(0, 40))}`);
    log(`書き戻し（${label}）: ${changes.length} 行 ${JSON.stringify(byTable)}${skip} → D1 書き込み ${n} 行（今日 ${c.n} 行）`);
  };

  // 1b. 一部サイズのみ（巡回の前、Keepa の残りが多いうちに）：服・バッグ・靴の S/A 候補のサイズ・色違いを 1 日 1 回（1 日 SIZE_TOKENS_PER_DAY トークンまで、Keepa の残りが SIZE_FLOOR を割りそうなら飛ばす）
  if (mode === 'crawl' && e.SIZE_CHECK !== '0') {
    const r = await sizeCheck(env, { now, write: true, perDay: Number(e.SIZE_TOKENS_PER_DAY ?? 800), perRun: Number(e.SIZE_TOKENS_PER_RUN ?? 150), floor: Number(e.SIZE_FLOOR ?? 300), log }).catch((err) => { log(`サイズ違い：失敗 ${redact(String(err)).slice(0, 200)}`); return null; });
    if (r) {
      const odd = r.results.filter((x) => x.priced >= 2 && x.ok * 2 < x.priced);
      log(`サイズ違い：候補 ${r.cands} 件、この回に調べた ${r.results.length} 件、うち一部サイズのみ ${odd.length} 件${odd.length ? `（${odd.slice(0, 8).map((x) => `#${x.product_id}`).join(' ')}）` : ''}・Keepa ${r.used} トークン${r.skipped ? `・${r.skipped}` : ''}`);
    }
    await flush('サイズ違い');
  }

  // 2. 巡回（10 分ごとに書き戻す。今日の書き込みが上限に近づいたら止める）
  if ((mode === 'crawl' || mode === 'dry') && used < budget) {
    log(`投入: ${JSON.stringify(await scheduleCrawl(env))}`);
    const step = Number(e.CRAWL_FLUSH_MINUTES ?? 10) * 60_000;
    // 取り直しで S の割引が下がっても、組み立てるまで画面は前の S のまま（回の終わりまで最大 40 分）。
    // S の取り直しが終わった最初の書き戻しのあとで一度組み立て、その遅れを 10〜15 分に縮める
    const sAtStart = new Set(prioAtStart?.S ?? []);
    let midBuilt = !sAtStart.size;
    while (q.items.length && Date.now() < deadline) {
      const r = await drain(env, q, Math.min(deadline, Date.now() + step));
      log(`巡回: ${JSON.stringify(r)}`);
      await flush('巡回');
      if (!midBuilt && !q.items.some((j) => j.type === 'refresh' && j.productIds.some((id) => sAtStart.has(id)))) {
        midBuilt = true;
        log(`途中の組み立て（S の取り直しが済んだので）: ${JSON.stringify(await buildAndStore(env))}`);
        // 組み立てが積んだ AI 補足は、いつもどおり回の終わりの組み立てで積み直す（巡回の途中では呼ばない）
        q.items.splice(0, q.items.length, ...q.items.filter((j) => j.type !== 'enrich'));
        await flush('途中の組み立て');
        // 終了時点の順位（final:<セールID>・前のやり方の tiers_final）を写していれば、tiers を置き換える前に置く
        for (const [fk, f] of kv.puts) if (isFinalKey(fk) && !dry) { await kvPut(cf, fk, f); log(`KV ${fk}（セール終了時点の順位）: ${f.length} バイト`); }
        const t = kv.puts.get('tiers');
        if (t && !dry) { await kvPut(cf, 'tiers', t); log(`KV tiers（途中）: ${t.length} バイト`); }
      }
      if (stopped || counter.add(today(), 0).n >= budgetOf(today())) { log('今日の D1 書き込みが上限に近いので巡回を止める'); break; }
    }
    q.items.length = 0; // 時間切れで残った分は次の回が拾う
  } else if (mode === 'crawl') {
    log('今日の D1 書き込みが上限に近いので、巡回は休んで組み立てだけ行う');
  }

  // 3. 組み立て → AI 補足 → 組み立て直し
  let built = await buildAndStore(env);
  log(`組み立て: ${JSON.stringify(built)}`);
  if (!preview && q.items.some((j) => j.type === 'enrich')) {
    log(`AI 補足: ${JSON.stringify(await drain(env, q, Math.max(deadline, Date.now() + 5 * 60_000)))}`);
    built = await buildAndStore(env);
    log(`組み立て直し: ${JSON.stringify(built)}`);
  }
  // AI 補足：この回のモデルごとのトークン・作り直しの回数と、今日（UTC）の合計と上限
  if (aiUsage.calls || aiUsage.skipped) {
    log(`OpenAI（この回）: ${JSON.stringify(aiUsage)}`);
    // fallbacks = 検査に通らず、元の商品名に戻した件数
    log(`AI 補足の内訳: 作り直し ${aiUsage.escalations} 件 / ${aiUsage.items} 件、理由 ${JSON.stringify(aiUsage.reasons)}、1 回目の検査の問題 ${JSON.stringify(aiUsage.issues)}、元の名前に戻した ${aiUsage.fallbacks} 件`);
    const { budgetDb, limits } = aiRoutes(env);
    log(await budgetReport(budgetDb, limits));
  }
  q.items.length = 0; // 組み立て直しで積まれた AI 補足は次の回に回す
  await flush('組み立て');

  // 終了時点の順位（final:<セールID>・tiers_final）は tiers・mode より先に置く（置き換わった後の一覧が「終了時点」として出ないように）
  if (preview) {
    const t = kv.puts.get('tiers');
    if (t) { await kvPut(cf, PREVIEW_KEY, t); log(`KV ${PREVIEW_KEY}: ${t.length} バイト（preview。本番の tiers は変えない）`); }
  }
  for (const [k, v] of [...kv.puts].sort(([a], [b]) => Number(isFinalKey(b)) - Number(isFinalKey(a)))) {
    if (!dry) await kvPut(cf, k, v);
    log(`KV ${k}: ${v.length} バイト${dry ? '（dry なので置かない）' : ''}`);
  }
  // 4. 商品の訳（英語・中国語。一覧を置いた後で、回の残りの時間に）。今日の D1 書き込みに TRANSLATE_D1_MARGIN 行以上の余りがあるときだけ、TRANSLATE_PER_RUN 件まで
  const perRun = Number(over('TRANSLATE_PER_RUN') ?? 0);
  if ((mode === 'crawl' || mode === 'build') && perRun > 0 && env.OPENAI_API_KEY) {
    const left = budgetOf(today()) - counter.add(today(), 0).n;
    const margin = Number(e.TRANSLATE_D1_MARGIN ?? 5000);
    if (left < margin) log(`訳：今日の D1 書き込みの残りが ${left} 行なので休む（${margin} 行以上で回す）`);
    else {
      // 画面に出ている一覧（アーカイブ中は終了時点の順位）を先に、Tier の上から
      const fk = await servedFinal(env, now);
      const lists = [fk ? kv.puts.get(fk) ?? await env.KV.get(fk) : null, kv.puts.get('tiers') ?? await env.KV.get('tiers')];
      const order: Record<string, number> = { S: 0, A: 1, T: 2, B: 3, C: 4 };
      const srcs: Src[] = [];
      for (const raw of lists) {
        if (!raw) continue;
        const its = (JSON.parse(raw) as { items?: Parameters<typeof srcOf>[0][] & { t: string }[] }).items ?? [];
        for (const it of [...its].sort((a, b) => (order[a.t] ?? 9) - (order[b.t] ?? 9))) { const x = srcOf(it); if (x) srcs.push(x); }
      }
      const { bulk, budget: aiBudget } = aiRoutes(env);
      const r = await translateStage({
        db: env.DB, apiKey: env.OPENAI_API_KEY, route: bulk, budget: aiBudget, srcs, now, log,
        // 回の時間（crawl.yml の timeout 60 分）を越えないよう、始めてから TRANSLATE_END 分（既定 53）までで切る
        maxItems: Math.min(perRun, Math.floor((left - margin) / 6)),
        deadline: Math.min(Date.now() + Number(e.TRANSLATE_MINUTES ?? 8) * 60_000, started + Number(e.TRANSLATE_END ?? 53) * 60_000)
      });
      log(`訳: ${JSON.stringify(r)}`);
      await flush('訳');
      const ids = new Set(srcs.map((x) => x.id));
      for (const lang of I18N_LANGS) {
        const map = await i18nMap(env.DB, lang, ids);
        if (map !== await env.KV.get(i18nKey(lang))) { await kvPut(cf, i18nKey(lang), map); log(`KV ${i18nKey(lang)}: ${map.length} バイト`); }
      }
    }
  }
  // 4b. Epic の無料配布（ゲーム版だけ）：ストアの公開 JSON を 1 回読み、KV epic へ（変わったときだけ）。D1 には書かない
  if ((env as Env).DOMAIN === 'steam' && (mode === 'crawl' || mode === 'build') && e.GAME_EPIC !== '0') {
    try {
      const cur = await kvGet(cf, EPIC_KEY);
      const r = await refreshEpic({
        current: cur,
        tiersJson: kv.puts.get('tiers') ?? await env.KV.get('tiers'),
        fetchJson: (url) => getJson(url.startsWith(EPIC_URL) ? 'epic' : 'steam-search', url, { headers: { 'Accept-Language': 'ja' } }, { timeoutMs: 15000, retries: 1, retry429: false }),
        put: async (v) => { if (!dry) await kvPut(cf, EPIC_KEY, v); },
        nowSec: now
      });
      log(`Epic の無料配布: ${JSON.stringify(r)}${dry && r.wrote ? '（dry なので置かない）' : ''}`);
    } catch (err) { log(`Epic の無料配布：失敗 ${redact(String((err as Error)?.message ?? err)).slice(0, 120)}`); }
  }
  // 5. ゲームの中身（ゲーム版だけ）：一言説明・日本語対応・遊ぶ人数・画面写真。Steam の appdetails から KV gdetail へ。D1 には書かない
  let gdNow: string | null | undefined;
  if ((env as Env).DOMAIN === 'steam' && (mode === 'crawl' || mode === 'build') && e.GAME_DETAIL_PER_RUN !== '0') {
    try {
      gdNow = await kvGet(cf, GD_KEY);
      const r = await refreshDetails({
        tiersJson: kv.puts.get('tiers') ?? await env.KV.get('tiers'),
        current: gdNow,
        fetchJson: (url) => getJson('steam-details', url, { headers: { 'Accept-Language': 'ja' } }, { timeoutMs: 15000, retries: 0, retry429: false }),
        put: async (v) => { gdNow = v; if (!dry) await kvPut(cf, GD_KEY, v); },
        perRun: Number(e.GAME_DETAIL_PER_RUN ?? 150),
        gapMs: Number(e.GAME_DETAIL_GAP_MS ?? 1600),
        deadline: Math.min(Date.now() + Number(e.GAME_DETAIL_MINUTES ?? 6) * 60_000, started + Number(e.TRANSLATE_END ?? 53) * 60_000),
        nowSec: now
      });
      log(`ゲームの中身: ${JSON.stringify(r)}${dry ? '（dry なので置かない）' : ''}`);
    } catch (err) { log(`ゲームの中身：失敗 ${String((err as Error)?.message ?? err).slice(0, 120)}`); }
  }
  // 5b. 英語・中国語の作品名・短い説明（ゲーム版だけ）。Steam の appdetails（l=english / schinese）から KV gloc へ 1 回だけ置く。D1 には書かない
  if ((env as Env).DOMAIN === 'steam' && (mode === 'crawl' || mode === 'build') && (e.GAME_LOCAL_PER_RUN ?? '') !== '0') {
    try {
      const cur = await kvGet(cf, GLOC_KEY);
      const r = await refreshLocal({
        tiersJson: kv.puts.get('tiers') ?? await env.KV.get('tiers'),
        current: cur,
        fetchJson: (url) => getJson('steam-details', url, {}, { timeoutMs: 15000, retries: 0, retry429: false }),
        put: async (v) => { if (!dry) await kvPut(cf, GLOC_KEY, v); },
        perRun: Number(e.GAME_LOCAL_PER_RUN ?? 80),
        gapMs: Number(e.GAME_DETAIL_GAP_MS ?? 1600),
        deadline: Math.min(Date.now() + Number(e.GAME_LOCAL_MINUTES ?? 5) * 60_000, started + Number(e.TRANSLATE_END ?? 53) * 60_000),
        nowSec: now
      });
      log(`ゲームの英中の名前・説明: ${JSON.stringify(r)}${dry ? '（dry なので置かない）' : ''}`);
    } catch (err) { log(`ゲームの英中の名前・説明：失敗 ${String((err as Error)?.message ?? err).slice(0, 120)}`); }
  }
  // 5c. 米国・中国の値段（ゲーム版だけ）。画面に出ている品を 100 本ずつまとめて、Steam の appdetails（cc=US / CN）から KV gprice へ。
  // 中身が変わったときだけ書く。D1 には書かない。GAME_PRICE_REGIONS='0' で止める
  const priceRegions = (e.GAME_PRICE_REGIONS ?? PRICE_REGIONS.join(',')).split(',').map((x: string) => x.trim().toUpperCase()).filter(isPriceRegion);
  if ((env as Env).DOMAIN === 'steam' && (mode === 'crawl' || mode === 'build') && priceRegions.length) {
    try {
      const r = await refreshPrices({
        tiersJson: kv.puts.get('tiers') ?? await env.KV.get('tiers'),
        current: await kvGet(cf, GPRICE_KEY),
        fetchJson: (url) => getJson('steam-details', url, {}, { timeoutMs: 15000, retries: 0, retry429: false }),
        put: async (v) => { if (!dry) await kvPut(cf, GPRICE_KEY, v); },
        regions: priceRegions,
        gapMs: Number(e.GAME_DETAIL_GAP_MS ?? 1600),
        deadline: Math.min(Date.now() + Number(e.GAME_PRICE_MINUTES ?? 2) * 60_000, started + Number(e.TRANSLATE_END ?? 53) * 60_000),
        nowSec: now
      });
      log(`米国・中国の値段: ${JSON.stringify(r)}${dry ? '（dry なので置かない）' : ''}`);
    } catch (err) { log(`米国・中国の値段：失敗 ${String((err as Error)?.message ?? err).slice(0, 120)}`); }
  }
  // 6. カードの一言（ゲーム版だけ）：Steam のレビューを AI で 1 行に。KV gdetail の w へ。AI の枠は本体と同じ（AI_BUDGET_D1_ID の ai_budget）
  const wordsPerRun = Number(e.GAME_WORDS_PER_RUN ?? 60);
  if ((env as Env).DOMAIN === 'steam' && (mode === 'crawl' || mode === 'build') && wordsPerRun > 0) {
    if (!env.OPENAI_API_KEY) log('一言：OPENAI_API_KEY が無いので飛ばす');
    else if (!e.AI_BUDGET_D1_ID) log('一言：AI_BUDGET_D1_ID（本体と分け合う AI の枠）が無いので飛ばす');
    else {
      try {
        const { budget: aiBudget, budgetDb, limits } = aiRoutes(env);
        const r = await refreshWords({
          tiersJson: kv.puts.get('tiers') ?? await env.KV.get('tiers'),
          current: gdNow !== undefined ? gdNow : await kvGet(cf, GD_KEY),
          fetchJson: (url) => getJson('steam-reviews', url, { headers: { 'Accept-Language': 'ja' } }, { timeoutMs: 15000, retries: 0, retry429: false }),
          put: async (v) => { gdNow = v; if (!dry) await kvPut(cf, GD_KEY, v); },
          apiKey: env.OPENAI_API_KEY,
          route: { model: e.GAME_WORDS_MODEL || 'gpt-5.6-luna', effort: (e.GAME_WORDS_EFFORT || 'low') as Effort },
          budget: aiBudget,
          perRun: wordsPerRun,
          gapMs: Number(e.GAME_WORDS_GAP_MS ?? 1200),
          deadline: Math.min(Date.now() + Number(e.GAME_WORDS_MINUTES ?? 10) * 60_000, started + Number(e.TRANSLATE_END ?? 53) * 60_000),
          nowSec: now,
          log
        });
        log(`一言: ${JSON.stringify(r)}${dry ? '（dry なので置かない）' : ''}`);
        log(await budgetReport(budgetDb, limits));
      } catch (err) { log(`一言：失敗 ${redact(String((err as Error)?.message ?? err)).slice(0, 120)}`); }
    }
  }
  // 長期の要約（表示だけ）：一覧に 1 年の最安が付いた件数・「1年で最安」・食い違いで出さなかった記録
  {
    const tj = kv.puts.get('tiers');
    if (tj) {
      const its = (JSON.parse(tj) as { items?: { t: string; c: { n?: string; y1?: [number, number]; yl?: number; recx?: string; sh?: { p: number }[] } }[] }).items ?? [];
      const yl = its.filter((x) => x.c.yl);
      log(`長期の要約：一覧 ${its.length} 件のうち 1 年の最安あり ${its.filter((x) => x.c.y1).length}・「1年で最安」${yl.length}・記録を出さなかった 史上最安 ${its.filter((x) => x.c.recx === '史上最安').length}・90日最安 ${its.filter((x) => x.c.recx === '90日最安').length}`);
      for (const x of yl.slice(0, 10)) log(`  1年で最安 ${x.t} ${(x.c.n ?? '').slice(0, 30)} ¥${x.c.sh?.[0]?.p}（1 年の最安 ¥${x.c.y1?.[0]}・${x.c.y1?.[1]}）`);
    }
  }
  if (dry) {
    const t = JSON.parse(kv.puts.get('tiers') ?? '{}') as { items?: { t: string }[] };
    const tiers: Record<string, number> = {};
    for (const it of t.items ?? []) tiers[it.t] = (tiers[it.t] ?? 0) + 1;
    log(`dry: Tier ${JSON.stringify(tiers)}`);
  }
  const u = domainFrom(env).usage?.();
  if (u) log(`外部 API: ${JSON.stringify(u)}`);
  // 1 回の更新件数と、1 件あたりの D1 書き込み
  const touched = (db.db.prepare('SELECT COUNT(*) AS n FROM products WHERE last_refresh >= ?').get(now) as { n: number }).n;
  log(`更新した品 ${touched} 件、1 件あたり D1 書き込み ${touched ? (written / touched).toFixed(2) : '-'} 行（送らなかった行：同じ中身 ${skipped.same}、取り直しの時刻だけ ${skipped.marked}）`);
  if (prioAtStart && env.REFRESH_MODE === 'priority') {
    // 優先枠に入るはずの S/A（S 全部と、枠に入る A）のうち、55 分より前のままの物
    const slot = Number(env.PRIORITY_SLOT ?? 225);
    const want = [...prioAtStart.S, ...prioAtStart.A].slice(0, slot);
    // 漏れ = 回の初めに 55 分たっていた（取り直す番だった）のに、この回で取り直せなかった物。
    // 前の回の直後に走らせると、終わりの時点で 55 分を超えるだけの物が多く出るので、それは「まだ番でない」として別に数える
    const ages = want.map((id) => (db.db.prepare('SELECT last_refresh AS t FROM products WHERE id = ?').get(id) as { t: number } | undefined)?.t ?? 0);
    const stale = want.filter((_, i) => ages[i] < now - 3300);
    const notDue = want.filter((_, i) => ages[i] >= now - 3300 && ages[i] < now).length;
    const oldest = Math.max(0, ...want.map((_, i) => Math.round((Date.now() / 1000 - ages[i]) / 60)));
    log(`S/A の取り直し漏れ: ${stale.length} / ${want.length} 件${stale.length ? `（例 ${stale.slice(0, 10).map((x) => `#${x}`).join(' ')}）` : ''}・初めにまだ番でなかった物 ${notDue} 件・いちばん古い物 ${oldest} 分前`);
  }
  log(`完了（${Math.round((Date.now() - started) / 1000)} 秒、D1 書き込み ${written} 行）`);
}

if (process.argv[1]?.endsWith('crawl.ts')) {
  main().catch((err) => { console.error(redact(String(err))); process.exit(1); });
}
