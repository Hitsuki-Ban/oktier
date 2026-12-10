// 一部サイズのみ：服・バッグ・靴の S/A 候補について、1 日 1 回、サイズ・色違いの今の値段を Keepa で最大 10 個見る。
// 結果は size_check に置き、組み立て（buildRows）が読んで、見た子の値段の中央値（サイズの中央）で割引を測り直す。確かめていない品は S にしない。
// 1 日のトークンは SIZE_TOKENS_PER_DAY（約 800）まで。Keepa の残りが SIZE_FLOOR（300）を割りそうなら、その回は調べない。
import type { Env } from '../env';
import { domainFrom, scoringOf } from '../domain';
import { buildRows } from '../pipeline';
import { finalize, type Metrics } from '../engine';
import { KeepaAdapter, type TokenStore, type VarKid } from '../domains/shopping/adapters/keepa';
import { judgeSizes, pickSiblings, SIZE_PICK } from '../domains/shopping/sizes';
import { redact } from '../lib/http';
import { usage } from '../domains/shopping/usage';

const DAY = 86400;
/** 同じ品は 22 時間あけて調べる（毎時の巡回で 1 日 1 回） */
const AGAIN = 22 * 3600;
/** 子の一覧は 7 日使い回す（その間は 1 品 10 トークン） */
const KIDS_DAYS = 7;
/** 服・バッグ・靴のうち、サイズ違いを見ない物 */
const NOT_SIZED = /時計|アクセサリー|ジュエリー|サングラス|メガネ|眼鏡|タイヤ/;
/** A のいちばん低い総合点からこの点数下までの B も調べる（次の取り直しで A に上がりうる品） */
const BORDER = 5;

export interface SizeRow {
  product_id: number; checked_at: number; price: number; asin: string | null; kids: string | null; kids_at: number | null;
  priced: number; ok: number; sample: string | null; tokens: number;
}
export interface SizeResult extends SizeRow { name: string; tier: string; S: number }

type Card = { n?: string; sh?: { k: string; p: number; u: string }[] };
const asinOf = (u: string) => u.match(/amazon\.co\.jp\/dp\/(\w{10})/)?.[1];

/** 調べる候補：服・バッグ・靴（PR1 の isFashion。時計・アクセサリーを除く）で、サイズの判定を入れない Tier が S/A か A 境界の B、Amazon の売り手がある物 */
export async function sizeCandidates(env: Env, now: number) {
  const rows = await buildRows(env, now, { size: false });
  const fin = finalize(rows.map((r) => ({ id: r.id, genre: r.genre, m: JSON.parse(r.metrics) as Metrics, ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, resale: r.resale, fashion: r.fashion, amzOnly: r.amzOnly, amzStale: r.amzStale, packOdd: r.packOdd })), scoringOf(domainFrom(env)));
  const aS = [...fin.values()].filter((f) => f.tier === 'A').map((f) => f.S);
  const floorS = aS.length ? Math.min(...aS) - BORDER : Infinity;
  const out: { id: number; tier: string; S: number; price: number; amz?: string; name: string; noAmz: boolean }[] = [];
  for (const r of rows) {
    const f = fin.get(r.id);
    if (!r.fashion || !f || !(f.tier === 'S' || f.tier === 'A' || (f.tier === 'B' && f.S >= floorS))) continue;
    const kind = r.ai ? (JSON.parse(r.ai) as { kind?: string }).kind ?? '' : '';
    if (NOT_SIZED.test(`${r.genre} ${(r as unknown as { leaf?: string }).leaf ?? ''} ${kind} ${(r as unknown as { title?: string }).title ?? ''}`)) continue;
    const c = JSON.parse(r.card) as Card;
    const sh = c.sh ?? [];
    const a = sh.find((x) => x.k === 'a');
    out.push({ id: r.id, tier: f.tier, S: f.S, price: sh[0]?.p ?? 0, amz: a ? asinOf(a.u) : undefined, name: c.n ?? (r as unknown as { title: string }).title, noAmz: !a });
  }
  return { cands: out.sort((x, y) => y.S - x.S), rows, fin };
}

export interface SizeOpts {
  now: number;
  /** false なら D1 に書かない（読み取り専用の確かめ） */
  write: boolean;
  perDay: number;
  /** この回のトークンの上限 */
  perRun: number;
  floor: number;
  log: (s: string) => void;
  /** 書かないときの確かめ：残りが floor を割りそうなら、補充を待って続ける（ミリ秒の締め切り） */
  waitUntil?: number;
  /** 候補を全部（22 時間の間隔を見ずに）調べる */
  all?: boolean;
}

