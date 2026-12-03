// 取得パイプライン：cron でジョブを積み、Queue で 1 件ずつ処理し、cron で Tier を組み立てる。
import { adaptersFrom } from './adapters';
import { redact, sleep } from './adapters/http';
import { effective, type Offer } from './adapters/types';
import { enrich } from './ai';
import { buildTiers, makeCard, type BuildRow } from './core/card';
import { genreName, nextGenres } from './core/genres';
import { aggregate, cleanTitle, pickJan } from './core/match';
import { currentSale, detectFromIndex, detectFromPeriods, mergeEvent, windows, type SaleEvent, type SaleSignal, type SaleState } from './core/sale';
import { computeMetrics, type Metrics } from './core/scoring';
import { dayIndex, jstDay, nowSec } from './core/time';
import type { Env } from './env';
import { num } from './env';
import type { Job } from './jobs';

const HIST_DAYS = 200;

async function getState(env: Env, key: string): Promise<string | null> {
  const r = await env.DB.prepare('SELECT value FROM crawl_state WHERE key = ?').bind(key).first<{ value: string }>();
  return r?.value ?? null;
}
const setState = (env: Env, key: string, value: string) =>
  env.DB.prepare('INSERT INTO crawl_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();

async function sendAll(env: Env, jobs: Job[]) {
  for (let i = 0; i < jobs.length; i += 100) await env.JOBS.sendBatch(jobs.slice(i, i + 100).map((body) => ({ body })));
}

// ───────────────────────── cron: ジョブを積む ─────────────────────────

export async function scheduleCrawl(env: Env) {
  const now = nowSec();
  const ad = adaptersFrom(env);
  const jobs: Job[] = [];
  if (ad.rakuten && ad.yahoo) {
    const cursor = Number((await getState(env, 'genre_cursor')) ?? 0);
    const { picks, cursor: next } = nextGenres(cursor, num(env.DISCOVER_GENRES_PER_RUN, 4));
    jobs.push(...picks.map((g): Job => ({ type: 'discover', genreId: g.id })));
    await setState(env, 'genre_cursor', String(next));
  }
  if (ad.shops.length) {
    const { results } = await env.DB.prepare('SELECT id FROM products WHERE last_refresh < ? ORDER BY last_refresh LIMIT ?')
      .bind(now - 6 * 3600, num(env.REFRESH_PER_RUN, 200))
      .all<{ id: number }>();
    jobs.push(...results.map((r): Job => ({ type: 'refresh', productId: r.id })));
  }
  await sendAll(env, jobs);
  return { queued: jobs.length };
}

// ───────────────────────── Queue: 1 件ずつ処理 ─────────────────────────

export async function runJob(env: Env, job: Job) {
  switch (job.type) {
    case 'discover': return discover(env, job.genreId);
    case 'resolve': return resolve(env, job);
    case 'refresh': return refresh(env, job.productId);
    case 'enrich': return enrichProduct(env, job.productId);
  }
}

async function discover(env: Env, genreId: string) {
  const { rakuten } = adaptersFrom(env);
  if (!rakuten) return;
  let items;
  try {
    items = await rakuten.ranking(genreId);
  } catch (e) {
    console.warn(`ランキング取得に失敗（ジャンル ${genreId}）: ${redact(String(e))}`);
    return; // そのジャンルだけ飛ばす
  }
  if (!items.length) return;
  const codes = items.map((i) => i.itemCode);
  const { results } = await env.DB.prepare(
    `SELECT item_code, product_id, checked_at FROM rakuten_codes WHERE item_code IN (${codes.map(() => '?').join(',')})`
  ).bind(...codes).all<{ item_code: string; product_id: number | null; checked_at: number }>();
  const known = new Map(results.map((r) => [r.item_code, r]));
  const day = jstDay(nowSec());
  const stmts: D1PreparedStatement[] = [];
  const jobs: Job[] = [];
  for (const it of items) {
    const k = known.get(it.itemCode);
    if (k?.product_id) {
      stmts.push(env.DB.prepare('INSERT OR REPLACE INTO rank_daily (product_id, day, genre_id, rank) VALUES (?, ?, ?, ?)').bind(k.product_id, day, genreId, it.rank));
    } else if (!k || k.checked_at < nowSec() - 30 * 86400) {
      jobs.push({ type: 'resolve', itemCode: it.itemCode, title: it.title, price: it.offer.price, genreId, rank: it.rank });
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  await sendAll(env, jobs);
}

async function resolve(env: Env, job: Extract<Job, { type: 'resolve' }>) {
  const { yahoo } = adaptersFrom(env);
  if (!yahoo) return;
  const hits = await yahoo.search(cleanTitle(job.title).slice(0, 60), 20);
  const jan = pickJan(job.title, job.price, hits);
  const now = nowSec();
  if (!jan) {
    await env.DB.prepare('INSERT OR REPLACE INTO rakuten_codes (item_code, product_id, checked_at) VALUES (?, NULL, ?)').bind(job.itemCode, now).run();
    return;
  }
  const root = job.genreId === '0' ? null : genreName(job.genreId);
  await env.DB.prepare(
    'INSERT INTO products (jan, title, root_genre, first_seen) VALUES (?, ?, ?, ?) ON CONFLICT(jan) DO UPDATE SET root_genre = COALESCE(products.root_genre, excluded.root_genre)'
  ).bind(jan, cleanTitle(job.title).slice(0, 120), root, now).run();
  const p = await env.DB.prepare('SELECT id FROM products WHERE jan = ?').bind(jan).first<{ id: number }>();
  if (!p) return;
  await env.DB.batch([
    env.DB.prepare('INSERT OR REPLACE INTO rakuten_codes (item_code, product_id, checked_at) VALUES (?, ?, ?)').bind(job.itemCode, p.id, now),
    env.DB.prepare('INSERT OR REPLACE INTO rank_daily (product_id, day, genre_id, rank) VALUES (?, ?, ?, ?)').bind(p.id, jstDay(now), job.genreId, job.rank)
  ]);
  await sleep(1000); // Yahoo! への連続アクセスは 1 秒あける
  await refresh(env, p.id);
}

interface ProductRow {
  id: number; jan: string; title: string; image: string | null; root_genre: string | null; leaf_genre: string | null;
  first_seen: number; hist: string; ai: string | null;
}

async function saleState(env: Env): Promise<SaleState | null> {
  const s = await env.KV.get('sale', 'json');
  return (s as SaleState | null) ?? null;
}

export async function refresh(env: Env, productId: number) {
  const p = await env.DB.prepare('SELECT id, jan, title, image, root_genre, leaf_genre, first_seen, hist, ai FROM products WHERE id = ?')
    .bind(productId).first<ProductRow>();
  if (!p) return;
  const ad = adaptersFrom(env);
  const now = nowSec();
  const today = dayIndex(now);
  const day = jstDay(now);

  const settled = await Promise.allSettled(ad.shops.map((a) => a.offersByJan(p.jan)));
  const offers: Offer[] = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') offers.push(...r.value);
    else console.warn(`${ad.shops[i].name} の取得に失敗（商品 ${p.id}）: ${redact(String(r.reason))}`);
  });
  const agg = aggregate(offers);
  if (!agg.shops.length) {
    await env.DB.prepare('UPDATE products SET last_refresh = ? WHERE id = ?').bind(now, p.id).run();
    return;
  }
  const best = agg.shops[0];
  const bestEff = effective(best);

  let hist = JSON.parse(p.hist) as [number, number][];
  hist = hist.filter(([d]) => d !== today && d > today - HIST_DAYS);
  hist.push([today, bestEff]);

  const ranks = await env.DB.prepare('SELECT day, MIN(rank) AS rank FROM rank_daily WHERE product_id = ? AND day >= ? GROUP BY day ORDER BY day DESC LIMIT 2')
    .bind(p.id, jstDay(now - 3 * 86400)).all<{ day: string; rank: number }>();
  const rank = ranks.results[0]?.rank;
  const rankPrev = ranks.results[1]?.rank;

  const sale = await saleState(env);
  const w = windows(sale, today, sale ? dayIndex(sale.start) : undefined);
  const m = computeMetrics({
    hist, today, now: bestEff, nowBody: best.price,
    marketMedian: agg.marketMedian, regular: agg.regular, listPrice: agg.listPrice,
    rating: agg.rating, reviews: agg.reviews, rank, rankPrev, windows: w
  });
  const ai = p.ai ? (JSON.parse(p.ai) as { name?: string; desc?: string }) : null;
  const rootGenre = p.root_genre ?? agg.rootGenreName ?? 'その他';
  const card = makeCard({
    id: p.id, title: ai?.name || p.title, image: agg.image ?? p.image ?? undefined, rootGenre,
    leafGenre: agg.genreName ?? p.leaf_genre ?? undefined, firstSeen: p.first_seen, now,
    rating: agg.rating, reviews: agg.reviews, rank, shops: agg.shops, hist, m, listPrice: agg.listPrice,
    description: ai?.desc || agg.description?.slice(0, 120), jan: p.jan
  });

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      'UPDATE products SET last_refresh = ?, hist = ?, metrics = ?, card = ?, image = COALESCE(?, image), root_genre = ?, leaf_genre = COALESCE(?, leaf_genre) WHERE id = ?'
    ).bind(now, JSON.stringify(hist), JSON.stringify(m), JSON.stringify(card), agg.image ?? null, rootGenre, agg.genreName ?? null, p.id)
  ];
  for (const s of agg.shops) {
    stmts.push(env.DB.prepare(
      `INSERT OR REPLACE INTO offers_daily (product_id, day, shop, price, points, ship, ship_known, list_price, regular_price, url, rating, reviews, offers_n, market_median)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(p.id, day, s.shop, s.price, s.points, s.ship, s.shipKnown ? 1 : 0, s.listPrice ?? null, s.regularPrice ?? null, s.url,
      s.rating ?? null, s.reviews ?? null, s.offersN, agg.marketMedian ?? null));
  }
  // セール期間の手がかり：この商品の出品に付いていた期間を、ショップ×期間ごとに 1 票
  const seen = new Set<string>();
  for (const pr of agg.periods) {
    const k = `${pr.shop}:${pr.start}:${pr.end}`;
    if (seen.has(k)) continue;
    seen.add(k);
    stmts.push(env.DB.prepare(
      'INSERT INTO sale_signals (day, shop, start_at, end_at, n) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, shop, start_at, end_at) DO UPDATE SET n = n + 1'
    ).bind(day, pr.shop, pr.start, pr.end));
  }
  await env.DB.batch(stmts);
}

async function enrichProduct(env: Env, productId: number) {
  if (!env.OPENAI_API_KEY) return;
  const p = await env.DB.prepare('SELECT id, title, root_genre, leaf_genre, card FROM products WHERE id = ?')
    .bind(productId).first<{ id: number; title: string; root_genre: string | null; leaf_genre: string | null; card: string | null }>();
  if (!p?.card) return;
  const card = JSON.parse(p.card);
  const info = await enrich(env.OPENAI_API_KEY, env.OPENAI_MODEL, {
    title: p.title, genre: p.leaf_genre ?? p.root_genre ?? '', description: card.desc, price: card.sh?.[0]?.p ?? 0
  });
  if (!info) return;
  const ser = info.ser === 'unknown' ? null : info.ser;
  if (info.name) card.n = info.name;
  if (info.desc) card.desc = info.desc;
  await env.DB.prepare('UPDATE products SET ai = ?, ai_at = ?, ser = ?, card = ? WHERE id = ?')
    .bind(JSON.stringify(info), nowSec(), ser, JSON.stringify(card), p.id).run();
}

// ───────────────────────── cron: セール判定と Tier の組み立て ─────────────────────────

export async function detectSale(env: Env): Promise<SaleState | null> {
  const now = nowSec();
  const since = jstDay(now - 2 * 86400);
  const sig = await env.DB.prepare('SELECT shop, start_at AS start, end_at AS end, SUM(n) AS n FROM sale_signals WHERE day >= ? GROUP BY shop, start_at, end_at')
    .bind(since).all<SaleSignal>();
  const market = await env.DB.prepare('SELECT day, tracked, discounted FROM market_daily WHERE day >= ? ORDER BY day')
    .bind(jstDay(now - 40 * 86400)).all<{ day: string; tracked: number; discounted: number }>();
  const { results: rows } = await env.DB.prepare('SELECT id, name, shop, start_at AS start, end_at AS end, source, confidence FROM sale_events WHERE end_at IS NULL OR end_at > ?')
    .bind(now - 30 * 86400).all<SaleEvent>();
  const events = [...rows];

  for (const found of [...detectFromPeriods(sig.results, now), detectFromIndex(market.results)]) {
    if (!found) continue;
    const { insert, update } = mergeEvent(events, found);
    if (insert) {
      const r = await env.DB.prepare('INSERT INTO sale_events (name, shop, start_at, end_at, source, confidence, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
        .bind(insert.name, insert.shop ?? null, insert.start, insert.end, insert.source, insert.confidence, now).first<{ id: number }>();
      events.push({ ...insert, id: r?.id });
    } else if (update) {
      await env.DB.prepare('UPDATE sale_events SET name = ?, start_at = ?, end_at = ?, source = ?, confidence = ?, updated_at = ? WHERE id = ?')
        .bind(update.name, update.start, update.end, update.source, update.confidence, now, update.id).run();
      const i = events.findIndex((e) => e.id === update.id);
      events[i] = update;
    }
  }
  const sale = currentSale(events, now);
  await env.KV.put('sale', JSON.stringify(sale));
  return sale;
}

export async function buildAndStore(env: Env) {
  const now = nowSec();
  const sale = await detectSale(env);
  const { results } = await env.DB.prepare(
    `SELECT p.id, COALESCE(p.root_genre, 'その他') AS genre, p.metrics, p.card, p.ai, p.ser,
            COALESCE(json_extract(p.card, '$.rc'), 0) AS reviews, COALESCE(v.n, 0) AS votes
       FROM products p LEFT JOIN (SELECT product_id, COUNT(*) AS n FROM votes GROUP BY product_id) v ON v.product_id = p.id
      WHERE p.last_refresh > ? AND p.card IS NOT NULL AND p.metrics IS NOT NULL`
  ).bind(now - 3 * 86400).all<BuildRow>();

  // 値下がり指数（セール開始の推定用）
  const ms = results.map((r) => JSON.parse(r.metrics) as Metrics);
  const discounted = ms.filter((m) => m.real >= 0.1).length;
  await env.DB.prepare('INSERT OR REPLACE INTO market_daily (day, tracked, discounted) VALUES (?, ?, ?)').bind(jstDay(now), ms.length, discounted).run();

  // まだ 1 件も無いうち（最初の取得前）は書き込まず、デモデータを出したままにする
  if (results.length) await env.KV.put('tiers', buildTiers(results, sale, now));

  // 上位に出ていて、まだ AI の説明が無い商品を補う
  if (env.OPENAI_API_KEY) {
    const { results: need } = await env.DB.prepare(
      `SELECT id FROM products WHERE last_refresh > ? AND metrics IS NOT NULL AND (ai_at IS NULL OR ai_at < ?)
         AND json_extract(metrics, '$.D') >= 45 ORDER BY json_extract(metrics, '$.D') DESC LIMIT ?`
    ).bind(now - 86400, now - 30 * 86400, num(env.ENRICH_PER_RUN, 20)).all<{ id: number }>();
    await sendAll(env, need.map((r): Job => ({ type: 'enrich', productId: r.id })));
  }
  return { items: results.length, sale: sale?.name ?? null };
}

