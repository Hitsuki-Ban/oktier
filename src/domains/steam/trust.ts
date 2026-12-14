// レビューの付き方の確かめ（第 1 段：キー経由のレビューとの差）。
// Steam は 2016 年からキーで有効化した人のレビューを評価の % に入れていない。キーを配って好意的なレビューを集めた
// タイトルは、キー経由のレビューだけ極端に好評になる（Valve が 160 本以上で見つけた形）。表に出る % は守られていても、
// 「レビューを集めにいった」跡として、S に置かない・目立つ形で注意する材料にする。
import type { ReviewSummary } from './api';

export const TRUST = {
  /** キー経由のレビューがこれより少なければ比べない */
  minKeyReviews: 30,
  /** 1 つ：キー経由が全体のこの割合以上で、キー経由の好評率が Steam で買った人より gap1 ポイント以上高い */
  share1: 0.15, gap1: 12,
  /** 2 つ（強い）：割合 share2 以上、差 gap2 ポイント以上 */
  share2: 0.3, gap2: 20,
  /** 確かめ直すまでの日数 */
  recheckDays: 7
} as const;

/** appid → [気になる点の数, 確かめた日（日本時間の日の番号）, 1＝確かめ待ち] */
export type TrustMap = Record<string, [number, number] | [number, number, number]>;

const pctOf = (q: ReviewSummary | undefined) =>
  q?.total_reviews ? ((q.total_positive ?? 0) / q.total_reviews) * 100 : undefined;

/** Steam で買った人と、キー経由の人の集計から、気になる点の数（0〜2） */
export function keyGapSignals(steam: ReviewSummary | undefined, key: ReviewSummary | undefined, c = TRUST): number {
  const kn = key?.total_reviews ?? 0;
  const sn = steam?.total_reviews ?? 0;
  const kp = pctOf(key), sp = pctOf(steam);
  if (kn < c.minKeyReviews || kp === undefined || sp === undefined) return 0;
  const share = kn / (kn + sn);
  const gap = kp - sp;
  if (share >= c.share2 && gap >= c.gap2) return 2;
  if (share >= c.share1 && gap >= c.gap1) return 1;
  return 0;
}

/** S・A になりうる品か（確かめる対象。好評率・レビュー数・割引は検索の行の値） */
export function trustTarget(x: { rating?: number; reviews?: number; discount?: number }): boolean {
  const r = x.rating ?? 0, n = x.reviews ?? 0, d = x.discount ?? 0;
  return (r >= 80 && n >= 500 && d > 0) || (r >= 70 && n >= 100 && d >= 50);
}
