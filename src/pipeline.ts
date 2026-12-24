// 取得パイプライン（Cloudflare 層）：cron でジョブを積み、Queue で 1 件ずつ処理し、cron で Tier を組み立てる。
// ドメイン（通販・ゲームなど）の違いは Domain 越しにだけ扱う。ここにはショップ名も API も出てこない。
import { enrich, KINDS, PROMPT_VERSION, PV_KEEP, type Effort, type Kind, type EnrichOptions, type Facts, type Route } from './ai';
import { domainFrom, scoringOf } from './domain';
import {
  AMZ_STALE_SEC, sizeOddOf, sizeCoreOf, soldOf, soldUsual, scaleNow, buildTiers, computeMetrics, contentShown, dayIndexOfDay, dayInfoOf, dropSolo, dropUntrusted, listCapOf, listBaseOf, isBookGenre, isFashion, isAmazonBrand, LIST_CAP_BOOK, LIST_CAP_RATIO, trustCap, usualCapOf, currentSale, dayIndex, detectFromIndex, detectFromPeriods, effective, jstDay, makeCard,
  mergeEvent, nowSec, windows, siteState, buildRecap, type Recap, type RecapTier, type SiteMode, type SiteState, type BuildRow, type PriorityLists, type Candidate, type Collected, type Domain, type Metrics, type SellerBest, type SaleEvent, type SaleSignal, type SaleState
} from './engine';
import type { Env } from './env';
import { d1Budget, makeBudget, type AiBudget, type BudgetDb, type Pool } from './aiBudget';
import { addCodes } from './i18n/tiers';
import { kindCode } from './i18n/codes';
import { num } from './env';
import { chunk, type Job } from './jobs';
import { redact, SkipError } from './lib/http';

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

const rootGenreName = (d: Domain, genreId: string): string | null => {
  const g = d.genres.find((x) => x.id === genreId);
  return g && !g.broad ? g.name : null;
};

// ───────────────────────── cron: ジョブを積む ─────────────────────────

export async function scheduleCrawl(env: Env) {
  const d = domainFrom(env);
  const jobs: Job[] = [];
  if (d.canDiscover && d.genres.length) {
    // 前回の続きから n ジャンル。genre_pos は通算の位置で、ジャンルを何周目に回るか（visit）を出すのに使う
    const len = d.genres.length;
    const pos = Number((await getState(env, 'genre_pos')) ?? (await getState(env, 'genre_cursor')) ?? 0);
    const n = Math.min(num(env.DISCOVER_GENRES_PER_RUN, 4), len);
    for (let i = 0; i < n; i++) jobs.push({ type: 'discover', genreId: d.genres[(pos + i) % len].id, visit: Math.floor((pos + i) / len) });
    await setState(env, 'genre_pos', String(pos + n));
    await setState(env, 'genre_cursor', String((pos + n) % len));
  }
  if (d.deals && Number(env.DEALS_PER_RUN ?? 0) > 0) jobs.push({ type: 'deals' });
  if (d.canCollect) {
    const ids = await refreshPlan(env);
    for (const c of chunk(ids.all, num(env.JOB_BATCH, 4))) jobs.push({ type: 'refresh', productIds: c });
    console.log(`取り直し（${ids.mode}）: 優先枠 ${ids.hot} 件 ${JSON.stringify(ids.hotKinds)}（うち Amazon が最安の S/A を先に ${ids.amzHot} 件）・残りの A ${ids.warm} 件・答え合わせ ${ids.recap} 件・そのほか ${ids.rest} 件（優先枠の候補 ${ids.hotPool} 件）`);
  }
  await sendAll(env, jobs);
  return { queued: jobs.length };
}

const PRIORITY_KEY = 'priority';

/** アーカイブ中の答え合わせの品（KV recap:<セールID> の品）。アーカイブでなければ空 */
async function recapIds(env: Env): Promise<number[]> {
  if (!env.KV) return [];
  const st = (await env.KV.get(MODE_KEY, 'json')) as SiteState | null;
  if (st?.mode !== 'archive' || st.sale?.id == null) return [];
  const r = (await env.KV.get(recapKeyOf(st.sale.id), 'json')) as Recap | null;
  return r ? Object.keys(r.items).map(Number) : [];
}

/**
 * この回に取り直す品。
 * 1. 優先枠（PRIORITY_SLOT 件、既定 225）：S 全部 → アリが付いた品 → A のすぐ下の B 上位 → 残りは A の上位。55 分たっていれば毎回。
 *    取り直す順は、表示価格がいちばん安い店が Amazon の S/A を先に、あとは古い順
 * 2. 優先枠に入らなかった A：3 時間たっていれば
 * 3. そのほか：6 時間より前に更新した物を古い順に。割引 60% 以上を履歴から出している物は、1 時間たてば先に
 *    （当てにならない Amazon の価格が普段の価格に入っていれば、取り直しで外れる）
 * 合わせて REFRESH_PER_RUN 件まで
 */
export async function refreshPlan(env: Env, now = nowSec()) {
  const limit = num(env.REFRESH_PER_RUN, 200);
  const legacy = env.REFRESH_MODE !== 'priority';
  let raw = legacy ? null : await getState(env, PRIORITY_KEY);
  if (!legacy && !raw) {
    // まだ並びが無い（priority にして最初の回）：今の行から組み立てと同じ計算で作る（KV には置かない）
    let made: PriorityLists | null = null;
    const rows = await buildRows(env, now);
    if (rows.length) buildTiers(rows, null, now, { scoring: scoringOf(domainFrom(env)), onPriority: (x) => { made = x; } });
    if (made) {
      const m = made as PriorityLists;
      raw = JSON.stringify({ S: m.S, A: m.A, border: m.border });
      await setState(env, PRIORITY_KEY, raw);
    }
  }
  const p = raw ? (JSON.parse(raw) as { S: number[]; A: number[]; border: number[] }) : { S: [], A: [], border: [] };
  const { results: voted } = legacy ? { results: [] as { id: number }[] } : await env.DB.prepare('SELECT DISTINCT product_id AS id FROM votes').all<{ id: number }>();
  const slot = num(env.PRIORITY_SLOT, 225);
  const vset = new Set(voted.map((v) => v.id));
  const hotPool = [...new Set([...p.S, ...voted.map((v) => v.id), ...p.border, ...p.A])].slice(0, slot);
  const hotSet = new Set(hotPool);
  const warmPool = p.A.filter((id) => !hotSet.has(id));
  // id の一覧から、age 秒より前に更新した物を古い順に（D1 の 1 文の引数は 100 個までなので分ける）
  // first：先に回す物（毎時枠では、表示価格がいちばん安い店が Amazon の S/A。Amazon の値動きは速いので）
  const due = async (pool: number[], age: number, first?: (x: { id: number; k: string | null }) => boolean) => {
    const out: { id: number; t: number; k: string | null }[] = [];
    for (const c of chunk(pool, 90)) {
      const { results } = await env.DB.prepare(`SELECT id, last_refresh AS t, json_extract(card, '$.sh[0].k') AS k FROM products WHERE last_refresh < ? AND id IN (${c.map(() => '?').join(',')})`)
        .bind(now - age, ...c).all<{ id: number; t: number; k: string | null }>();
      out.push(...results);
    }
    const f = (x: { id: number; k: string | null }) => (first?.(x) ? 0 : 1);
    return out.sort((a, b) => f(a) - f(b) || a.t - b.t);
  };
  const saSet = new Set([...p.S, ...p.A]);
  const amzFirst = (x: { id: number; k: string | null }) => x.k === 'a' && saSet.has(x.id);
  const hotRows = (await due(hotPool, 3300, amzFirst)).slice(0, limit);
  const hot = hotRows.map((x) => x.id);
  const warm = (await due(warmPool, 3 * 3600)).slice(0, limit - hot.length).map((x) => x.id);
  // アーカイブ中：答え合わせの品（終了時点の S・A・TRAP）を、20 時間たっていれば取り直す（1 日 1 回は値段を確かめる）
  const recapPool = legacy ? [] : (await recapIds(env)).filter((id) => !hotSet.has(id) && !warm.includes(id));
  const recap = (await due(recapPool, 20 * 3600)).slice(0, limit - hot.length - warm.length).map((x) => x.id);
  const taken = new Set([...hot, ...warm, ...recap]);
  const { results } = await env.DB.prepare(
    `SELECT id FROM products
      WHERE last_refresh < ? OR (last_refresh < ? AND json_extract(metrics, '$.real') >= 0.6 AND json_extract(metrics, '$.usualSrc') = 'history')
      ORDER BY (json_extract(metrics, '$.real') >= 0.6 AND json_extract(metrics, '$.usualSrc') = 'history') DESC, last_refresh LIMIT ?`)
    .bind(now - num(env.REFRESH_REST_AGE, 6 * 3600), now - 3300, limit)
    .all<{ id: number }>();
  const rest = results.map((r) => r.id).filter((id) => !taken.has(id)).slice(0, limit - taken.size);
  // 優先枠の内訳（S / アリ付き / A のすぐ下の B / 上位 A）。1 件が複数に当たるときは前の方で数える
  const sSet = new Set(p.S), bSet = new Set(p.border);
  const kindOf = (id: number) => (sSet.has(id) ? 'S' : vset.has(id) ? 'アリ' : bSet.has(id) ? '境のB' : 'A');
  const hotKinds: Record<string, number> = { S: 0, アリ: 0, 境のB: 0, A: 0 };
  for (const id of hot) hotKinds[kindOf(id)]++;
  const amzHot = hotRows.filter(amzFirst).length;
  return { all: [...hot, ...warm, ...recap, ...rest], hot: hot.length, warm: warm.length, recap: recap.length, rest: rest.length, hotPool: hotPool.length, hotKinds, amzHot, mode: legacy ? 'legacy' : 'priority' };
}

