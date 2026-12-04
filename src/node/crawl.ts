// GitHub Actions で 1 時間ごとに動かす巡回。Worker の pipeline.ts をそのまま Node で動かす。
//  1. 本番 D1 の必要な行を読み、メモリ上の SQLite に置く
//  2. 探索 → 解決 → 価格更新（Yahoo!・Keepa）→ Tier 組み立て → AI 補足 → 組み立て直し
//  3. 変わった行だけを本番 D1 に書き戻し、tiers / sale を KV に置く
// キー・トークンは環境変数（Actions の Secrets）から読むだけで、ログには出さない。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Env } from '../env';
import type { Job } from '../jobs';
import { jstDay, nowSec } from '../engine';
import { redact } from '../lib/http';
import { enrich, type AiInfo, type Effort } from '../ai';
import { domainFrom } from '../domain';
import { buildAndStore, buildRows, runJob, scheduleCrawl } from '../pipeline';
import { finalize, recLabel, recordOf, recBonus, yenBonus, scoringConfig, type Metrics, type ScoringConfig } from '../engine/scoring';
import { dayIndex } from '../engine/time';
import { scoringOf } from '../domain';
import { d1Query, d1ReadAll, kvGet, kvPut, type CfConfig } from './cloudflare';
import { LocalD1, LocalKV, LocalQueue, packSql } from './localD1';

const log = (msg: string) => console.log(redact(msg));

