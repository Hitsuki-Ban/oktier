// スコアリング（お得 D・品質 Q・人気 P・同類比 V → 総合 S → Tier / TRAP）
//
// 商品単体で決まる部分（D, Q, P の素、TRAP、値動き）は取得のたびに computeMetrics で計算して保存し、
// 他の商品との比較が要る部分（V、Tier、理由文）は Tier の組み立て時に finalize で計算する。

export type Series = 'new' | 'old' | null;
export type Tier = 'S' | 'A' | 'B' | 'C' | 'T';

export interface MetricsInput {
  hist: [number, number][];  // [日インデックス, 実質最安（ポイント込み）]。今日を含む
  today: number;             // 今日の日インデックス
  now: number;               // 今日の実質最安（ポイント込み）
  nowBody: number;           // 今日の最安ショップの本体価格（表示割引の計算用）
  marketMedian?: number;
  regular?: number;
  listPrice?: number;
  rating?: number;
  reviews: number;
  rank?: number;
  rankPrev?: number;
  windows: { baseline: readonly [number, number]; pre: readonly [number, number] };
}

export interface Trap { kind: 'hike' | 'list'; weeks: number }

export interface Metrics {
  usual: number;
  usualSrc: 'history' | 'market';
  low: number;
  high: number;
  histDays: number;
  pct?: number;     // 過去の価格の中で今の価格が何 % の位置か（0 = 最安）
  real: number;     // 実質割引率（普段価格比）
  shown?: number;   // 表示割引率（参考価格比）
  D: number;
  Q: number;
  P: number;
  trap: Trap | null;
  trend: string;
}

export const clamp = (x: number) => Math.max(0, Math.min(100, x));
const med = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const PRIOR_MEAN = 4.0;
export const PRIOR_WEIGHT = 200;

export function qualityScore(rating: number | undefined, reviews: number, m = PRIOR_WEIGHT): number {
  const bayes = rating && reviews ? (reviews * rating + m * PRIOR_MEAN) / (reviews + m) : PRIOR_MEAN;
  return clamp(((bayes - 3.6) / 1.0) * 100);
}

export function popularityScore(rank: number | undefined, rankPrev: number | undefined, reviews: number): number {
  if (rank) {
    const climb = rankPrev ? Math.max(-10, Math.min(10, rankPrev - rank)) : 0;
    return clamp(100 - (rank - 1) * 1.5 + climb);
  }
  return clamp(20 + Math.log10(reviews + 1) * 20);
}

export function computeMetrics(x: MetricsInput): Metrics {
  const past = x.hist.filter(([d]) => d < x.today);
  const inWin = (w: readonly [number, number]) => past.filter(([d]) => d >= w[0] && d < w[1]).map(([, p]) => p);
  const base = inWin(x.windows.baseline);
  const pre = inWin(x.windows.pre);

  let usual: number;
  let usualSrc: Metrics['usualSrc'] = 'history';
  if (base.length >= 7) usual = med(base);
  else if (past.length >= 14) usual = med(past.slice(0, -7).map(([, p]) => p));
  else {
    usualSrc = 'market';
    usual = x.regular ?? x.marketMedian ?? x.now;
  }

  const recent = past.filter(([d]) => d >= x.today - 180).map(([, p]) => p);
  const all = [...recent, x.now];
  const low = Math.min(...all);
  const high = Math.max(...all);
  const real = usual > 0 ? 1 - x.now / usual : 0;
  const ref = x.listPrice ?? x.regular;
  const shown = ref && ref > x.nowBody ? 1 - x.nowBody / ref : undefined;

  let D: number;
  let pct: number | undefined;
  if (recent.length >= 14) {
    pct = (recent.filter((p) => p < x.now).length / recent.length) * 100;
    // 値段がほとんど動かない商品は「過去最安」でも数%しか違わないので、位置の重みを振れ幅で割り引く
    const spread = usual > 0 ? (high - low) / usual : 0;
    const posW = Math.min(1, spread / 0.15);
    D = clamp(0.6 * posW * (100 - pct) + (1 - 0.6 * posW) * Math.min(100, Math.max(0, real) * 250));
  } else {
    // 履歴が短いうちは他店の相場との差だけで見る（控えめに 0.85 倍）
    D = clamp(0.85 * Math.min(100, Math.max(0, real) * 250));
  }

  let trap: Trap | null = null;
  if (usualSrc === 'history' && pre.length >= 7) {
    const hikeDays = pre.filter((p) => p > usual * 1.1).length;
    if (hikeDays >= 3 && hikeDays / pre.length <= 0.6 && x.now >= usual * 0.97) {
      trap = { kind: 'hike', weeks: Math.max(1, Math.round(hikeDays / 7)) };
    }
  }
  if (!trap && shown !== undefined && shown >= 0.3 && real < 0.05) trap = { kind: 'list', weeks: 0 };

  return {
    usual: Math.round(usual),
    usualSrc,
    low,
    high,
    histDays: past.length,
    pct,
    real,
    shown,
    D,
    Q: qualityScore(x.rating, x.reviews),
    P: popularityScore(x.rank, x.rankPrev, x.reviews),
    trap,
    trend: trendOf(past, x.today, x.now, trap)
  };
}

