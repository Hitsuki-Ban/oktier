// 確かめる用（書かない）：時間限定セール（タイムセール・数量限定）をどこまで見分けられるか。
// 1. Keepa の商品の csv[8]（LIGHTNING_DEAL）が今の取得に入っているか、S/A のうち Amazon が最安の品で「今まさにタイムセール中」が何件か（見本）
// 2. Keepa の Lightning Deals（ASIN 指定）が日本で取れるか・何が分かるか
// 3. Keepa Deals を priceTypes=[8] で引けるか
// 4. Yahoo! の priceLabel.periodEnd が S/A の Yahoo! 出品で何% 埋まるか・is_discounted=true の効き方
// Keepa は合わせて SALE_TOKENS（既定 50）トークンまで。キーは出さない（URL を出さない・エラーは redact）
import type { Env } from '../env';
import { redact } from '../lib/http';
import { finalize } from '../engine/scoring';
import { buildRows } from '../pipeline';
import { buildTiers, dedupeRows, packOddOf } from '../engine/tiers';
import { addCodes } from '../i18n/tiers';
import { contentOf } from '../domains/shopping/unit';
import { scoringOf, domainFrom } from '../domain';
import type { LocalD1 } from './localD1';

const KEEPA = 'https://api.keepa.com';
const kmToSec = (m: number) => (m + 21564000) * 60;
const iso = (s: number) => new Date(s * 1000).toISOString().slice(0, 16) + 'Z';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const P = (s: string) => console.log(`SALE|${redact(s)}`);

export async function saleProbe(env: Env, db: LocalD1, e: Record<string, string | undefined>, now: number) {
  if ((e.SALE_PART ?? 'diff') === 'diff') { await dealsProbe2(env, db, { ...e, SALE_TOKENS: '0' }, now); return; }
  if (e.SALE_PART === 'deals2') { await dealsProbe2(env, db, e, now); await varProbe(env, db, e, now); return; }
  return saleProbe1(env, db, e, now);
}

