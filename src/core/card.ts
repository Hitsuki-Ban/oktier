// 画面に出すカードと、Tier 一覧（tiers.json）の組み立て。
// Worker でもデモデータ生成スクリプトでも同じ関数を使う。
import type { ShopBest } from './match';
import { finalize, type Metrics, type Series, type Tier } from './scoring';
import type { SaleState } from './sale';

export interface Card {
  id: number;
  n: string;            // 商品名
  img?: string;
  g: string;            // 大ジャンル（チップ）
  leaf?: string;        // 細かいジャンル
  nw: boolean;          // 追跡を始めて 3 日以内
  r?: number;           // ★
  rc: number;           // レビュー件数
  rk?: string;          // 「家電 12位」など
  sh: { k: string; p: number; pt: number; s: number; sk: boolean; u: string }[];
  usual: number;
  us: 'history' | 'market';
  list?: number;
  h: number[];          // 価格推移（古い順、最大 40 点）
  tr: string;           // 値動き
  real: number;         // 実質割引率 %
  shown?: number;       // 表示割引率 %
  desc?: string;
  jan: string;
}

export function makeCard(p: {
  id: number; title: string; image?: string; rootGenre: string; leafGenre?: string; firstSeen: number; now: number;
  rating?: number; reviews: number; rank?: number; shops: ShopBest[]; hist: [number, number][]; m: Metrics;
  listPrice?: number; description?: string; jan: string;
}): Card {
  const pts = p.hist.map(([, v]) => v);
  const step = Math.max(1, Math.ceil(pts.length / 40));
  const h = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  return {
    id: p.id,
    n: p.title,
    img: p.image,
    g: p.rootGenre,
    leaf: p.leafGenre,
    nw: p.now - p.firstSeen < 3 * 86400,
    r: p.rating ? Math.round(p.rating * 10) / 10 : undefined,
    rc: p.reviews,
    rk: p.rank ? `${p.rootGenre} ${p.rank}位` : undefined,
    sh: p.shops.map((s) => ({ k: s.shop, p: s.price, pt: s.points, s: s.ship, sk: s.shipKnown, u: s.url })),
    usual: p.m.usual,
    us: p.m.usualSrc,
    list: p.listPrice,
    h,
    tr: p.m.trend,
    real: Math.round(p.m.real * 100),
    shown: p.m.shown !== undefined ? Math.round(p.m.shown * 100) : undefined,
    desc: p.description,
    jan: p.jan
  };
}

export interface BuildRow {
  id: number;
  genre: string;
  metrics: string;   // Metrics の JSON
  card: string;      // Card の JSON（文字列のままつなぐ。CPU を節約するため parse しない）
  ai: string | null;
  ser: Series;
  reviews: number;
  votes: number;
}

const ORDER: Tier[] = ['S', 'A', 'B', 'C', 'T'];
const CAP: Record<Tier, number> = { S: 120, A: 200, B: 200, C: 150, T: 40 };

/** 同じ Tier の中でジャンルが偏らないように、ジャンルごとに順番に並べる */
export function interleave<T extends { genre: string; S: number }>(xs: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const x of [...xs].sort((a, b) => b.S - a.S)) groups.set(x.genre, [...(groups.get(x.genre) ?? []), x]);
  const queues = [...groups.values()];
  const out: T[] = [];
  for (let i = 0; out.length < xs.length; i++) for (const q of queues) if (q[i]) out.push(q[i]);
  return out;
}

export function buildTiers(rows: BuildRow[], sale: SaleState | null, updatedAt: number, demo = false): string {
  const parsed = rows.map((r) => ({ ...r, m: JSON.parse(r.metrics) as Metrics }));
  const fin = finalize(parsed.map((r) => ({ id: r.id, genre: r.genre, m: r.m, ser: r.ser, reviews: r.reviews })));
  const items = parsed.map((r) => ({ ...r, ...fin.get(r.id)! }));
  const parts: string[] = [];
  for (const t of ORDER) {
    const list = interleave(items.filter((x) => x.tier === t)).slice(0, CAP[t]);
    for (const x of list) {
      const ax = [x.m.D, x.m.Q, x.m.P, x.V].map(Math.round);
      parts.push(
        `{"t":"${t}","s":${Math.round(x.S)},"why":${JSON.stringify(x.reason)},"ax":[${ax}],"ser":${JSON.stringify(x.ser)},"v":${x.votes},"c":${x.card},"ai":${x.ai ?? 'null'}}`
      );
    }
  }
  const meta = { v: 1, updatedAt, demo, sale };
  return `${JSON.stringify(meta).slice(0, -1)},"items":[${parts.join(',')}]}`;
}