// ───────────────────────── Queue: 1 件ずつ処理 ─────────────────────────

export async function runJob(env: Env, job: Job) {
  const d = domainFrom(env);
  switch (job.type) {
    case 'discover': return discover(env, d, job.genreId, job.visit);
    case 'deals': return deals(env, d);
    case 'resolve': return each('resolve', job.cands, (c) => resolve(env, d, c));
    case 'refresh': return each('refresh', job.productIds, (id) => refresh(env, d, id));
    case 'enrich': return enrichProduct(env, job.productId);
  }
}

/** まとめたジョブを 1 件ずつ処理する。1 件の失敗で残りを止めない（失敗した物は次の巡回でまた拾う） */
async function each<T>(kind: string, items: T[], fn: (x: T) => Promise<unknown>) {
  let failed = 0;
  for (const x of items) {
    try { await fn(x); } catch (e) {
      if (e instanceof SkipError) continue; // 止めている API の分は失敗と数えない（次の回で拾う）
      failed++; console.warn(`job ${kind}: ${redact(String(e))}`);
    }
  }
  if (failed && failed === items.length) throw new Error(`${kind} がすべて失敗（${failed} 件）`);
}

async function discover(env: Env, d: Domain, genreId: string, visit?: number) {
  let cands: Candidate[];
  try {
    cands = await d.discover(genreId, visit);
  } catch (e) {
    if (!(e instanceof SkipError)) console.warn(`探索に失敗（ジャンル ${genreId}）: ${redact(String(e))}`);
    return; // そのジャンルだけ飛ばす
  }
  await queueCandidates(env, cands);
}

/** 目玉枠：Deals から候補を取り、調べた探索元の ID を覚えてから、普通の候補と同じように解決に回す */
async function deals(env: Env, d: Domain) {
  let r: { cands: Candidate[]; checked: string[] };
  try {
    r = await d.deals!(num(env.DEALS_PER_RUN, 20), async (codes) => {
      if (!codes.length) return new Set();
      // parent:親ASIN は、その親の品をもう追っているか（products.parent_asin）
      const ps = codes.filter((c) => c.startsWith('parent:')).map((c) => c.slice(7));
      if (ps.length) {
        const { results } = await env.DB.prepare(`SELECT DISTINCT parent_asin AS p FROM products WHERE parent_asin IN (${ps.map(() => '?').join(',')})`)
          .bind(...ps).all<{ p: string }>();
        return new Set(results.map((x) => 'parent:' + x.p));
      }
      const { results } = await env.DB.prepare(
        `SELECT code FROM source_codes WHERE code IN (${codes.map(() => '?').join(',')}) AND checked_at > ?`
      ).bind(...codes, nowSec() - 30 * 86400).all<{ code: string }>();
      return new Set(results.map((x) => x.code));
    }, { pages: num(env.DEALS_PAGES, 1), tokens: num(env.DEALS_TOKENS, 120) });
  } catch (e) {
    console.warn(`目玉枠の取得に失敗: ${redact(String(e))}`);
    return;
  }
  const now = nowSec();
  if (r.checked.length) {
    await env.DB.batch(r.checked.map((code) =>
      env.DB.prepare('INSERT OR REPLACE INTO source_codes (code, product_id, checked_at) VALUES (?, NULL, ?)').bind(code, now)));
  }
  const fresh = await queueCandidates(env, r.cands);
  console.log(`目玉枠: Deals から ${r.checked.length} 件を調べ、JAN が分かった ${r.cands.length} 件のうち、新しい ${fresh} 件を解決に回す`);
}