/** 2 回目：product.deals の内訳（30 件・約 35 トークン）と、#1831 などの本番の行の中身（読むだけ） */
async function dealsProbe2(env: Env, db: LocalD1, e: Record<string, string | undefined>, now: number) {
  const rows = await buildRows(env, now);
  const fin = finalize(rows.map((r) => ({ id: r.id, genre: r.genre, m: JSON.parse(r.metrics), ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, resale: r.resale, fashion: r.fashion, amzOnly: r.amzOnly })), scoringOf(domainFrom(env)));
  // 直す前（本番の tiers.json）と直した後（このブランチで同じ行から組み立て）の比べ
  try {
    const old = (await (await fetch('https://oktier.hitsuki.space/api/tiers')).json()) as { updatedAt: number; items: { t: string; c: Record<string, any> }[] };
    const neu = JSON.parse(buildTiers(rows, null, now, { scoring: scoringOf(domainFrom(env)), codes: addCodes })) as typeof old;
    const cnt = (x: typeof old) => { const c: Record<string, number> = {}; for (const i of x.items) c[i.t] = (c[i.t] ?? 0) + 1; return c; };
    const sa = (x: typeof old) => new Map(x.items.filter((i) => 'SA'.includes(i.t)).map((i) => [i.c.id as number, i]));
    const o = sa(old), nn = sa(neu);
    const allOld = new Map(old.items.map((i) => [i.c.id as number, i])), allNew = new Map(neu.items.map((i) => [i.c.id as number, i]));
    P(`前後：本番 ${new Date(old.updatedAt * 1000).toISOString().slice(11, 16)}Z ${JSON.stringify(cnt(old))}（S/A ${o.size}）→ 直した後 ${JSON.stringify(cnt(neu))}（S/A ${nn.size}）`);
    const sNew = neu.items.filter((i) => i.t === 'S').length;
    const ex = (ids: number[]) => ids.slice(0, 6).map((id) => `#${id} ${String((allNew.get(id) ?? allOld.get(id))?.c.n ?? '').slice(0, 24)}`).join(' / ');
    // 型ごと
    const stale = neu.items.filter((i) => i.c.stl);
    P(`  古い Amazon（3 時間以上・確認中）：一覧に ${stale.length} 件、うち A ${stale.filter((i) => i.t === 'A').length}（本番で S だった ${stale.filter((i) => o.get(i.c.id)?.t === 'S').length}）。例 ${ex(stale.map((i) => i.c.id))}`);
    const dd = dedupeRows(rows).dropped;
    P(`  二重（同じ ASIN・ショップのページ）：${dd.length} 組、外した品のうち本番で S/A ${dd.filter(([a]) => o.has(a.id)).length} 件。例 ${dd.slice(0, 6).map(([a, b]) => `#${a.id}→#${b.id}`).join(' ')}`);
    const unit = [...allOld.values()].filter((i) => i.c.ct && allNew.get(i.c.id) && !allNew.get(i.c.id)!.c.ct);
    P(`  単価を出さなくなった：${unit.length} 件、うち S/A ${unit.filter((i) => o.has(i.c.id)).length}。例 ${ex(unit.filter((i) => o.has(i.c.id)).map((i) => i.c.id))}`);
    const names = [...allOld.values()].filter((i) => allNew.get(i.c.id) && allNew.get(i.c.id)!.c.n !== i.c.n);
    P(`  名前の個数を外した：${names.length} 件、うち S/A ${names.filter((i) => o.has(i.c.id)).length}。例 ${names.slice(0, 6).map((i) => `#${i.c.id} ${i.c.n.slice(0, 22)}→${allNew.get(i.c.id)!.c.n.slice(0, 22)}`).join(' / ')}`);
    const rc = [...allOld.values()].filter((i) => allNew.get(i.c.id) && (allNew.get(i.c.id)!.c.rc ?? 0) > (i.c.rc ?? 0));
    P(`  レビュー数を Keepa の多い方に：${rc.length} 件、うち S/A ${rc.filter((i) => o.has(i.c.id)).length}（カードで 0 件だった S/A ${rc.filter((i) => o.has(i.c.id) && !i.c.rc).length}）。例 ${rc.filter((i) => o.has(i.c.id)).slice(0, 5).map((i) => `#${i.c.id} ${i.c.rc}→${allNew.get(i.c.id)!.c.rc}`).join(' ')}`);
    const vol = [...allOld.values()].filter((i) => i.c.ct && ['ml', 'g'].includes(i.c.ct.u) && !i.c.q).map((i) => ({ i, c: contentOf(String(i.c.on ?? i.c.n)) })).filter((x) => x.c && x.c.u === x.i.c.ct.u && x.c.n >= x.i.c.ct.n * 1.9);
    P(`  量が 1 本分（次に取り直したとき 本数×量 に直る見込み）：${vol.length} 件、うち S/A ${vol.filter((x) => o.has(x.i.c.id)).length}。例 ${vol.slice(0, 5).map((x) => `#${x.i.c.id} ${x.i.c.ct.n}→${x.c!.n}`).join(' ')}`);
    const cases = [...allOld.values()].filter((i) => i.c.q > 1 && /\(\s*\d+\s*本\s*\)|\d+\s*本/.test(String(i.c.on ?? '')));
    P(`  まとめ売り（q 個の値段で比べている）で、元の商品名に別の本数：${cases.length} 件（単価に「q個・」を添える）`);
    const odd = neu.items.filter((i) => { const r = rows.find((x) => x.id === i.c.id); return r && packOddOf(r.card, r.ai); });
    const oddAll = rows.filter((r) => packOddOf(r.card, r.ai));
    P(`  まとめ売り飲料で 1 本あたりが下限より安い（B まで・単価なし）：組み立ての対象 ${oddAll.length} 件、本番で S/A だった ${oddAll.filter((r) => o.has(r.id)).length} 件。例 ${oddAll.slice(0, 5).map((r) => `#${r.id}`).join(' ')}`);
    P(`  S の数 ${sNew}`);
  } catch (err) { P(`前後の比べ：失敗 ${String(err).slice(0, 200)}`); }

  const prod = new Map((db.db.prepare('SELECT id, item_key, title, last_refresh, metrics, card FROM products').all() as { id: number; item_key: string; title: string; last_refresh: number; metrics: string; card: string }[]).map((r) => [r.id, r]));
  // 名指しの品の中身
  for (const id of (e.SALE_SHOW ?? '1831,637,1545,873,2810').split(',').map(Number)) {
    const r = rows.find((x) => x.id === id), pr = prod.get(id);
    if (!pr) { P(`#${id} 行が無い`); continue; }
    const f = fin.get(id);
    const m = JSON.parse(pr.metrics ?? '{}');
    const c = JSON.parse(pr.card ?? '{}');
    P(`#${id} ${pr.item_key} 取り直し ${Math.round((now - pr.last_refresh) / 60)} 分前 | ${pr.title.slice(0, 70)}`);
    P(`  組み立ての対象 ${r ? 'はい' : 'いいえ'}・判定 ${f ? `${f.tier}（S ${Math.round(f.S)}、${f.reason}${f.weak ? `、weak ${f.weak}` : ''}${f.strong ? '、十分な履歴' : ''}）` : '-'}・行 ${r ? JSON.stringify({ reviews: r.reviews, shops: r.shops, fashion: r.fashion, amzOnly: r.amzOnly, resale: r.resale, virtual: r.virtual, accessory: r.accessory }) : '-'}`);
    P(`  metrics ${JSON.stringify({ real: m.real, shown: m.shown, usual: m.usual, usualSrc: m.usualSrc, ub: m.ub, histDays: m.histDays, trap: m.trap, ev: m.ev, Q: m.Q, D: m.D })}`.slice(0, 900));
    P(`  card ${JSON.stringify({ n: c.n, q: c.q, ct: c.ct, rc: c.rc, r: c.r, sh: (c.sh ?? []).map((s: { k: string; p: number; u: string; at?: number }) => ({ k: s.k, p: s.p, u: s.u.replace(/\?.*$/, '').slice(-60), at: s.at ? Math.round((now - s.at) / 60) : undefined })) })}`.slice(0, 900));
  }
  const key = env.KEEPA_API_KEY;
  if (!key) { P('Keepa のキーがありません'); return; }
  const budget = Number(e.SALE_TOKENS ?? 40);
  if (!budget) return;
  let used = 0, left: number | undefined;
  type Sh = { k: string };
  const amz = rows.filter((r) => 'SA'.includes(fin.get(r.id)!.tier) && (JSON.parse(r.card) as { sh: Sh[] }).sh[0]?.k === 'a').sort((a, b) => fin.get(b.id)!.S - fin.get(a.id)!.S);
  const n = Number(e.SALE_PRODUCTS ?? 30);
  const types: Record<string, number> = {};
  const keys = new Set<string>();
  const shown = new Set<string>();
  let got = 0, withDeals = 0, ltd = 0;
  for (const r of amz.slice(0, n)) {
    if (used + 2 > budget) { P(`トークンの上限で ${got} 件で止めた`); break; }
    const q = new URLSearchParams({ key, domain: '5', code: prod.get(r.id)!.item_key, stats: '1' });
    const res = await fetch(`${KEEPA}/product?${q}`);
    const j = (await res.json().catch(() => ({}))) as { products?: { asin?: string; deals?: Record<string, unknown>[] }[]; tokensConsumed?: number; tokensLeft?: number };
    used += j.tokensConsumed ?? 0; left = j.tokensLeft ?? left;
    const p = j.products?.[0];
    if (!p?.asin) continue;
    got++;
    const ds = p.deals ?? [];
    if (ds.length) withDeals++;
    if (ds.some((d) => d.dealType === 'LIMITED_TIME_DEAL')) ltd++;
    for (const d of ds) {
      const t = String(d.dealType ?? '-');
      types[t] = (types[t] ?? 0) + 1;
      for (const k of Object.keys(d)) keys.add(k);
      if (!shown.has(t) || (t === 'LIMITED_TIME_DEAL' && ltd <= 3)) { shown.add(t); P(`  #${r.id} ${p.asin} ${JSON.stringify(d).slice(0, 600)}`); }
    }
  }
  P(`product.deals：${got} 件中 ${withDeals} 件にあり。dealType の内訳 ${JSON.stringify(types)}。LIMITED_TIME_DEAL のある品 ${ltd} 件`);
  P(`  deals の項目（全部の品で出たもの）：${[...keys].join(', ')}`);
  P(`Keepa ${used} トークン（上限 ${budget}）・残り ${left ?? '-'}`);
}

async function saleProbe1(env: Env, db: LocalD1, e: Record<string, string | undefined>, now: number) {
  const key = env.KEEPA_API_KEY;
  const budget = Number(e.SALE_TOKENS ?? 50);
  let used = 0, left: number | undefined;
  const keepa = async (path: string, params: Record<string, string>, init: RequestInit = {}) => {
    const q = new URLSearchParams({ key: key!, ...params });
    const r = await fetch(`${KEEPA}/${path}?${q}`, init);
    const text = await r.text();
    let j: Record<string, unknown> = {};
    try { j = JSON.parse(text); } catch { /* 下で出す */ }
    if (typeof j.tokensConsumed === 'number') used += j.tokensConsumed;
    if (typeof j.tokensLeft === 'number') left = j.tokensLeft;
    return { status: r.status, j, text: text.slice(0, 300) };
  };

  // S/A（今の採点）と、表示価格がいちばん安い店が Amazon の品
  const rows = await buildRows(env, now);
  const fin = finalize(rows.map((r) => ({ id: r.id, genre: r.genre, m: JSON.parse(r.metrics), ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, resale: r.resale, fashion: r.fashion, amzOnly: r.amzOnly })), scoringOf(domainFrom(env)));
  type Sh = { k: string; p: number; u: string };
  const keyOf = new Map((db.db.prepare('SELECT id, item_key FROM products').all() as { id: number; item_key: string }[]).map((r) => [r.id, r.item_key]));
  const sa = rows.filter((r) => 'SA'.includes(fin.get(r.id)!.tier)).map((r) => ({ id: r.id, tier: fin.get(r.id)!.tier as string, S: fin.get(r.id)!.S, jan: keyOf.get(r.id)!, sh: (JSON.parse(r.card) as { sh: Sh[] }).sh }));
  const amz = sa.filter((x) => x.sh[0]?.k === 'a').sort((a, b) => b.S - a.S);
  const withY = sa.filter((x) => x.sh.some((s) => s.k === 'y'));
  P(`S/A ${sa.length} 件、うち Amazon が最安 ${amz.length} 件、Yahoo! の出品あり ${withY.length} 件`);

  if (key) {
    // 1. 商品（csv[8] = LIGHTNING_DEAL）。#612 を先頭に、残りは総合点の高い順
    const want = Number(e.SALE_PRODUCTS ?? 30);
    const pick = [...amz.filter((x) => x.id === 612), ...amz.filter((x) => x.id !== 612)].slice(0, want);
    if (!pick.some((x) => x.id === 612)) { const k612 = keyOf.get(612); if (k612) pick.unshift({ id: 612, tier: fin.get(612)?.tier ?? '?', S: 0, jan: k612, sh: [] }); }
    let has8 = 0, live = 0, recent = 0, got = 0, withDeals = 0;
    const ldAsins: string[] = [];
    let asin612 = '';
    for (const x of pick) {
      if (used + 2 > budget - 15) { P(`商品：トークンの残りを Lightning Deals と Deals に取っておくため、${got} 件で止めた`); break; }
      const r = await keepa('product', { domain: '5', code: x.jan, history: '1', days: '7', stats: '1' });
      const p = (r.j.products as Record<string, unknown>[] | undefined)?.[0] as { asin?: string; csv?: (number[] | null)[]; stats?: { current?: number[] }; lastUpdate?: number; deals?: Record<string, unknown>[] } | undefined;
      if (!p?.asin) { P(`  #${x.id} 商品が無い（${r.status}）`); continue; }
      got++;
      const c8 = p.csv?.[8];
      const cur8 = p.stats?.current?.[8];
      const pts: [number, number][] = [];
      for (let i = 0; c8 && i + 1 < c8.length; i += 2) pts.push([kmToSec(c8[i]), c8[i + 1]]);
      const last = pts[pts.length - 1];
      const on = (cur8 ?? -1) > 0;
      if (c8?.length) has8++;
      if (p.deals?.length) { withDeals++; if (withDeals <= 3) P(`  #${x.id} product.deals ${JSON.stringify(p.deals).slice(0, 500)}`); }
      if (on) { live++; ldAsins.push(p.asin); }
      if (pts.some(([t, v]) => v > 0 && t > now - 7 * 86400)) recent++;
      if (x.id === 612) {
        asin612 = p.asin;
        const c0 = p.csv?.[0] ?? [];
        const a0: string[] = [];
        for (let i = 0; i + 1 < c0.length; i += 2) if (kmToSec(c0[i]) > now - 2 * 86400) a0.push(`${iso(kmToSec(c0[i]))} ${c0[i + 1]}`);
        P(`  #612 ${p.asin} 本体の価格（48 時間）：${a0.join(' / ') || 'なし'}`);
        P(`  #612 タイムセール（csv[8]、7 日）：${pts.map(([t, v]) => `${iso(t)} ${v}`).join(' / ') || 'なし'}・今 ${cur8 ?? '-'}・最終更新 ${p.lastUpdate ? iso(kmToSec(p.lastUpdate)) : '-'}`);
      } else if (c8?.length) {
        P(`  #${x.id} ${x.tier} csv[8] ${pts.length} 点・最後 ${last ? `${iso(last[0])} ${last[1]}` : '-'}・今 ${cur8 ?? '-'}`);
      }
    }
    P(`商品 ${got} 件（トークン ${used}）：csv[8] の列あり ${has8} 件・7 日以内にタイムセールの値 ${recent} 件・今まさにタイムセール中（stats.current[8] > 0）${live} 件・product.deals あり ${withDeals} 件`);

    // 2. Lightning Deals（ASIN 指定。1 件ずつ）
    const ld = [...new Set([...(asin612 ? [asin612] : []), ...ldAsins])].slice(0, Number(e.SALE_LD ?? 8));
    if (!ld.length && amz.length) P('Lightning Deals：今まさにタイムセール中の品が見本に無いので、#612 だけで試す');
    for (const a of ld) {
      if (used + 1 > budget - 5) { P('Lightning Deals：トークンの上限で止めた'); break; }
      const t0 = used;
      const r = await keepa('lightningdeal', { domain: '5', asin: a });
      const d = (r.j.lightningDeals as Record<string, unknown>[] | undefined) ?? [];
      P(`  lightningdeal ${a}：HTTP ${r.status}・トークン ${used - t0}・${d.length} 件${d[0] ? `・項目 ${Object.keys(d[0]).join(',')}` : ''}${r.status >= 400 || !('lightningDeals' in r.j) ? `・応答 ${r.text}` : ''}`);
      if (d[0]) P(`    例 ${JSON.stringify(Object.fromEntries(Object.entries(d[0]).filter(([k]) => !/image|title/i.test(k)))).slice(0, 600)}`);
    }

    // 3. Keepa Deals を priceTypes=[8]（タイムセール）で
    if (used + 5 <= budget) {
      const t0 = used;
      const body = { page: 0, domainId: 5, priceTypes: [8], dateRange: 0, deltaPercentRange: [20, 90], currentRange: [1000, 200000], isRangeEnabled: true, isFilterEnabled: true, hasReviews: true, filterErotic: true, sortType: 4 };
      const r = await keepa('deal', {}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const dr = ((r.j.deals as { dr?: Record<string, unknown>[] } | undefined)?.dr) ?? [];
      P(`Deals priceTypes=[8]：HTTP ${r.status}・トークン ${used - t0}・${dr.length} 件${r.status >= 400 ? `・応答 ${r.text}` : ''}`);
      if (dr[0]) P(`  例 ${JSON.stringify(Object.fromEntries(Object.entries(dr[0]).filter(([k]) => !/image|title/i.test(k)).map(([k, v]) => [k, Array.isArray(v) ? JSON.stringify(v).slice(0, 80) : v]))).slice(0, 700)}`);
      const known = new Set(sa.map((x) => x.jan));
      P(`  うち今の S/A の品と ASIN で重なる数は、ASIN→JAN が要るので数えない（重なりの見込みは商品の見本で見る）。S/A ${known.size} 件`);
    }
    P(`Keepa 合計 ${used} トークン（上限 ${budget}）・残り ${left ?? '-'}`);
  } else P('Keepa のキーがありません');

  // 4. Yahoo!：periodEnd の埋まり方と is_discounted=true
  const yid = env.YAHOO_CLIENT_ID;
  if (!yid) { P('Yahoo! のキーがありません'); return; }
  const ycall = async (params: Record<string, string>) => {
    await sleep(1100);
    const q = new URLSearchParams({ condition: 'new', in_stock: 'true', results: '30', ...params });
    const r = await fetch(`${env.YAHOO_SEARCH_URL}?${q}`, { headers: { 'User-Agent': `Yahoo AppID: ${yid}` } });
    if (!r.ok) return { status: r.status, hits: [] as Record<string, unknown>[] };
    const j = (await r.json()) as { hits?: Record<string, unknown>[] };
    return { status: r.status, hits: j.hits ?? [] };
  };
  type PL = { discountedPrice?: number | null; periodStart?: unknown; periodEnd?: unknown; defaultPrice?: number };
  const yN = Number(e.SALE_YAHOO ?? 80), dN = Number(e.SALE_YAHOO_DISC ?? 20);
  let items = 0, shownEnd = 0, shownDisc = 0, anyEnd = 0, hitsN = 0, hitsEnd = 0, hitsDisc = 0, n429 = 0;
  const ends: number[] = [];
  const sample = withY.slice(0, yN);
  for (const x of sample) {
    const r = await ycall({ jan_code: x.jan });
    if (r.status === 429) { n429++; await sleep(5000); continue; }
    if (r.status !== 200) continue;
    items++;
    const yu = x.sh.find((s) => s.k === 'y')!.u;
    const pls = r.hits.map((h) => ({ url: String(h.url ?? ''), pl: (h.priceLabel ?? {}) as PL }));
    hitsN += pls.length;
    hitsEnd += pls.filter((h) => h.pl.periodEnd).length;
    hitsDisc += pls.filter((h) => h.pl.discountedPrice).length;
    if (pls.some((h) => h.pl.periodEnd)) anyEnd++;
    const shown = pls.find((h) => h.url === yu);
    if (shown?.pl.periodEnd) { shownEnd++; const t = Number(shown.pl.periodEnd); if (t > 0) ends.push(t > 1e12 ? t / 1000 : t); }
    if (shown?.pl.discountedPrice) shownDisc++;
  }
  const pc = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '-');
  ends.sort((a, b) => a - b);
  const h = (s: number) => Math.round((s - now) / 3600);
  P(`Yahoo! ${items} 品（429 ${n429} 回）：表示している出品に periodEnd ${shownEnd} 件（${pc(shownEnd, items)}）・discountedPrice ${shownDisc} 件（${pc(shownDisc, items)})・どれかの出品に periodEnd ${anyEnd} 件（${pc(anyEnd, items)}）`);
  P(`  出品 ${hitsN} 件：periodEnd ${hitsEnd}（${pc(hitsEnd, hitsN)}）・discountedPrice ${hitsDisc}（${pc(hitsDisc, hitsN)}）`);
  if (ends.length) P(`  表示している出品の終わりまで（時間）：最短 ${h(ends[0])}・中央 ${h(ends[Math.floor(ends.length / 2)])}・最長 ${h(ends[ends.length - 1])}、24 時間以内 ${ends.filter((t) => t - now <= 86400).length} 件、例 ${ends.slice(0, 5).map(iso).join(' ')}`);
  // is_discounted=true：同じ JAN で付けた・付けないの件数と、付けたときの出品が全部セール価格か
  let a0 = 0, a1 = 0, d1 = 0, e1 = 0;
  for (const x of sample.slice(0, dN)) {
    const r0 = await ycall({ jan_code: x.jan });
    const r1 = await ycall({ jan_code: x.jan, is_discounted: 'true' });
    a0 += r0.hits.length; a1 += r1.hits.length;
    d1 += r1.hits.filter((h) => ((h.priceLabel ?? {}) as PL).discountedPrice).length;
    e1 += r1.hits.filter((h) => ((h.priceLabel ?? {}) as PL).periodEnd).length;
  }
  P(`is_discounted=true（${Math.min(dN, sample.length)} 品）：出品 付けない ${a0} → 付ける ${a1}、付けたときの discountedPrice ${d1}（${pc(d1, a1)}）・periodEnd ${e1}（${pc(e1, a1)}）`);
}

/** 3 回目：服・靴など色やサイズ違いのある S/A で、表示価格が子 ASIN の 1 つの値段か、兄弟のサイズ・色の値段はどうか（読むだけ・VAR_TOKENS まで） */
async function varProbe(env: Env, db: LocalD1, e: Record<string, string | undefined>, now: number) {
  const V = (s: string) => console.log(`VAR|${redact(s)}`);
  const key = env.KEEPA_API_KEY;
  if (!key) { V('Keepa のキーがありません'); return; }
  const budget = Number(e.VAR_TOKENS ?? 48);
  let used = 0, left: number | undefined;
  type KP = { asin?: string; parentAsin?: string; variations?: { asin?: string; attributes?: { dimension?: string; value?: string }[] }[]; variationCSV?: string; stats?: { current?: number[] }; title?: string };
  const call = async (params: Record<string, string>) => {
    const q = new URLSearchParams({ key: key!, domain: '5', stats: '1', ...params });
    const r = await fetch(`${KEEPA}/product?${q}`);
    const j = (await r.json().catch(() => ({}))) as { products?: KP[]; tokensConsumed?: number; tokensLeft?: number };
    used += j.tokensConsumed ?? 0; left = j.tokensLeft ?? left;
    return j.products ?? [];
  };
  const rows = await buildRows(env, now);
  const fin = finalize(rows.map((r) => ({ id: r.id, genre: r.genre, m: JSON.parse(r.metrics), ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, resale: r.resale, fashion: r.fashion, amzOnly: r.amzOnly })), scoringOf(domainFrom(env)));
  const keyOf = new Map((db.db.prepare('SELECT id, item_key FROM products').all() as { id: number; item_key: string }[]).map((r) => [r.id, r.item_key]));
  const fash = rows.filter((r) => r.fashion && 'SA'.includes(fin.get(r.id)!.tier) && (JSON.parse(r.card) as { sh: { k: string }[] }).sh.some((x) => x.k === 'a'));
  V(`服・靴などで Amazon がある S/A：${fash.length} 件（S ${fash.filter((r) => fin.get(r.id)!.tier === 'S').length}）`);
  const named = (e.VAR_SHOW ?? '1831,1517').split(',').map(Number);
  const pick = [...rows.filter((r) => named.includes(r.id)), ...fash.filter((r) => !named.includes(r.id))].slice(0, Number(e.VAR_ITEMS ?? 8));
  const parents: { id: number; asin: string; price: number; kids: string[]; dims: string; attr: Map<string, string> }[] = [];
  let withParent = 0;
  for (const r of pick) {
    if (used + 1 > budget) break;
    const [p] = await call({ code: keyOf.get(r.id)! });
    if (!p?.asin) { V(`  #${r.id} 商品が無い`); continue; }
    const own = p.stats?.current?.[0] ?? -1, mp = p.stats?.current?.[1] ?? -1;
    const price = own > 0 ? own : mp;
    const kids = (p.variations ?? []).map((v) => v.asin!).filter(Boolean);
    const dims = [...new Set((p.variations ?? []).flatMap((v) => (v.attributes ?? []).map((a) => a.dimension)))].join('・');
    if (p.parentAsin) withParent++;
    const card = JSON.parse(r.card) as { sh: { k: string; p: number }[] };
    V(`  #${r.id} ${fin.get(r.id)!.tier} JAN→${p.asin} 親 ${p.parentAsin ?? '-'}・子 ${kids.length} 個（${dims || '-'}）・この子の今の価格 本体 ${own}・出品 ${mp}・カードの Amazon ${card.sh.find((x) => x.k === 'a')?.p ?? '-'} | ${(p.title ?? '').slice(0, 40)}`);
    const attr = new Map((p.variations ?? []).filter((v) => v.asin).map((v) => [v.asin!, (v.attributes ?? []).map((a) => a.value).join('/')]));
    if (kids.length > 1) parents.push({ id: r.id, asin: p.asin, price, kids, dims, attr });
    else V(`    variations の欄：${JSON.stringify((p as Record<string, unknown>).variations ?? null).slice(0, 200)}・variationCSV ${String(p.variationCSV ?? '-').slice(0, 80)}`);
  }
  V(`親 ASIN あり ${withParent} / ${pick.length} 件（トークン ${used}）`);
  // 兄弟の値段：子 ASIN を 1 回に 10 個まで（1 個 1 トークン）
  for (const pa of parents) {
    const room = budget - used;
    if (room < 3) break;
    const sib = pa.kids.filter((a) => a !== pa.asin).slice(0, Math.min(10, room));
    const ps = await call({ asin: sib.join(',') });
    const pr = ps.map((x) => { const o = x.stats?.current?.[0] ?? -1, m = x.stats?.current?.[1] ?? -1; return o > 0 ? o : m; });
    const live = pr.filter((x) => x > 0).sort((a, b) => a - b);
    const near = live.filter((x) => x <= pa.price * 1.1).length;
    const attr = (a: string) => ps.find((x) => x.asin === a);
    V(`  #${pa.id} 兄弟 ${sib.length} 個を見た：値段あり ${live.length}（在庫なし・値段なし ${pr.length - live.length}）・最安 ${live[0] ?? '-'}・中央 ${live[live.length >> 1] ?? '-'}・最高 ${live[live.length - 1] ?? '-'}・カードの子の値段 ${pa.price}・その 1.1 倍以内 ${near} 個`);
    V(`    例 ${ps.slice(0, 6).map((x, i) => `${x.asin}:${pr[i]}`).join(' ')}${attr(sib[0]) ? '' : ''}`);
  }
  V(`Keepa ${used} トークン（上限 ${budget}）・残り ${left ?? '-'}`);
}
