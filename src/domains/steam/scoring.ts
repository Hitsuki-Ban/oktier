// ゲーム版の Tier の決め方（Steam の割引は本物として扱うので、買いアリの「怪しい割引」の検査は使わない）。
// 調整は GAME_TIER の数字だけを変える（12/14〜16 に本番の分布を見て決める）
import type { Final, Scored, ScoringConfig, Tier } from '../../engine/scoring';

export const GAME_TIER = {
  /** S：好評率・レビュー数の下限 */
  sRating: 80, sReviews: 500,
  /** S：自前の記録が無いうち（記録の日数が recordMinDays 未満）は、割引がこれ以上 */
  sNoRecordDiscount: 75,
  /** 自前の記録を「記録」とみなす日数（これより短い間は sNoRecordDiscount で見る） */
  recordMinDays: 30,
  /** A：好評率・レビュー数・割引の下限 */
  aRating: 70, aReviews: 100, aDiscount: 50,
  /** アリ？：大きな割引（これ以上）なのに、評価が「賛否両論」以下（aliRating 未満）か、レビューが少ない（aliReviews 未満） */
  aliDiscount: 50, aliRating: 70, aliReviews: 100,
  /** 発売記念：発売からこの日数以内で、割引がこれ以下 */
  launchDays: 30, launchMaxDiscount: 40,
  /** S に置く本数の上限（並びの点の高い順。超えた分は A） */
  sMax: 30,
  /** 並びの点のうち、レビューの多さ（知られた作品か）に回す分。rankReviewFull 件で満点（10 倍ごとに等しく増える） */
  rankReviewWeight: 20, rankReviewFull: 100_000
} as const;

export const LAUNCH_REASON = '発売直後の割引';
export const TRUST_REASON = 'レビューの付き方に気になる点があります';

interface GameCard { r?: number; rc?: number; list?: number; sh?: { p: number }[]; rel?: number; shown?: number; ts?: number }

/** 1 本の Tier（アリ？ は B に入れる。画面の表記はゲーム版の側で変える） */
export function gameTier(x: { rating?: number; reviews: number; discount: number; atRecord: boolean; histDays: number; launch: boolean; trust?: number }, c = GAME_TIER): { tier: Tier; reason: string } {
  const rating = x.rating ?? 0;
  if (x.launch) return { tier: 'C', reason: LAUNCH_REASON };
  // レビューの付き方に気になる点が 2 つ以上：評価を当てにしない（大きな割引ならアリ？、そうでなければ C）
  if ((x.trust ?? 0) >= 2) return { tier: x.discount >= c.aliDiscount ? 'B' : 'C', reason: TRUST_REASON };
  const recordOk = x.histDays >= c.recordMinDays ? x.atRecord : x.discount >= c.sNoRecordDiscount;
  // 気になる点が 1 つ：表示はそのまま、S には置かない
  if (!x.trust && rating >= c.sRating && x.reviews >= c.sReviews && x.discount > 0 && recordOk) {
    return { tier: 'S', reason: x.histDays >= c.recordMinDays ? '高評価で、記録の最安' : '高評価で、大きな割引' };
  }
  if (rating >= c.aRating && x.reviews >= c.aReviews && x.discount >= c.aDiscount) return { tier: 'A', reason: '評価が良く、半額以上' };
  if (x.discount >= c.aliDiscount && (rating < c.aliRating || x.reviews < c.aliReviews)) {
    return { tier: 'B', reason: x.reviews < c.aliReviews ? '大きな割引・レビューが少ない' : '大きな割引・評価が割れている' };
  }
  return { tier: 'C', reason: '割引が小さめ' };
}

/** 発売からの日数が launchDays 以内で、割引が launchMaxDiscount 以下か */
export function isLaunchDiscount(released: number | undefined, now: number, discount: number, c = GAME_TIER): boolean {
  return released !== undefined && now - released <= c.launchDays * 86400 && now >= released && discount > 0 && discount <= c.launchMaxDiscount;
}

/**
 * 並びの点（0〜100）：割引 4 割・好評率 4 割・レビューの多さ 2 割。
 * 割引と好評率だけだと、レビューの少ない古い小品の 90% 引きが S を埋めるので、よく遊ばれている作品を上に寄せる
 */
export function rankScore(discount: number, rating: number, reviews: number, c = GAME_TIER): number {
  const w = c.rankReviewWeight;
  const conf = Math.min(1, Math.log10(Math.max(1, reviews)) / Math.log10(c.rankReviewFull));
  return ((100 - w) / 2 / 100) * (discount + rating) + w * conf;
}

/** ScoringConfig.rank に渡す */
export function rankGames(items: Scored[], _cfg?: ScoringConfig, now = Math.floor(Date.now() / 1000)): Map<number, Final> {
  const out = new Map<number, Final>();
  for (const it of items) {
    const card = (it.card ? JSON.parse(it.card) : {}) as GameCard;
    const price = card.sh?.[0]?.p ?? 0;
    const list = card.list ?? 0;
    const discount = list > 0 && price > 0 && price < list ? Math.round((1 - price / list) * 100) : 0;
    const launch = isLaunchDiscount(card.rel, now, discount);
    // 記録の最安：今日を除いた直近 180 日の値段に、今より安い日が無い（pct＝今より安い日の割合。m.low は今日を含むので使わない）
    const atRecord = price > 0 && it.m.pct === 0;
    const reviews = card.rc ?? it.reviews;
    const { tier, reason } = gameTier({ rating: card.r, reviews, discount, atRecord, histDays: it.m.histDays, launch, trust: card.ts });
    const S = rankScore(discount, card.r ?? 0, reviews);
    out.set(it.id, { V: 50, S, D: discount, tier, reason, short: reason, ...(launch ? { launch: true } : {}) });
  }
  // S は並びの点の高い順に sMax 本まで（同点はレビューの多い順）。超えた分は A に回す（理由はそのまま）
  const rev = new Map(items.map((it) => [it.id, it.reviews]));
  const s = [...out.entries()].filter(([, f]) => f.tier === 'S').sort((a, b) => b[1].S - a[1].S || (rev.get(b[0]) ?? 0) - (rev.get(a[0]) ?? 0));
  for (const [id, f] of s.slice(GAME_TIER.sMax)) out.set(id, { ...f, tier: 'A' });
  return out;
}
