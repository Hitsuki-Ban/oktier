// ゲーム版：日本以外の国（米国・中国）の Steam の値段。採点・並び順は日本のまま（割引率は国でほぼ同じ。実測は gamesale-i18n/DESIGN.md）。
// 画面に出ている品だけ、appdetails（filters=price_overview、1 回 100 本まとめ）で今の値段と割引を取り、KV の gprice に 1 つにまとめて置く。
// 中身が変わったときだけ書く（1 回の巡回で多くて 1 回）。D1 には書かない。
import { shownAppids } from './details';

export const GPRICE_KEY = 'gprice';
const STORE = 'https://store.steampowered.com';

/** 値段を出す国。日本は一覧（tiers）の値段を使うので、ここには入れない */
export const PRICE_REGIONS = ['US', 'CN'] as const;
export type PriceRegion = typeof PRICE_REGIONS[number];
export const isPriceRegion = (x: string | null | undefined): x is PriceRegion => !!x && (PRICE_REGIONS as readonly string[]).includes(x);

/** 1 本分。[今の値段, 定価, 割引率]（通貨の最小単位＝セント・分）／0 = その国では売っていない／-1 = 値段が無い（無料など） */
export type RegionPrice = [number, number, number] | 0 | -1;
export interface RegionPrices { cur: string; items: Record<string, RegionPrice> }
export interface PriceStore { v: 1; at: number; r: Partial<Record<PriceRegion, RegionPrices>> }

const CHUNK = 100;

export const priceUrl = (ids: number[], cc: PriceRegion) =>
  `${STORE}/api/appdetails?${new URLSearchParams({ appids: ids.join(','), cc, filters: 'price_overview' })}`;

type Overview = { currency?: string; initial?: number; final?: number; discount_percent?: number };

/** appdetails（まとめ取り）の返事から、1 本ずつの値段と通貨。返事に無い品は入れない */
export function parsePrices(reply: unknown, ids: number[]): { cur?: string; items: Record<string, RegionPrice> } {
  const r = (reply ?? {}) as Record<string, { success?: boolean; data?: { price_overview?: Overview } | [] } | undefined>;
  const items: Record<string, RegionPrice> = {};
  let cur: string | undefined;
  for (const id of ids) {
    const e = r[String(id)];
    if (!e) continue;
    if (!e.success) { items[id] = 0; continue; }
    const p = e.data && !Array.isArray(e.data) ? e.data.price_overview : undefined;
    const fin = Number(p?.final), ini = Number(p?.initial), pct = Number(p?.discount_percent ?? 0);
    if (!p || !Number.isFinite(fin) || fin < 0) { items[id] = -1; continue; }
    items[id] = [Math.round(fin), Math.round(Number.isFinite(ini) && ini >= fin ? ini : fin), Math.max(0, Math.min(100, Math.round(pct) || 0))];
    if (!cur && typeof p.currency === 'string' && /^[A-Z]{3}$/.test(p.currency)) cur = p.currency;
  }
  return { cur, items };
}

/** 画面に返す 1 か国分。無ければ空 */
export function pickRegion(raw: string | null | undefined, cc: PriceRegion): { v: 1; cc: PriceRegion; cur: string | null; at: number | null; items: Record<string, RegionPrice> } {
  try {
    const s = raw ? JSON.parse(raw) as PriceStore : null;
    const r = s?.r?.[cc];
    if (r?.items) return { v: 1, cc, cur: r.cur ?? null, at: s?.at ?? null, items: r.items };
  } catch { /* 壊れていれば空 */ }
  return { v: 1, cc, cur: null, at: null, items: {} };
}

export interface PriceOpts {
  tiersJson: string | null | undefined;
  current: string | null | undefined;
  fetchJson: (url: string) => Promise<unknown>;
  put: (value: string) => Promise<void>;
  regions?: readonly PriceRegion[];
  gapMs: number;
  deadline: number;
  nowSec: number;
  sleep?: (ms: number) => Promise<void>;
}

/** 画面に出ている品の値段を国ごとに取り直して KV に置く。取れなかった国は前の値を残す。429 などが出たらこの回はやめる */
export async function refreshPrices(o: PriceOpts): Promise<{ shown: number; regions: Record<string, number>; failed?: string; wrote: boolean; bytes?: number }> {
  const wait = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let old: PriceStore = { v: 1, at: 0, r: {} };
  try { const p = o.current ? JSON.parse(o.current) as PriceStore : null; if (p?.r) old = p; } catch { /* 作り直す */ }
  const shown = shownAppids(o.tiersJson);
  const next: PriceStore = { v: 1, at: o.nowSec, r: {} };
  const regions: Record<string, number> = {};
  let failed: string | undefined, calls = 0;
  for (const cc of o.regions ?? PRICE_REGIONS) {
    const got: RegionPrices = { cur: old.r[cc]?.cur ?? '', items: {} };
    let ok = !failed && shown.length > 0;
    for (let i = 0; ok && i < shown.length; i += CHUNK) {
      if (Date.now() > o.deadline) { failed = 'deadline'; ok = false; break; }
      if (calls++) await wait(o.gapMs);
      const ids = shown.slice(i, i + CHUNK);
      try {
        const p = parsePrices(await o.fetchJson(priceUrl(ids, cc)), ids);
        Object.assign(got.items, p.items);
        if (p.cur) got.cur = p.cur;
      } catch (e) {
        failed = `${cc}: ${String((e as Error)?.message ?? e).slice(0, 80)}`;
        ok = false;
      }
    }
    // 1 回分を全部取れた国だけ入れ替える（途中で止まった国・まだ通貨が分からない国は前のまま）
    if (ok && got.cur) { next.r[cc] = got; regions[cc] = Object.keys(got.items).length; }
    else if (old.r[cc]) next.r[cc] = old.r[cc];
  }
  const same = JSON.stringify(next.r) === JSON.stringify(old.r);
  if (same) return { shown: shown.length, regions, ...(failed ? { failed } : {}), wrote: false };
  const v = JSON.stringify(next);
  await o.put(v);
  return { shown: shown.length, regions, ...(failed ? { failed } : {}), wrote: true, bytes: v.length };
}