/** 候補のうち、まだ知らない物を解決のジョブに積む。積んだ数を返す */
async function queueCandidates(env: Env, cands: Candidate[]): Promise<number> {
  if (!cands.length) return 0;
  const codes = cands.map((c) => c.code);
  const { results } = await env.DB.prepare(
    `SELECT code, product_id, checked_at FROM source_codes WHERE code IN (${codes.map(() => '?').join(',')})`
  ).bind(...codes).all<{ code: string; product_id: number | null; checked_at: number }>();
  const known = new Map(results.map((r) => [r.code, r]));
  const day = jstDay(nowSec());
  const stmts: D1PreparedStatement[] = [];
  const fresh: Candidate[] = [];
  for (const c of cands) {
    const k = known.get(c.code);
    if (k?.product_id) {
      if (c.rank !== undefined) stmts.push(env.DB.prepare('INSERT OR REPLACE INTO rank_daily (product_id, day, genre_id, rank) VALUES (?, ?, ?, ?)').bind(k.product_id, day, c.genreId, c.rank));
    } else if (!k || k.checked_at < nowSec() - 30 * 86400) {
      fresh.push(c);
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  await sendAll(env, chunk(fresh, num(env.JOB_BATCH, 4)).map((cands): Job => ({ type: 'resolve', cands })));
  return fresh.length;
}

async function resolve(env: Env, d: Domain, c: Candidate) {
  const found = await d.resolve(c);
  const now = nowSec();
  if (!found) {
    await env.DB.prepare('INSERT OR REPLACE INTO source_codes (code, product_id, checked_at) VALUES (?, NULL, ?)').bind(c.code, now).run();
    return;
  }
  await env.DB.prepare(
    'INSERT INTO products (item_key, title, root_genre, first_seen) VALUES (?, ?, ?, ?) ON CONFLICT(item_key) DO UPDATE SET root_genre = COALESCE(products.root_genre, excluded.root_genre)'
  ).bind(found.key, found.title, rootGenreName(d, c.genreId), now).run();
  const p = await env.DB.prepare('SELECT id FROM products WHERE item_key = ?').bind(found.key).first<{ id: number }>();
  if (!p) return;
  await env.DB.batch([
    env.DB.prepare('INSERT OR REPLACE INTO source_codes (code, product_id, checked_at) VALUES (?, ?, ?)').bind(c.code, p.id, now),
    ...(c.rank !== undefined
      ? [env.DB.prepare('INSERT OR REPLACE INTO rank_daily (product_id, day, genre_id, rank) VALUES (?, ?, ?, ?)').bind(p.id, jstDay(now), c.genreId, c.rank)]
      : [])
  ]);
  await refresh(env, d, p.id);
}

export interface ProductRow {
  id: number; item_key: string; title: string; image: string | null; root_genre: string | null; leaf_genre: string | null;
  first_seen: number; hist: string; ai: string | null;
  // 前のカードのゲームの項目（発売日・タグ・評価の言葉）。今回の取得に無かったときに引き継ぐ（refresh だけが読む）
  prev_rel?: number | null; prev_tg?: string | null; prev_rd?: string | null;
}

async function saleState(env: Env): Promise<SaleState | null> {
  return ((await env.KV.get('sale', 'json')) as SaleState | null) ?? null;
}

/** 価格・普段の価格・採点・カードを出す（書かない）。refresh と、確かめる用の scores モードが使う */
export async function assess(env: Env, d: Domain, p: ProductRow, col: Collected, now: number) {
  const today = dayIndex(now);
  const best = col.sellers[0];
  const bestEff = effective(best);

  let hist = JSON.parse(p.hist) as [number, number][];
  hist = hist.filter(([x]) => x !== today && x > today - HIST_DAYS);
  // 自前で観測した日（offers_daily に記録のある日）。出品者 1 人の日の見分けにも使う
  const od = await env.DB.prepare('SELECT day, offers_n, reviews FROM offers_daily WHERE product_id = ? AND day >= ?')
    .bind(p.id, jstDay(now - HIST_DAYS * 86400)).all<{ day: string; offers_n: number | null; reviews: number | null }>();
  const days = dayInfoOf(od.results, dayIndexOfDay);
  // 売り手の過去の価格（Keepa の Amazon 履歴）。Keepa が返した期間の、自前で観測していない日は毎回 Keepa から作り直す
  // （本体優先・出品者価格は裏付けのある日だけの今のルールで、前に入れた日を上書きする）。自前で観測した日は残す
  if (col.pastFrom !== undefined) {
    const from = dayIndex(col.pastFrom);
    hist = hist.filter(([x]) => x < from || days.has(x));
  }
  const filled = new Set<number>();
  if (col.past?.length) {
    const have = new Set(hist.map(([x]) => x));
    for (const [t, price] of col.past) {
      const x = dayIndex(t);
      if (x < today && x > today - HIST_DAYS && !have.has(x) && price > 0) { hist.push([x, price]); have.add(x); filled.add(x); }
    }
    hist.sort((a, b) => a[0] - b[0]);
    // 前の取得で埋めた日も数える（記録が Keepa の値と同じ日 = Keepa 由来）
    const kv = new Map(col.past.map(([t, price]) => [dayIndex(t), price]));
    for (const [x, price] of hist) if (kv.get(x) === price) filled.add(x);
  }
  hist.push([today, bestEff]);
  // 相場（Amazon 以外の出品があるとき）の 3 倍を超える価格は信用しない：履歴から外し（保存する履歴も掃除される）、
  // 通常価格・参考価格にも使わない。外して履歴が足りなくなれば、computeMetrics が相場基準に戻す
  const cap = trustCap(col.otherMedian);
  hist = [...dropUntrusted(hist.slice(0, -1), cap).hist, hist[hist.length - 1]]; // 今日の価格（いちばん安い出品）は残す
  // 出品者 1 人・レビューが少ない日の、今日の相場より大きく高い価格も外す（吊り上げで普段や最安の記録を作らせない）
  const offersN = col.sellers.reduce((n, s) => n + s.offersN, 0);
  const usualCap = usualCapOf(col.marketMedian, offersN);
  let soloDropped = 0;
  if (usualCap) {
    const r = dropSolo(hist.slice(0, -1), days, col.marketMedian, offersN, { offers: 1, reviews: col.reviews ?? 0 });
    hist = [...r.hist, hist[hist.length - 1]];
    soloDropped = r.dropped;
  }
  const regular = col.regular && col.regular <= cap ? col.regular : undefined;
  // 普段の価格は参考価格（Amazon、無ければ他店）の 1.2 倍まで。本は定価まで
  const amzList = col.sellers.find((s) => s.seller === 'a')?.listPrice;
  const listBase = listBaseOf(amzList, col.sellers.filter((s) => s.seller !== 'a').map((s) => s.listPrice), cap);
  const listCap = listCapOf(listBase, isBookGenre(p.root_genre ?? col.rootGenre, col.leafGenre ?? p.leaf_genre, p.title) ? LIST_CAP_BOOK : LIST_CAP_RATIO);
  const listPrice = col.listPrice && col.listPrice <= cap ? col.listPrice : undefined;

  const ranks = await env.DB.prepare('SELECT day, MIN(rank) AS rank FROM rank_daily WHERE product_id = ? AND day >= ? GROUP BY day ORDER BY day DESC LIMIT 2')
    .bind(p.id, jstDay(now - 3 * 86400)).all<{ day: string; rank: number }>();
  const rank = ranks.results[0]?.rank;
  const rankPrev = ranks.results[1]?.rank;

  const sale = await saleState(env);
  const win = windows(sale, today, sale ? dayIndex(sale.start) : undefined);
  const m = computeMetrics({
    hist, today, now: bestEff, nowBody: best.price,
    marketMedian: col.marketMedian, usualCap, listCap, regular, listPrice,
    rating: col.rating, reviews: col.reviews, rank, rankPrev,
    windows: win
  }, scoringOf(d));
  // Amazon（Keepa）の裏付け：比べる期間のうち Amazon 本体の価格があった日と、その日が普段の ±10% に入ったか（十分な履歴の判定に使う）
  if (col.amz && m.ub?.from !== undefined && m.ub.to !== undefined) {
    const own = new Set(col.amz.ownDays.map(dayIndex));
    const win = hist.filter(([x]) => x >= m.ub!.from! && x <= m.ub!.to!);
    const ownWin = win.filter(([x]) => own.has(x));
    const { ownDays: _o, sold: _s, ...st } = col.amz;
    const near = ([, v]: [number, number]) => Math.abs(v / m.usual - 1) <= 0.1;
    // 直近 120 日で、Amazon 本体の価格が普段の ±10% だった日数（1 店で大きな割引の裏付け。thinAmz）
    const in120 = hist.filter(([x]) => x > today - 120 && own.has(x)).filter(near).length;
    m.ev = { n: win.length, own: ownWin.length, in: ownWin.filter(near).length, in120, ...st,
      ...(isAmazonBrand(col.detail?.brand?.v, col.detail?.maker?.v) ? { ab: true } : {}) };
  }
  const ai = p.ai ? (JSON.parse(p.ai) as { name?: string; desc?: string; kind?: string }) : null;
  const rootGenre = p.root_genre ?? col.rootGenre ?? 'その他';
  // 服・靴：比べる期間の売れた日の価格（記録だけ。採点には使わない）
  if (col.amz?.sold?.length && m.usualSrc === 'history' && isFashion(rootGenre, col.leafGenre ?? p.leaf_genre, p.title, ai?.kind ?? null)) {
    const s = soldOf(hist, col.amz.sold.map(dayIndex), win.baseline);
    if (s) m.sold = s;
  }
  const card = makeCard({
    id: p.id, key: p.item_key, title: ai?.name || p.title, originalTitle: p.title, image: col.image ?? p.image ?? undefined, rootGenre,
    leafGenre: col.leafGenre ?? p.leaf_genre ?? undefined, firstSeen: p.first_seen, now,
    rating: col.rating, reviews: col.reviews, rank, sellers: col.sellers.map((s) => ({ ...s, at: Math.min(s.at ?? now, now) })), links: col.links, hist, m, listPrice,
    description: ai?.desc || col.description?.slice(0, 120), packQty: col.packQty,
    // 量が入れ物の大きさ（スーツケースの 40L など）の種類では、量あたりの価格を出さない
    content: contentShown(col.content, { kind: ai?.kind, leaf: col.leafGenre ?? p.leaf_genre, title: p.title }) ? col.content : undefined, filled,
    // 今回の取得に無い項目は前のカードから引き継ぐ（Steam の検索に出ず個別 API で取った回は発売日・タグ・評価の言葉が来ない。
    // そのたびに消える・戻るで毎回カードを書き直さない）
    released: col.released ?? p.prev_rel ?? undefined,
    game: col.game && {
      ...col.game,
      tags: col.game.tags ?? tagsOfPrev(p.prev_tg),
      reviewWord: col.game.reviewWord ?? p.prev_rd ?? undefined
    }
  });

  return { hist, m, card, rootGenre, guard: { trustCap: cap, usualCap, listCap, offersN, solo: soloDropped } };
}

function tagsOfPrev(raw: string | null | undefined): number[] | undefined {
  if (!raw) return undefined;
  try { const v = JSON.parse(raw); return Array.isArray(v) && v.length ? v.filter((x) => typeof x === 'number') : undefined; } catch { return undefined; }
}

/** offers_daily の前の行と、今日書く中身が同じか（'changes' のときに書かない判定） */
// 評価・レビュー数は比べない（日中に小さく揺れるので、それだけでは書かない。値段などが変わった日に一緒に入る）
export function sameOffer(r: Record<string, unknown>, s: SellerBest, marketMedian: number | undefined): boolean {
  const v = [s.price, s.points, s.ship, s.shipKnown ? 1 : 0, s.listPrice ?? null, s.regularPrice ?? null, s.url, s.offersN, marketMedian ?? null];
  const w = [r.price, r.points, r.ship, r.ship_known, r.list_price, r.regular_price, r.url, r.offers_n, r.market_median];
  return v.every((x, i) => (x ?? null) === (w[i] ?? null));
}

export async function refresh(env: Env, d: Domain, productId: number) {
  const p = await env.DB.prepare(
    `SELECT id, item_key, title, image, root_genre, leaf_genre, first_seen, hist, ai,
            json_extract(card, '$.rel') AS prev_rel, json_extract(card, '$.tg') AS prev_tg, json_extract(card, '$.rd') AS prev_rd,
            (json_extract(metrics, '$.usualSrc') = 'history' AND json_extract(metrics, '$.real') >= 0.1
             AND json_array_length(card, '$.sh') = 1 AND json_extract(card, '$.sh[0].k') = 'a') AS cand
       FROM products WHERE id = ?`)
    .bind(productId).first<ProductRow & { cand: number | null }>();
  if (!p) return;
  const now = nowSec();
  const today = dayIndex(now);
  const day = jstDay(now);

  // Amazon のレビュー数（Keepa の rating=1、1 品 1 トークン増える）：KEEPA_RATING = 'candidates' なら「十分な履歴」の候補
  // （Amazon だけ・普段が履歴から・割引 10% 以上）だけ、'1' ならすべて
  const rating = env.KEEPA_RATING === '1' || (env.KEEPA_RATING === 'candidates' && p.cand === 1 && !isBookGenre(p.root_genre, p.leaf_genre, p.title));
  const col = await d.collect(p.item_key, { rating });
  if (!col.sellers.length) {
    // gone（売り場から消えた）ならカードを外す（組み立ては card のある品だけ。戻ってきたら次の取り直しで作り直す）
    if (col.gone || env.DOMAIN === 'steam') {
      await env.DB.prepare(`UPDATE products SET last_refresh = ?${col.gone ? ', card = NULL' : ''} WHERE id = ?`).bind(now, p.id).run();
      return;
    }
    // 値段が取れない（在庫切れ等）：card に oos（最初に取れなかった時刻、すでにあれば保つ）を付け、Tier の組み立てから外す。
    // card は NULL にしない（取り直しの順番が card を見ている）。値段が取れた回は makeCard で作り直すので oos は消える
    await env.DB.prepare(
      `UPDATE products SET last_refresh = ?, card = CASE WHEN card IS NULL THEN NULL ELSE json_set(card, '$.oos', COALESCE(json_extract(card, '$.oos'), ?)) END WHERE id = ?`
    ).bind(now, now, p.id).run();
    return;
  }
  const { hist, m, card, rootGenre } = await assess(env, d, p, col, now);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      'UPDATE products SET last_refresh = ?, hist = ?, metrics = ?, card = ?, image = COALESCE(?, image), root_genre = ?, leaf_genre = COALESCE(?, leaf_genre), detail = COALESCE(?, detail), asin = COALESCE(?, asin), long = COALESCE(?, long), parent_asin = COALESCE(?, parent_asin) WHERE id = ?'
    ).bind(now, JSON.stringify(hist), JSON.stringify(m), JSON.stringify(card), col.image ?? null, rootGenre, col.leafGenre ?? null, col.detail && Object.keys(col.detail).length ? JSON.stringify(col.detail) : null, col.asin ?? null, col.long ? JSON.stringify(col.long) : null, col.parentAsin ?? null, p.id)
  ];
  // 'changes'：売り手ごとの直近の行（今日の行があればそれ）と比べ、中身（評価・レビュー数を除く）が同じなら書かない
  const prev = new Map<string, Record<string, unknown>>();
  if (d.offersDaily === 'changes') {
    const { results } = await env.DB.prepare(
      'SELECT day, seller, price, points, ship, ship_known, list_price, regular_price, url, rating, reviews, offers_n, market_median FROM offers_daily WHERE product_id = ? AND day <= ? ORDER BY day DESC'
    ).bind(p.id, day).all<Record<string, unknown>>();
    for (const r of results) if (!prev.has(String(r.seller))) prev.set(String(r.seller), r);
  }
  for (const s of col.sellers) {
    const last = prev.get(s.seller);
    // 前の日の行と同じなら今日の行を立てない。今日の行があっても、評価・レビュー数の揺れだけなら書き直さない（値段などが変われば書く）
    if (last && sameOffer(last, s, col.marketMedian)) continue;
    stmts.push(env.DB.prepare(
      `INSERT OR REPLACE INTO offers_daily (product_id, day, seller, price, points, ship, ship_known, list_price, regular_price, url, rating, reviews, offers_n, market_median)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(p.id, day, s.seller, s.price, s.points, s.ship, s.shipKnown ? 1 : 0, s.listPrice ?? null, s.regularPrice ?? null, s.url,
      s.rating ?? null, s.reviews ?? null, s.offersN, col.marketMedian ?? null));
  }
  // セール期間の手がかり：この品目の出品に付いていた期間を、出どころ×期間ごとに 1 票
  const seen = new Set<string>();
  for (const pr of col.periods) {
    const k = `${pr.source}:${pr.start}:${pr.end}`;
    if (seen.has(k)) continue;
    seen.add(k);
    stmts.push(env.DB.prepare(
      'INSERT INTO sale_signals (day, origin, start_at, end_at, n) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, origin, start_at, end_at) DO UPDATE SET n = n + 1'
    ).bind(day, pr.source, pr.start, pr.end));
  }
  await env.DB.batch(stmts);
}

const budgets = new WeakMap<object, AiBudget>();
/** AI 補足のモデルと、1 日（UTC）の枠（src/aiBudget.ts）。枠は本番 D1（Actions では env.AI_BUDGET_DB）で予約・確定する */
export function aiRoutes(env: Env): { bulk: Route; hard?: Route; budget: AiBudget; limits: Record<Pool, number>; budgetDb: BudgetDb } {
  const effort = (env.OPENAI_EFFORT || 'low') as Effort;
  const bulk: Route = { model: env.OPENAI_MODEL, effort };
  // 強いモデルは none を受け付けないことがあるので、作り直しは少なくとも low
  const hard: Route | undefined = env.OPENAI_MODEL_HARD ? { model: env.OPENAI_MODEL_HARD, effort: effort === 'none' ? 'low' : effort } : undefined;
  // hard 枠 = gpt-6.1-sol＋gpt-6-luna（無料 1M/日）、bulk 枠 = gpt-5.6-luna（無料 10M/日）
  const limits: Record<Pool, number> = { hard: num(env.OPENAI_DAILY_BUDGET_HARD, 900_000), bulk: num(env.OPENAI_DAILY_BUDGET, 9_000_000) };
  const budgetDb = env.AI_BUDGET_DB ?? d1Budget(env.DB);
  let budget = budgets.get(budgetDb);
  if (!budget) { budget = makeBudget(budgetDb, limits); budgets.set(budgetDb, budget); }
  return { bulk, hard, budget, limits, budgetDb };
}

async function enrichProduct(env: Env, productId: number) {
  if (!env.OPENAI_API_KEY) return;
  const p = await env.DB.prepare('SELECT id, item_key, title, root_genre, leaf_genre, card, detail FROM products WHERE id = ?')
    .bind(productId).first<{ id: number; item_key: string; title: string; root_genre: string | null; leaf_genre: string | null; card: string | null; detail: string | null }>();
  if (!p?.card) return;
  const card = JSON.parse(p.card);
  const { bulk, hard, budget } = aiRoutes(env);
  const guess = domainFrom(env).classify?.({ title: p.title, leaf: p.leaf_genre, ai: null });
  const info = await enrich(env.OPENAI_API_KEY, bulk, factsOf(p, card), { hard, guess, budget });
  if (!info) return;
  // 検査に通らなかった（name が空）ときは、元の商品名に戻す
  card.n = info.name || p.title;
  card.on = info.name && info.name !== p.title ? p.title : undefined;
  if (info.desc) card.desc = info.desc;
  await env.DB.prepare('UPDATE products SET ai = ?, ai_at = ?, ser = ?, card = ? WHERE id = ?')
    .bind(JSON.stringify(info), nowSec(), info.ser === 'unknown' ? null : info.ser, JSON.stringify(card), p.id).run();
}

/** enrich に渡す事実（D1 の行とカードから） */
export function factsOf(
  p: { item_key: string; title: string; root_genre: string | null; leaf_genre: string | null; detail: string | null },
  card: { sh?: { p: number }[] }
): Facts {
  return {
    title: p.title,
    detail: p.detail ? JSON.parse(p.detail) : null,
    jan: /^\d{8,14}$/.test(p.item_key) ? p.item_key : undefined,
    price: card.sh?.[0]?.p,
    genre: [p.root_genre, p.leaf_genre].filter(Boolean).join(' > ') || undefined
  };
}

// ───────────────────────── cron: セール判定と Tier の組み立て ─────────────────────────

/** いまのモードの置き場所（KV）。/api/tiers・/api/health が読む */
export const MODE_KEY = 'mode';
/** 管理 API で入れるモードの上書き（'active' / 'waiting' / 'archive'。無ければ自動） */
export const MODE_OVERRIDE_KEY = 'mode_override';

export async function detect(env: Env): Promise<{ sale: SaleState | null; state: SiteState }> {
  const d = domainFrom(env);
  const now = nowSec();
  const sig = await env.DB.prepare('SELECT origin, start_at AS start, end_at AS end, SUM(n) AS n FROM sale_signals WHERE day >= ? GROUP BY origin, start_at, end_at')
    .bind(jstDay(now - 2 * 86400)).all<SaleSignal>();
  const market = await env.DB.prepare('SELECT day, tracked, discounted FROM market_daily WHERE day >= ? ORDER BY day')
    .bind(jstDay(now - 40 * 86400)).all<{ day: string; tracked: number; discounted: number }>();
  const { results: rows } = await env.DB.prepare(
    'SELECT id, name, origin, start_at AS start, end_at AS end, source, confidence FROM sale_events WHERE end_at IS NULL OR end_at > ?'
  ).bind(now - 30 * 86400).all<SaleEvent>();
  const events = [...rows];

  for (const found of [...detectFromPeriods(sig.results, now, d.saleName), detectFromIndex(market.results, d.saleName)]) {
    if (!found) continue;
    const { insert, update } = mergeEvent(events, found);
    if (insert) {
      const r = await env.DB.prepare('INSERT INTO sale_events (name, origin, start_at, end_at, source, confidence, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
        .bind(insert.name, insert.origin ?? null, insert.start, insert.end, insert.source, insert.confidence, now).first<{ id: number }>();
      events.push({ ...insert, id: r?.id });
    } else if (update) {
      await env.DB.prepare('UPDATE sale_events SET name = ?, start_at = ?, end_at = ?, source = ?, confidence = ?, updated_at = ? WHERE id = ?')
        .bind(update.name, update.start, update.end, update.source, update.confidence, now, update.id).run();
      events[events.findIndex((e) => e.id === update.id)] = update;
    }
  }
  const sale = currentSale(events, now);
  await env.KV.put('sale', JSON.stringify(sale));
  // サイトのモード（待機・アクティブ・アーカイブ）。手動登録のセールだけで決める。中身が変わったときだけ書く
  const over = (await env.KV.get(MODE_OVERRIDE_KEY)) as SiteMode | null;
  const state = siteState(events, now, num(env.ARCHIVE_DAYS, 14), over === 'active' || over === 'waiting' || over === 'archive' ? over : null);
  const v = JSON.stringify(state);
  if ((await env.KV.get(MODE_KEY)) !== v) await env.KV.put(MODE_KEY, v);
  return { sale, state };
}

export async function detectSale(env: Env): Promise<SaleState | null> {
  return (await detect(env)).sale;
}

/**
 * AI 補足を作る・作り直す品（id、先頭から）。まだ無い物、30 日より古い物、種類（kind）を持たない古い形式の物、
 * 別のモデルで作った物、作り直す版（PROMPT_VERSION・PV_KEEP 以外）で作った物、種類が一覧に無い物。TRAP と上位から。
 * REENRICH_IDS の品は、ほかの条件にかかわらず先頭に（件数の上限を超えても全部）
 */
export async function enrichNeed(env: Env, now: number): Promise<{ id: number }[]> {
  // 版：PV_KEEP の版（v2.4）は作り直さない。種類が一覧に無い物（v2.4 までの enum の押し込み・古い語）は作り直す。
  // REENRICH_IDS（crawl.yml の入力 reenrich_ids）の品は、ほかの条件にかかわらず先頭で作り直す
  const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const pvs = [PROMPT_VERSION, ...PV_KEEP].map(lit).join(',');
  const kinds = KINDS.map(lit).join(',');
  const re = reenrichIds(env.REENRICH_IDS);
  const reSql = re.length ? `id IN (${re.join(',')})` : 'id < 0';
  const { results } = await env.DB.prepare(
    `SELECT id FROM products WHERE (${reSql}) OR (last_refresh > ? AND metrics IS NOT NULL AND card IS NOT NULL
       AND (ai_at IS NULL OR ai_at < ? OR json_extract(ai, '$.kind') IS NULL OR COALESCE(json_extract(ai, '$.model'), '') NOT IN (?, ?)
            OR COALESCE(json_extract(ai, '$.pv'), '') NOT IN (${pvs}) OR json_extract(ai, '$.kind') NOT IN (${kinds}))
       AND (detail IS NOT NULL OR ai_at IS NULL))
     ORDER BY (${reSql}) DESC, (json_extract(metrics, '$.trap') IS NOT NULL) DESC, json_extract(metrics, '$.D') DESC LIMIT ?`
  ).bind(now - 86400, now - 30 * 86400, env.OPENAI_MODEL, env.OPENAI_MODEL_HARD || env.OPENAI_MODEL, Math.max(num(env.ENRICH_PER_RUN, 20), re.length)).all<{ id: number }>();
  return results;
}

/** 作り直す品の id（「1,2,3」。数でない物は捨てる。多くても 200 件） */
export function reenrichIds(v: string | undefined): number[] {
  return [...new Set((v ?? '').split(',').map((x) => Number(x.trim())).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 200);
}

/** Tier の組み立てに使う行（お得度の高い順・TRAP 優先で BUILD_LIMIT 件）。実体のない物・付属品の見当つき */
export async function buildRows(env: Env, now: number, opts: { size?: boolean } = {}) {
  const d = domainFrom(env);
  const { results } = await env.DB.prepare(
    `SELECT p.id, COALESCE(p.root_genre, 'その他') AS genre, p.metrics, p.card, p.ai, p.ser, p.title, p.leaf_genre AS leaf,
            COALESCE(json_extract(p.card, '$.rc'), 0) AS reviews, COALESCE(v.n, 0) AS votes, COALESCE(json_array_length(p.card, '$.sh'), 1) AS shops, json_extract(p.card, '$.sh[0].k') AS sh0, json_extract(p.card, '$.sh[0].at') AS sh0at,
            z.priced AS zpriced, z.ok AS zok, z.checked_at AS zat, z.price AS zprice, z.sample AS zsample, json_array_length(z.kids) AS zkn, p.long AS long, p.parent_asin AS parent, p.last_refresh AS lr, json_extract(p.detail, '$.brand.v') AS brand
       FROM products p LEFT JOIN (SELECT product_id, COUNT(*) AS n FROM votes GROUP BY product_id) v ON v.product_id = p.id
       LEFT JOIN size_check z ON z.product_id = p.id
      WHERE p.last_refresh > ? AND p.card IS NOT NULL AND p.metrics IS NOT NULL AND json_extract(p.card, '$.oos') IS NULL
      ORDER BY (json_extract(p.metrics, '$.trap') IS NOT NULL) DESC, json_extract(p.metrics, '$.D') DESC
      LIMIT ?`
  ).bind(now - 3 * 86400, num(env.BUILD_LIMIT, 1500)).all<BuildRow & { title: string; leaf: string | null; sh0: string | null; sh0at: number | null; zpriced: number | null; zok: number | null; zat: number | null; zprice: number | null; zsample: string | null; zkn: number | null }>();
  const cfg = scoringOf(d);
  // 実体のない物・付属品の見当（AI の判定があれば優先）
  for (const r of results) {
    const k = d.classify?.({ title: r.title, leaf: r.leaf, ai: r.ai ? JSON.parse(r.ai) : null });
    if (k) { r.virtual = k.virtual; r.accessory = k.accessory; }
    if (isBookGenre(r.genre, r.leaf, r.title)) r.resale = true;
    if (isFashion(r.genre, r.leaf, r.title, r.ai ? (JSON.parse(r.ai) as { kind?: string }).kind : null)) r.fashion = true;
    if ((r.shops ?? 1) <= 1 && r.sh0 === 'a') r.amzOnly = true;
    if (r.sh0 === 'a' && r.sh0at && now - r.sh0at >= AMZ_STALE_SEC) r.amzStale = true;
    if (!r.fashion || opts.size === false) continue;
    // 服・バッグ・靴（普段が Amazon などの履歴のとき）：今の値段はサイズの中央（1 日 1 回の確かめ。48 時間より古い結果は使わない）。
    // 確かめていなければ S に置かない。中央の値段が表示より高ければ、その値段で割引とお得を測り直す
    let m = JSON.parse(r.metrics) as Metrics;
    // 売れたと見られる日の値段の中央値の方が普段より安ければ、それを普段にする（サイズの中央で測り直す前に）
    const ms = soldUsual(m, cfg);
    if (ms !== m) { m = ms; r.metrics = JSON.stringify(m); r.su = true; }
    if (m.usualSrc === 'history' && !m.trap) {
      const core = sizeCoreOf({ price: r.zprice, sample: r.zsample, kids: r.zkn, at: r.zat }, now);
      if (!core) r.sizeUnseen = true;
      else if (core.ratio > 1) { r.metrics = JSON.stringify(scaleNow(m, core.ratio, cfg)); r.cs = core.core; }
    } else if (sizeOddOf({ priced: r.zpriced, ok: r.zok, at: r.zat }, now)) r.sizeOdd = true;   // 普段が相場の品は今までどおり（一部サイズのみは B まで）
  }
  return results;
}

/** 終了時点の順位を置く KV のキー（FINAL_AT で動かしていたときのもの。いまはセールごとの final:<セールID>） */
export const FINAL_KEY = 'tiers_final';

/** KV に置いた一覧の頭から "final":<UNIX 秒> を読む（大きな JSON を全部読まない） */
const finalAtOf = (body: string | null) => Number(/^\{"final":(\d+)/.exec(body ?? '')?.[1] ?? 0);

/**
 * セール終了時点の順位（S/A/B/C/TRAP）を残す。
 * ふだんは、登録したセールが終わってアーカイブに入った最初の組み立てで、それまで出していた一覧
 * （組み立てた時刻がセールの終わりより前の物）を final:<セールID> に写す。すでにあれば何もしない。
 * FINAL_AT で写した tiers_final が同じセールの物なら、それを写す（12/7 のブラックフライデー分の引き継ぎ）。
 * FINAL_AT（UNIX 秒）が入っていれば、前のやり方（tiers_final に写す）で動く。写した一覧には "final":終了時刻 を付ける
 */
export async function keepFinal(env: Env, now: number, state?: SiteState | null): Promise<'kept' | 'migrated' | 'exists' | 'none' | 'off'> {
  const legacy = num(env.FINAL_AT, 0);
  const at = legacy || (state?.mode === 'archive' && state.finalKey ? state.sale?.end ?? 0 : 0);
  const key = legacy ? FINAL_KEY : state?.finalKey;
  if (!at || !key || now < at) return 'off';
  if (await env.KV.get(key)) return 'exists';
  if (!legacy) {
    const old = await env.KV.get(FINAL_KEY);
    if (old && finalAtOf(old) === at) { await env.KV.put(key, old); return 'migrated'; }
  }
  const cur = await env.KV.get('tiers');
  if (!cur) return 'none';
  const t = (JSON.parse(cur) as { updatedAt?: number }).updatedAt ?? 0;
  if (!t || t >= at) return 'none';
  await env.KV.put(key, `{"final":${at},${cur.slice(1)}`);
  return 'kept';
}

/**
 * /api/tiers が返す「終了時点の順位」の KV のキー（無ければ null = いまの一覧）。
 *  - FINAL_AT が入っていれば、前のやり方（過ぎたら tiers_final）
 *  - アーカイブ中は final:<セールID>。まだ写していなければ、同じセールの tiers_final
 *  - モードがまだ無い（入れた直後の最初の組み立ての前）ときは、終わって ARCHIVE_DAYS 日以内の tiers_final
 */
export async function servedFinal(env: Env, now: number): Promise<string | null> {
  const legacy = num(env.FINAL_AT, 0);
  if (legacy) return now >= legacy ? FINAL_KEY : null;
  const days = num(env.ARCHIVE_DAYS, 14);
  const state = (await env.KV.get(MODE_KEY, 'json')) as SiteState | null;
  if (state && state.mode !== 'archive') return null;
  if (state?.finalKey && (await env.KV.get(state.finalKey))) return state.finalKey;
  const old = finalAtOf(await env.KV.get(FINAL_KEY));
  if (!old) return null;
  if (state) return state.sale?.end === old ? FINAL_KEY : null;
  return now >= old && now < old + days * 86400 ? FINAL_KEY : null;
}

/** 画面に渡すサイトのモード（/api/tiers の先頭に site として足す）。sale はモードを決めたセール（待機中は 7 日以内に始まるセール） */
export interface SiteInfo {
  mode: SiteMode;
  sale: { id: number | null; name: string; start: number; end: number | null } | null;
  until: number | null;
  /** 過去のセール（?sale=）を出しているとき true */
  past?: boolean;
}
export function siteInfoOf(raw: string | null): SiteInfo | null {
  if (!raw) return null;
  try {
    const st = JSON.parse(raw) as SiteState;
    if (st.mode !== 'active' && st.mode !== 'waiting' && st.mode !== 'archive') return null;
    const s = st.sale;
    return { mode: st.mode, sale: s ? { id: s.id ?? null, name: s.name, start: s.start, end: s.end ?? null } : null, until: st.until ?? null };
  } catch {
    return null;
  }
}
/** 一覧の JSON（オブジェクト）の先頭に "site" を足す。オブジェクトでなければそのまま */
export function withSite(body: string, site: SiteInfo | null): string {
  const b = body.trimStart();
  if (!site || !b.startsWith('{')) return body;
  const rest = b.slice(1).trimStart();
  return `{"site":${JSON.stringify(site)}${rest.startsWith('}') ? '' : ','}${rest}`;
}

/** 答え合わせを置く KV のキー */
export const recapKeyOf = (saleId: number) => `recap:${saleId}`;

/**
 * AI が付けた種類（ai.kind）の誤りを手で直す表（商品 ID → 種類）。順位・値段・割引・件数は変えず、種類と種類のコードだけ直す。
 * 2026-12-24 ブラックフライデーの終了時点の順位で見つけた物（Hitsuki さんの OK）。今の一覧に同じ品が出たときも同じに直る
 */
export const KIND_FIX: Readonly<Record<number, Kind>> = { 4600: '靴', 4620: '靴', 4693: '靴', 3208: '靴', 1105: '靴' };
/** 表を当てたしるし（表を変えたら、保存した終了時点の順位にもう一度当てる） */
export const KIND_FIX_KEY = 'kind_fix';
const kindFixSig = () => JSON.stringify(KIND_FIX);

/** 一覧の JSON に表を当てる。直す所があれば新しい JSON、無ければ null（先頭の "final" などの並びは保つ） */
export function fixKindsIn(body: string | null): string | null {
  if (!body) return null;
  const d = JSON.parse(body) as { items?: { c?: { id?: number; kc?: string }; ai?: { kind?: string } }[] };
  let n = 0;
  for (const it of d.items ?? []) {
    const k = it.c?.id != null ? KIND_FIX[it.c.id] : undefined;
    if (!k || !it.ai || (it.ai.kind === k && it.c!.kc === kindCode(k))) continue;
    it.ai.kind = k;
    const kc = kindCode(k);
    if (kc) it.c!.kc = kc;
    n++;
  }
  return n ? JSON.stringify(d) : null;
}

/** 保存した終了時点の順位（過去のセールとアーカイブ中のセール）に表を当てる。表が変わったときだけ読み書きする */
export async function fixFinalKinds(env: Env, past: PastSale[], state: SiteState): Promise<number> {
  const sig = kindFixSig();
  if ((await env.KV.get(KIND_FIX_KEY)) === sig) return 0;
  const keys = new Set(past.map((x) => `final:${x.id}`));
  if (state.finalKey) keys.add(state.finalKey);
  let n = 0;
  for (const k of keys) {
    const fixed = fixKindsIn(await env.KV.get(k));
    if (fixed) { await env.KV.put(k, fixed); n++; }
  }
  await env.KV.put(KIND_FIX_KEY, sig);
  return n;
}

/** 過去のセール（終わっていて、終了時点の順位 final:<セールID> が残っている物）の一覧を置く KV のキー */
export const PAST_KEY = 'sales_past';
export interface PastSale { id: number; name: string; start: number; end: number }
/** 過去のセールの一覧を読む（新しい順）。無い・壊れていれば空 */
export function pastOf(raw: string | null): PastSale[] {
  try {
    const v = raw ? (JSON.parse(raw) as { items?: PastSale[] }).items : null;
    return Array.isArray(v) ? v.filter((x) => Number.isInteger(x?.id) && typeof x.name === 'string' && x.end > 0) : [];
  } catch {
    return [];
  }
}

/**
 * 過去のセールの一覧（KV sales_past）を保つ。待機中に前のセールの答え合わせへ入れるように、画面が /api/sales で読む。
 *  - まだ一覧が無ければ一度だけ、終わったセール（sale_events）のうち final:<セールID> が残っている物で作る
 *  - アーカイブ中で、終了時点の順位を写し終えたセールが一覧に無ければ足す
 * 中身が変わったときだけ書く（ふだんの回は KV を 1 回読むだけ）
 */
export async function keepPast(env: Env, state: SiteState, now: number): Promise<'seeded' | 'added' | 'same'> {
  const raw = await env.KV.get(PAST_KEY);
  let list = pastOf(raw);
  let how: 'seeded' | 'added' | 'same' = 'same';
  if (raw === null) {
    const { results } = await env.DB.prepare(
      'SELECT id, name, start_at AS start, end_at AS end FROM sale_events WHERE end_at IS NOT NULL AND end_at <= ? ORDER BY end_at DESC LIMIT 20'
    ).bind(now).all<PastSale>();
    for (const r of results ?? []) if (await env.KV.get(`final:${r.id}`)) list.push({ id: r.id, name: r.name, start: r.start, end: r.end });
    how = 'seeded';
  }
  const s = state.sale;
  if (state.mode === 'archive' && state.finalKey && s?.id != null && s.end && s.end <= now && !list.some((x) => x.id === s.id) && (await env.KV.get(state.finalKey))) {
    list.push({ id: s.id, name: s.name, start: s.start, end: s.end });
    if (how === 'same') how = 'added';
  }
  if (how === 'same') return how;
  list = list.sort((a, b) => b.end - a.end).slice(0, 20);
  await env.KV.put(PAST_KEY, JSON.stringify({ v: 1, items: list }));
  return how;
}

/**
 * 答え合わせを集計して KV に置く（中身が変わったときだけ。組み立てた時刻だけの違いでは書かない）。
 * 終了時点の一覧（final:<セールID>）の S・A・TRAP について、D1 の日ごとの実質最安を読む（書き込みはしない）
 */
export async function storeRecap(env: Env, state: SiteState, now: number): Promise<string | null> {
  const id = state.sale?.id;
  const end = state.sale?.end;
  if (!state.finalKey || id == null || !end) return null;
  const body = (await env.KV.get(state.finalKey)) ?? (await env.KV.get(FINAL_KEY));
  if (!body || finalAtOf(body) !== end) return 'no-final';
  const picks = ((JSON.parse(body) as { items?: { t: string; c: { id: number } }[] }).items ?? [])
    .filter((x) => x.t === 'S' || x.t === 'A' || x.t === 'T')
    .map((x) => ({ id: x.c.id, t: x.t as RecapTier }));
  const hists = new Map<number, [number, number][]>();
  for (const c of chunk(picks.map((x) => x.id), 90)) {
    const { results } = await env.DB.prepare(`SELECT id, hist FROM products WHERE id IN (${c.map(() => '?').join(',')})`).bind(...c).all<{ id: number; hist: string }>();
    for (const r of results) hists.set(r.id, JSON.parse(r.hist) as [number, number][]);
  }
  const r = buildRecap({ id, end }, picks, hists, now);
  const key = recapKeyOf(id);
  const prev = await env.KV.get(key);
  const same = prev && JSON.stringify({ ...(JSON.parse(prev) as Recap), at: r.at }) === JSON.stringify(r);
  if (!same) await env.KV.put(key, JSON.stringify(r));
  const s = r.now.S, a = r.now.A;
  return `${r.day} 日後 S ${s.up}↑${s.same}=${s.down}↓/${s.n}・A ${a.up}↑${a.same}=${a.down}↓/${a.n}${same ? '（変わらず）' : ''}`;
}

export async function buildAndStore(env: Env) {
  const d = domainFrom(env);
  const now = nowSec();
  const { sale, state } = await detect(env);
  const results = await buildRows(env, now);
  // 追跡が増えても Worker の CPU（無料プランは 10ms）に収まるよう、お得度の高い順・TRAP を優先して BUILD_LIMIT 件だけ読む。
  // 画面に出すのは各 Tier の上限（S120・A200・B200・C150・TRAP40）までなので足りる。

  // 値下がり指数（セール開始の推定用）は、読み込んだ分ではなく追跡中の全件で数える（集計は D1 側で）
  const mk = await env.DB.prepare(
    `SELECT COUNT(*) AS tracked, COALESCE(SUM(json_extract(metrics, '$.real') >= 0.1), 0) AS discounted
       FROM products WHERE last_refresh > ? AND metrics IS NOT NULL`
  ).bind(now - 3 * 86400).first<{ tracked: number; discounted: number }>();
  await env.DB.prepare('INSERT OR REPLACE INTO market_daily (day, tracked, discounted) VALUES (?, ?, ?)')
    .bind(jstDay(now), mk?.tracked ?? 0, mk?.discounted ?? 0).run();

  // まだ 1 件も無いうち（最初の取得前）は書き込まず、デモデータを出したままにする
  let prio: PriorityLists | null = null;
  // 一覧に載せるセール：開催中・まもなくのもの。アーカイブ中は終わったセール（画面が「終了」と出す）
  const shown = sale ?? (state.mode === 'archive' ? state.sale : null);
  const tiersJson = results.length ? buildTiers(results, shown, now, { scoring: scoringOf(d), codes: addCodes, refreshTime: env.DOMAIN === 'steam', tidyNames: env.DOMAIN !== 'steam', onPriority: (p) => { prio = p; } }) : null;
  // 登録したセールが終わって初めて組み立てるときは、その前に出していた一覧を終了時点の順位として残す
  if (tiersJson) await keepFinal(env, now, state);
  // アーカイブ中は答え合わせ（終了時点の S・A・TRAP がその後いくらか）を集計して KV recap:<セールID> に置く
  const recap = state.mode === 'archive' ? await storeRecap(env, state, now) : null;
  // 過去のセールの一覧（待機中に前の答え合わせへ入れるように）
  if (tiersJson) {
    await keepPast(env, state, now);
    await fixFinalKinds(env, pastOf(await env.KV.get(PAST_KEY)), state);
  }
  if (tiersJson) await env.KV.put('tiers', fixKindsIn(tiersJson) ?? tiersJson);
  // 次の巡回で優先して取り直す品（S・A・A のすぐ下の B）。値段が同じなら書き込みは増えないよう、中身が変わったときだけ書く。
  // 画面の Tier と食い違わないよう、取り直しのやり方（REFRESH_MODE）や組み立ての出どころ（巡回・管理用の組み立て）にかかわらず毎回そろえる
  if (prio) {
    const p = prio as PriorityLists;
    const v = JSON.stringify({ S: p.S, A: p.A, border: p.border });
    if ((await getState(env, PRIORITY_KEY)) !== v) await setState(env, PRIORITY_KEY, v);
  }

  // 画面に出る品目に、短い名前・種類・性質（AI）を補う。まだ無い物、古い物、種類（kind）を持たない古い形式の物、
  // 別のモデル（OPENAI_MODEL・OPENAI_MODEL_HARD 以外）や前の版のプロンプト（PROMPT_VERSION）で作った物。TRAP と上位から。
  // 作り直しは事実（detail）を取り直した後にする（v2 にする前の商品は、次の取り直しで detail が入る）
  if (env.OPENAI_API_KEY) {
    const need = await enrichNeed(env, now);
    // 今日の上限を超えていれば、00:00 UTC まで AI 補足を積まない
    const { bulk, budget } = aiRoutes(env);
    if (await budget.open(bulk.model)) await sendAll(env, need.map((r): Job => ({ type: 'enrich', productId: r.id })));
  }
  return { items: results.length, sale: sale?.name ?? null, mode: state.mode, ...(recap ? { recap } : {}) };
}