export async function sizeCheck(env: Env, o: SizeOpts): Promise<{ results: SizeResult[]; used: number; skipped: string; cands: number; noAmz: number; left?: number }> {
  const key = env.KEEPA_API_KEY;
  if (!key) return { results: [], used: 0, skipped: 'Keepa のキーが無い', cands: 0, noAmz: 0 };
  const db = env.DB;
  const tokenStore: TokenStore = {
    get: async () => (await db.prepare("SELECT value FROM crawl_state WHERE key = 'keepa_tokens'").first<{ value: string }>())?.value ?? null,
    // 書かないときは手元だけで覚える（本番の残りの記録は巡回の Keepa が書く）
    set: async (v) => { mem = v; if (o.write) await db.prepare("INSERT INTO crawl_state (key, value) VALUES ('keepa_tokens', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(v).run(); }
  };
  let mem: string | null = null;
  const store: TokenStore = { get: async () => mem ?? (await tokenStore.get()), set: tokenStore.set };
  const ka = new KeepaAdapter(key, store);
  const { cands } = await sizeCandidates(env, o.now);
  const withAmz = cands.filter((c) => c.amz && c.price > 0);
  const prev = new Map(((await db.prepare('SELECT * FROM size_check').all<SizeRow>()).results ?? []).map((r) => [r.product_id, r]));
  const spent = o.write ? (await db.prepare('SELECT COALESCE(SUM(tokens), 0) AS n FROM size_check WHERE checked_at > ?').bind(o.now - DAY).first<{ n: number }>())?.n ?? 0 : 0;
  let room = Math.min(o.perRun, o.perDay - spent);
  const due = withAmz.filter((c) => {
    if (o.all) return true;
    const p = prev.get(c.id);
    return !p || o.now - p.checked_at >= AGAIN || Math.abs(c.price - p.price) > p.price * 0.1;
  }).sort((a, b) => (prev.get(a.id)?.checked_at ?? 0) - (prev.get(b.id)?.checked_at ?? 0));
  const results: SizeResult[] = [];
  let used = 0, skipped = '';
  const base = usage.keepa.consumed;
  const usedNow = () => usage.keepa.consumed - base;
  // 残りが floor を割りそうなとき：確かめのときだけ補充を待つ（巡回では待たずにやめる）
  const enough = async (n: number) => {
    for (;;) {
      if ((await ka.available()) >= o.floor + n) return true;
      if (!o.waitUntil || Date.now() + 60_000 > o.waitUntil) return false;
      await new Promise((r) => setTimeout(r, 60_000));
    }
  };
  for (const c of due) {
    const p = prev.get(c.id);
    const kidsFresh = p?.kids && p.kids_at && o.now - p.kids_at < KIDS_DAYS * DAY && p.asin === c.amz;
    const need = kidsFresh ? Math.min(SIZE_PICK, (JSON.parse(p!.kids!) as unknown[]).length || 1) : 1 + SIZE_PICK - 1;
    if (need > room) { skipped = `1 日（またはこの回）のトークンの上限で ${results.length} 件まで`; break; }
    if (!(await enough(need))) { skipped = `Keepa の残りが ${o.floor} を割りそうなので ${results.length} 件まで`; break; }
    try {
      let kids: VarKid[] | null = kidsFresh ? (JSON.parse(p!.kids!) as [string, string][]).map(([asin, a]) => ({ asin, attrs: a ? a.split(' / ').map((x) => { const [d, ...v] = x.split(': '); return { dimension: d, value: v.join(': ') }; }) : [] })) : null;
      const own = c.amz!;
      let ownPrice: number | undefined;
      let kidsAt = kidsFresh ? p!.kids_at! : o.now;
      if (!kids) {
        // JAN ではなく、カードの Amazon の ASIN で引く（表示している子そのもの）
        const [fam] = await ka.variantFamily([own], o.floor);
        if (!fam) { skipped = `Keepa が答えなかったので ${results.length} 件まで`; break; }
        kids = fam.kids; ownPrice = fam.price; kidsAt = o.now;
      }
      const sibs = kids.length > 1 ? pickSiblings(own, kids, SIZE_PICK - 1) : [];
      const ask = ownPrice === undefined ? [own, ...sibs].slice(0, SIZE_PICK) : sibs.slice(0, SIZE_PICK - 1);
      const got = ask.length ? await ka.variantPrices(ask, o.floor) : [];
      const prices = new Map(got.map((g) => [g.asin, g]));
      if (ownPrice === undefined) ownPrice = prices.get(own)?.price ?? 0;
      const attrOf = (a: string) => { const k = kids!.find((x) => x.asin === a); return k ? k.attrs.map((x) => `${x.dimension}: ${x.value}`).join(' / ') : ''; };
      const seen: [string, number, string][] = [[own, ownPrice, attrOf(own)], ...sibs.filter((a) => prices.has(a)).map((a) => [a, prices.get(a)!.price, attrOf(a)] as [string, number, string])];
      const j = judgeSizes(c.price, seen.map((s) => s[1]));
      const tokens = usedNow() - used;
      used = usedNow();
      room -= tokens;
      const row: SizeRow = {
        product_id: c.id, checked_at: o.now, price: c.price, asin: own,
        kids: JSON.stringify(kids.slice(0, 80).map((k) => [k.asin, k.attrs.map((x) => `${x.dimension}: ${x.value}`).join(' / ')])), kids_at: kidsAt,
        priced: j.priced, ok: j.ok, sample: JSON.stringify(seen), tokens
      };
      if (o.write) {
        await db.prepare('INSERT OR REPLACE INTO size_check (product_id, checked_at, price, asin, kids, kids_at, priced, ok, sample, tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(row.product_id, row.checked_at, row.price, row.asin, row.kids, row.kids_at, row.priced, row.ok, row.sample, row.tokens).run();
      }
      results.push({ ...row, name: c.name, tier: c.tier, S: c.S });
    } catch (err) {
      o.log(`サイズ違い #${c.id}: ${redact(String(err)).slice(0, 160)}`);
      break;
    }
  }
  return { results, used: usedNow(), skipped, cands: cands.length, noAmz: cands.filter((c) => !c.amz).length, left: usage.keepa.left || undefined };
}