export function trendOf(past: [number, number][], today: number, now: number, trap: Trap | null): string {
  if (trap?.kind === 'hike') return '値上げ→値下げ';
  if (past.length < 3) return '記録開始';
  if (past.length >= 7 && now < Math.min(...past.map(([, p]) => p))) return '最安値を更新';
  const week = past.filter(([d]) => d >= today - 7).map(([, p]) => p);
  if (week.length && 1 - now / (week.reduce((a, b) => a + b, 0) / week.length) > 0.1) return '直近で急落';
  const month = past.filter(([d]) => d >= today - 35 && d < today - 25).map(([, p]) => p);
  if (month.length && now < Math.min(...month) * 0.95) return 'じわじわ下落';
  return '横ばい';
}

export interface Scored {
  id: number;
  genre: string;
  m: Metrics;
  ser: Series;
}

export interface Final { V: number; S: number; tier: Tier; reason: string }

export function tierOf(D: number, Q: number, S: number, trap: Trap | null, usualSrc: Metrics['usualSrc'], real: number): Tier {
  if (trap) return 'T';
  let t: Tier = S >= 78 && D >= 75 ? 'S' : S >= 65 ? 'A' : S >= 50 ? 'B' : 'C';
  if (Q < 35 && (t === 'S' || t === 'A')) t = 'B';
  if (D < 45) t = 'C';
  // 履歴がまだ無い商品は、他店の相場より 15% 以上安くないと S にしない
  if (t === 'S' && usualSrc === 'market' && real < 0.15) t = 'A';
  return t;
}

export function reasonOf(m: Metrics, ser: Series, tier: Tier, reviews: number): string {
  if (m.trap) return m.trap.kind === 'hike' ? `セール直前の${m.trap.weeks}週間だけ値上げしてから値下げ` : '参考価格が高いだけで、実際は普段どおり';
  if (m.Q < 35) return '割引は大きいが、レビューの評価が弱い';
  if (ser === 'old') return (m.D >= 75 ? '最安値だが' : '安いが') + '旧モデル（後継機あり）';
  if (m.D < 45) return '普段とほぼ同じ値段';
  if (m.usualSrc === 'market') return tier === 'S' || tier === 'A' ? '他店の相場よりはっきり安い' : '他店の相場より少し安い';
  if (reviews > 0 && reviews < 100 && m.Q >= 60) return 'ニッチ分野の上位品が本物の値下げ';
  if (m.D < 60) return '割引は小さめだが、高評価の定番';
  if (ser === 'new') return '最新モデルが本物の値下げ';
  if (m.trend === '最安値を更新') return '過去いちばん安い';
  return m.P >= 60 ? '高評価の売れ筋が本物の値下げ' : '本物の値下げ';
}

/** 同じジャンルの中での位置（同類比 V）を足して、総合スコアと Tier を決める */
export function finalize(items: (Scored & { reviews: number })[]): Map<number, Final> {
  const byGenre = new Map<string, number[]>();
  const base = (s: Scored) => 0.5 * s.m.D + 0.5 * s.m.Q;
  for (const it of items) byGenre.set(it.genre, [...(byGenre.get(it.genre) ?? []), base(it)]);
  for (const xs of byGenre.values()) xs.sort((a, b) => a - b);

  const out = new Map<number, Final>();
  for (const it of items) {
    const peers = byGenre.get(it.genre)!;
    const b = base(it);
    // 比較相手が少ないジャンルは真ん中（50）に寄せる
    const rawPct = peers.length > 1 ? (peers.filter((x) => x < b).length / (peers.length - 1)) * 100 : 50;
    const w = Math.min(1, (peers.length - 1) / 5);
    const peer = 50 + (rawPct - 50) * w;
    const adj = it.ser === 'old' ? (it.m.real >= 0.3 ? -5 : -15) : it.ser === 'new' ? 5 : 0;
    const V = clamp(peer + adj);
    const S = 0.4 * it.m.D + 0.2 * it.m.Q + 0.15 * it.m.P + 0.25 * V;
    const tier = tierOf(it.m.D, it.m.Q, S, it.m.trap, it.m.usualSrc, it.m.real);
    out.set(it.id, { V, S, tier, reason: reasonOf(it.m, it.ser, tier, it.reviews) });
  }
  return out;
}
