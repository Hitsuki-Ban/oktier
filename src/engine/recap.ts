// 答え合わせ（セール後）：終了時点の S・A・TRAP が、終わった後にいくらになったか。
// 終了時点の値段も、その後の値段も、品ごとの日ごとの実質最安（products.hist、全ショップ・ポイント込み）で比べる。
// I/O なしの純粋な関数だけ。
import { dayIndex } from './time';

/** 比べる時点（終了の何日後か）。最後の 14 日で確定 */
export const RECAP_DAYS = [1, 3, 7, 14] as const;
/** これより小さい差は「同じ値段」 */
export const RECAP_SAME = 0.05;

export type RecapTier = 'S' | 'A' | 'T';
export type Move = 'up' | 'same' | 'down';
export interface RecapCount { n: number; up: number; same: number; down: number; /** 値段の変わり方の中央値（%、整数） */ med: number }
export interface Recap {
  v: 1;
  /** セール ID と終了時刻（UNIX 秒） */
  sale: number;
  end: number;
  /** 組み立てた時刻 */
  at: number;
  /** 終了から何日たったか（日インデックスの差） */
  day: number;
  /** 時点（1・3・7・14 日後）ごとの Tier 別の集計。まだ来ていない時点は無い */
  days: Partial<Record<(typeof RECAP_DAYS)[number], Record<RecapTier, RecapCount>>>;
  /** いまの集計（いちばん新しい値段） */
  now: Record<RecapTier, RecapCount>;
  /** 品ごと：[終了時点の Tier, 終了時点の値段, いまの値段（未確認は null）, いまの値段の日（終了の何日後か）] */
  items: Record<number, [RecapTier, number, number | null, number | null]>;
}

export const moveOf = (from: number, to: number): Move => (to >= from * (1 + RECAP_SAME) ? 'up' : to <= from * (1 - RECAP_SAME) ? 'down' : 'same');

const count = (pairs: [number, number][]): RecapCount => {
  const c: RecapCount = { n: pairs.length, up: 0, same: 0, down: 0, med: 0 };
  const pct: number[] = [];
  for (const [a, b] of pairs) { c[moveOf(a, b)]++; pct.push(Math.round((b / a - 1) * 100)); }
  pct.sort((x, y) => x - y);
  const h = pct.length >> 1;
  c.med = !pct.length ? 0 : pct.length % 2 ? pct[h] : Math.round((pct[h - 1] + pct[h]) / 2);
  return c;
};

/**
 * @param picks 終了時点の一覧から S・A・TRAP（id と Tier）
 * @param hists 品ごとの日ごとの実質最安 [[日インデックス, 円], ...]
 */
export function buildRecap(sale: { id: number; end: number }, picks: { id: number; t: RecapTier }[], hists: Map<number, [number, number][]>, now: number): Recap {
  const d0 = dayIndex(sale.end - 1); // 最終日（23:59 に終わるならその日）
  const today = dayIndex(now);
  const items: Recap['items'] = {};
  const at = (h: [number, number][], upto: number) => {
    let best: [number, number] | null = null;
    for (const x of h) if (x[0] > d0 && x[0] <= upto && (!best || x[0] > best[0])) best = x;
    return best;
  };
  const tiers: RecapTier[] = ['S', 'A', 'T'];
  const byDay = new Map<number, Record<RecapTier, [number, number][]>>(RECAP_DAYS.map((n) => [n, { S: [], A: [], T: [] }]));
  const nowPairs: Record<RecapTier, [number, number][]> = { S: [], A: [], T: [] };
  for (const p of picks) {
    const h = hists.get(p.id);
    // 終了時点の値段：最終日の記録。無ければ最終日より前のいちばん新しい記録
    const fin = h?.filter((x) => x[0] <= d0).sort((a, b) => b[0] - a[0])[0];
    if (!h || !fin) continue;
    const last = at(h, today);
    items[p.id] = [p.t, fin[1], last ? last[1] : null, last ? last[0] - d0 : null];
    if (last) nowPairs[p.t].push([fin[1], last[1]]);
    for (const n of RECAP_DAYS) {
      if (d0 + n > today) continue;
      const x = at(h, d0 + n);
      if (x) byDay.get(n)![p.t].push([fin[1], x[1]]);
    }
  }
  const days: Recap['days'] = {};
  for (const n of RECAP_DAYS) if (d0 + n <= today) days[n] = Object.fromEntries(tiers.map((t) => [t, count(byDay.get(n)![t])])) as Record<RecapTier, RecapCount>;
  return {
    v: 1, sale: sale.id, end: sale.end, at: now, day: today - d0, days,
    now: Object.fromEntries(tiers.map((t) => [t, count(nowPairs[t])])) as Record<RecapTier, RecapCount>,
    items
  };
}