/** wrangler.toml の [vars] を読む（Worker と同じ設定値で動かす） */
export function tomlVars(toml: string): Record<string, string> {
  const out: Record<string, string> = {};
  const sec = toml.split(/^\[vars\]\s*$/m)[1]?.split(/^\[/m)[0] ?? '';
  for (const m of sec.matchAll(/^([A-Z0-9_]+)\s*=\s*"([^"]*)"/gm)) out[m[1]] = m[2];
  return out;
}

/** 書き戻しの前に読む範囲（offers_daily は書くだけなので読まない） */
export function loadPlan(now: number): [string, string][] {
  const d3 = jstDay(now - 3 * 86400);
  return [
    ['products', '1'],
    ['source_codes', '1'],
    ['crawl_state', '1'],
    ['keepa_miss', '1'],
    ['sale_events', '1'],
    ['votes', '1'],
    ['rank_daily', `day >= '${d3}'`],
    ['sale_signals', `day >= '${d3}'`],
    ['market_daily', `day >= '${jstDay(now - 40 * 86400)}'`]
  ];
}

export function schema(dir = 'migrations'): string[] {
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(join(dir, f), 'utf8'));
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

async function main() {
  const e = process.env;
  const need = (k: string) => { const v = e[k]; if (!v) throw new Error(`${k} がありません`); return v; };
  const cf: CfConfig = { token: need('CLOUDFLARE_API_TOKEN'), accountId: need('CLOUDFLARE_ACCOUNT_ID'), d1Id: need('D1_DATABASE_ID'), kvId: need('KV_NAMESPACE_ID') };
  const mode = (['probe', 'build', 'dry', 'aicompare', 'offers', 'scores'] as const).find((m) => m === e.CRAWL_MODE) ?? 'crawl';
  const dry = mode === 'dry'; // 実キーで巡回するが、本番の D1・KV には書かない（確認用）
  log(`mode: ${mode}`);
  const started = Date.now();
  const deadline = started + Number(e.CRAWL_MINUTES ?? 45) * 60_000;
  const budget = Number(e.D1_WRITES_PER_DAY ?? 85_000);
  const now = nowSec();

  // 1. 本番の行を読む
  const db = new LocalD1(schema());
  for (const [t, where] of loadPlan(now)) {
    const rows = await d1ReadAll(cf, t, where);
    db.load(t, rows);
    log(`読み込み ${t}: ${rows.length} 行`);
  }
  const used = (() => {
    const r = db.db.prepare('SELECT value FROM crawl_state WHERE key = ?').get(BUDGET_KEY) as { value: string } | undefined;
    const v = r ? (JSON.parse(r.value) as { day: string; n: number }) : null;
    return v && v.day === new Date().toISOString().slice(0, 10) ? v.n : 0; // UTC の日付
  })();
  log(`今日（UTC）の D1 書き込み: ${used} / ${budget} 行`);
  db.track();

  const kv = new LocalKV((k) => kvGet(cf, k));
  const q = new LocalQueue<Job>();
  const vars = tomlVars(readFileSync('wrangler.toml', 'utf8'));
  const over = (k: string) => e[`CRAWL_${k}`] ?? vars[k];
  const env = {
    ...vars,
    REFRESH_PER_RUN: over('REFRESH_PER_RUN'),
    DISCOVER_GENRES_PER_RUN: over('DISCOVER_GENRES_PER_RUN'),
    DISCOVER_WORDS_PER_GENRE: over('DISCOVER_WORDS_PER_GENRE'),
    DEALS_PER_RUN: over('DEALS_PER_RUN'),
    YAHOO_CALLS_PER_RUN: over('YAHOO_CALLS_PER_RUN'),
    ENRICH_PER_RUN: over('ENRICH_PER_RUN'),
    BUILD_LIMIT: over('BUILD_LIMIT'),
    JOB_BATCH: '10',
    DB: db as unknown as D1Database,
    KV: kv as unknown as KVNamespace,
    JOBS: q as unknown as Queue<Job>,
    RAKUTEN_APP_ID: e.RAKUTEN_APP_ID || undefined,
    RAKUTEN_ACCESS_KEY: e.RAKUTEN_ACCESS_KEY || undefined,
    YAHOO_CLIENT_ID: e.YAHOO_CLIENT_ID || undefined,
    OPENAI_API_KEY: e.OPENAI_API_KEY || undefined,
    KEEPA_API_KEY: e.KEEPA_API_KEY || undefined
  } as unknown as Env;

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

  if (mode === 'scores') {
    // 確かめる用（書かない）：前の採点と今の採点で Tier を比べる。最安の記録は、保存してある価格履歴から計算し直す
    const cur = scoringOf(domainFrom(env));
    const old: ScoringConfig = scoringConfig({ ...cur, weights: { D: 0.4, Q: 0.2, P: 0.15, V: 0.25 }, bonus: { ...cur.bonus, recAll: 0, rec90: 0, recMin: 0, yenMax: 0 }, tier: { ...cur.tier, minReviews: 0 } });
    const rows = await buildRows(env, now);
    const hist = new Map((db.db.prepare('SELECT id, hist FROM products').all() as { id: number; hist: string }[]).map((r) => [r.id, JSON.parse(r.hist) as [number, number][]]));
    const items = rows.map((r) => {
      const m = JSON.parse(r.metrics) as Metrics;
      const h = hist.get(r.id) ?? [];
      const last = h[h.length - 1];
      if (last && m.usualSrc === 'history' && m.real >= cur.bonus.recMinReal) m.rec = recordOf(h.slice(0, -1), last[0], last[1], cur.bonus.recMinDays);
      return { id: r.id, genre: r.genre, m, ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, name: (r.ai && (JSON.parse(r.ai) as { name?: string }).name) || r.title };
    });
    const a = finalize(items, old), b = finalize(items, cur);
    const dist = (f: typeof a) => { const c: Record<string, number> = { S: 0, A: 0, B: 0, C: 0, T: 0 }; for (const v of f.values()) c[v.tier]++; return c; };
    console.log(`SCORES|件数 ${items.length}（今日 ${dayIndex(now)}）`);
    console.log(`SCORES|前 ${JSON.stringify(dist(a))}`);
    console.log(`SCORES|後 ${JSON.stringify(dist(b))}`);
    const recs = items.filter((x) => x.m.rec);
    console.log(`SCORES|最安の記録 ${recs.length} 件: ${JSON.stringify(recs.reduce((o: Record<string, number>, x) => { const l = recLabel(x.m.rec)!.replace(/^\d+日ぶり/, 'N日ぶり'); o[l] = (o[l] ?? 0) + 1; return o; }, {}))}`);
    const ord = 'SABCT';
    const line = (x: (typeof items)[number]) => {
      const p = a.get(x.id)!, n = b.get(x.id)!;
      return `SCORES|#${x.id} ${p.tier}→${n.tier} S ${p.S.toFixed(1)}→${n.S.toFixed(1)} D ${x.m.D.toFixed(0)}→${n.D.toFixed(0)} Q ${x.m.Q.toFixed(0)} P ${x.m.P.toFixed(0)} V ${n.V.toFixed(0)} 割引 ${(x.m.real * 100).toFixed(0)}% 普段 ${x.m.usual}円 基準 ${x.m.usualSrc} 記録 ${recLabel(x.m.rec) ?? '-'} 加点 rec+${recBonus(x.m, cur).toFixed(1)} 円+${yenBonus(x.m, cur).toFixed(1)} | ${String(x.name).slice(0, 36)} | ${n.reason}`;
    };
    const moved = items.filter((x) => a.get(x.id)!.tier !== b.get(x.id)!.tier)
      .sort((x, y) => (ord.indexOf(a.get(x.id)!.tier) - ord.indexOf(b.get(x.id)!.tier)) - (ord.indexOf(a.get(y.id)!.tier) - ord.indexOf(b.get(y.id)!.tier)));
    console.log(`SCORES|Tier が変わった ${moved.length} 件（上がった順）`);
    for (const x of moved.slice(0, 60)) console.log(line(x));
    const watch = (e.SCORES_WATCH ?? '').split(',').map(Number).filter(Boolean);
    if (watch.length) {
      console.log('SCORES|見張り（包装違いだった品目）');
      for (const id of watch) { const x = items.find((i) => i.id === id); console.log(x ? line(x) : `SCORES|#${id} 読み込んだ行に無い`); }
    }
    return;
  }

  if (mode === 'aicompare') {
    // AI 補足のモデル・reasoning_effort を比べる（読むだけ。D1・KV には書かない）。
    // 画面に出ている上位の品目について、今の AI 情報と、AI_COMPARE（例 "gpt-6-luna:none,gpt-6-luna:low"）の各設定の結果を並べる
    const key = env.OPENAI_API_KEY;
    if (!key) throw new Error('OPENAI_API_KEY がありません');
    const n = Number(e.AI_COMPARE_N ?? 10);
    const confs = (e.AI_COMPARE ?? 'gpt-6-luna:low').split(',').map((s: string) => s.trim().split(':') as [string, Effort]);
    const rows = db.db.prepare(
      `SELECT id, title, root_genre, leaf_genre, card, ai FROM products WHERE ai IS NOT NULL AND card IS NOT NULL AND metrics IS NOT NULL
         ORDER BY (json_extract(ai, '$.virtual') = 1 OR json_extract(ai, '$.accessory') = 1) DESC, json_extract(metrics, '$.D') DESC LIMIT ?`
    ).all(n) as { id: number; title: string; root_genre: string | null; leaf_genre: string | null; card: string; ai: string }[];
    const fmt = (a: AiInfo | null) => (a ? `${a.name}｜${a.kind}｜v=${a.virtual ? 1 : 0} a=${a.accessory ? 1 : 0}｜${a.ser}` : '（失敗）');
    const stat: Record<string, { ok: number; ms: number; long: number }> = {};
    for (const r of rows) {
      const card = JSON.parse(r.card);
      const input = { title: r.title, genre: r.leaf_genre ?? r.root_genre ?? '', description: card.desc, price: card.sh?.[0]?.p ?? 0 };
      log(`#${r.id} ${r.title.slice(0, 60)}`);
      log(`  今      : ${fmt(JSON.parse(r.ai) as AiInfo)}`);
      for (const [model, effort] of confs) {
        const t = Date.now();
        const a = await enrich(key, model, input, effort).catch((err) => { log(`  ${model}:${effort} エラー: ${redact(String(err))}`); return null; });
        const k = `${model}:${effort}`;
        const s = (stat[k] ??= { ok: 0, ms: 0, long: 0 });
        s.ms += Date.now() - t; if (a) s.ok++; if (a && [...a.name].length > 20) s.long++;
        log(`  ${k.padEnd(8)}: ${fmt(a)}（${Date.now() - t}ms）`);
      }
    }
    for (const [k, s] of Object.entries(stat)) log(`集計 ${k}: 成功 ${s.ok}/${rows.length}、平均 ${Math.round(s.ms / rows.length)}ms、20 字を超えた名前 ${s.long}`);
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
  const flush = async (label: string) => {
    const changes = db.takeChanges();
    const byTable: Record<string, number> = {};
    for (const c of changes) byTable[c.table] = (byTable[c.table] ?? 0) + 1;
    let n = 0;
    const packs = packSql(changes.map((c) => c.sql));
    if (dry) {
      const bytes = packs.reduce((a, p) => a + Buffer.byteLength(p), 0);
      log(`書き戻し（${label}、dry なので送らない）: ${changes.length} 行 ${JSON.stringify(byTable)}、${packs.length} 回分 ${bytes} バイト`);
      return;
    }
    for (const sql of packs) {
      const res = await d1Query(cf, sql);
      n += res.reduce((a, x) => a + (x.meta.rows_written ?? 0), 0);
    }
    written += n;
    await d1Query(cf, 'INSERT INTO crawl_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [BUDGET_KEY, JSON.stringify({ day: today(), n: used + written })]);
    log(`書き戻し（${label}）: ${changes.length} 行 ${JSON.stringify(byTable)} → D1 書き込み ${n} 行（今日 ${used + written} 行）`);
  };

  // 2. 巡回（10 分ごとに書き戻す。今日の書き込みが上限に近づいたら止める）
  if ((mode === 'crawl' || dry) && used < budget) {
    log(`投入: ${JSON.stringify(await scheduleCrawl(env))}`);
    const step = Number(e.CRAWL_FLUSH_MINUTES ?? 10) * 60_000;
    while (q.items.length && Date.now() < deadline) {
      const r = await drain(env, q, Math.min(deadline, Date.now() + step));
      log(`巡回: ${JSON.stringify(r)}`);
      await flush('巡回');
      if (used + written >= budget) { log('今日の D1 書き込みが上限に近いので巡回を止める'); break; }
    }
    q.items.length = 0; // 時間切れで残った分は次の回が拾う
  } else if (mode === 'crawl') {
    log('今日の D1 書き込みが上限に近いので、巡回は休んで組み立てだけ行う');
  }

  // 3. 組み立て → AI 補足 → 組み立て直し
  let built = await buildAndStore(env);
  log(`組み立て: ${JSON.stringify(built)}`);
  if (q.items.some((j) => j.type === 'enrich')) {
    log(`AI 補足: ${JSON.stringify(await drain(env, q, Math.max(deadline, Date.now() + 5 * 60_000)))}`);
    built = await buildAndStore(env);
    log(`組み立て直し: ${JSON.stringify(built)}`);
  }
  q.items.length = 0; // 組み立て直しで積まれた AI 補足は次の回に回す
  await flush('組み立て');

  for (const [k, v] of kv.puts) {
    if (!dry) await kvPut(cf, k, v);
    log(`KV ${k}: ${v.length} バイト${dry ? '（dry なので置かない）' : ''}`);
  }
  if (dry) {
    const t = JSON.parse(kv.puts.get('tiers') ?? '{}') as { items?: { t: string }[] };
    const tiers: Record<string, number> = {};
    for (const it of t.items ?? []) tiers[it.t] = (tiers[it.t] ?? 0) + 1;
    log(`dry: Tier ${JSON.stringify(tiers)}`);
  }
  const u = domainFrom(env).usage?.();
  if (u) log(`外部 API: ${JSON.stringify(u)}`);
  log(`完了（${Math.round((Date.now() - started) / 1000)} 秒、D1 書き込み ${written} 行）`);
}

if (process.argv[1]?.endsWith('crawl.ts')) {
  main().catch((err) => { console.error(redact(String(err))); process.exit(1); });
}
