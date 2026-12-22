// 日本語のカタログ。コード（codes.ts）から画面の言葉を作る。
// 今の画面の言葉（src/engine/scoring.ts の reasonOf・shortReason・trendOf・recLabel、src/ai.ts の KINDS、ジャンル名）と
// 一字一句同じになるようにしてある（test/i18n.test.ts で全分岐と本番の tiers を照合）。
// {名前} は t() に渡すパラメータで置き換える。
import { KIND_CODES, GENRE_NAMES } from './keys';

export const JA = {
  // 理由（reasonOf と finalize の決まった文）
  'reason.trap_hike': 'セール直前の{weeks}週間だけ値上げしてから値下げ',
  'reason.trap_list': '参考価格が高いだけで、実際は普段どおり',
  'reason.weak_quality': '割引は大きいが、レビューの評価が弱い',
  'reason.old_lowest': '最安値だが旧モデル（後継機あり）',
  'reason.old_cheap': '安いが旧モデル（後継機あり）',
  'reason.near_usual': '普段とほぼ同じ値段',
  'reason.market_far': '相場と差が大きすぎる（セット違いかも）',
  'reason.market_clear': '他店の相場よりはっきり安い',
  'reason.market_slight': '他店の相場より少し安い',
  'reason.niche_real': 'ニッチ分野の上位品が本物の値下げ',
  'reason.small_classic': '割引は小さめだが、高評価の定番',
  'reason.new_real': '最新モデルが本物の値下げ',
  'reason.lowest_ever': '過去いちばん安い',
  'reason.popular_real': '高評価の売れ筋が本物の値下げ',
  'reason.real': '本物の値下げ',
  'reason.weak': '比べた元の価格が怪しい',
  'reason.resale': '定価で売る品（値下げではない）',
  'reason.virtual': 'サービス・チャージ類（物の値下げではない）',
  'reason.accessory': '特定の製品向けの付属品',
  'reason.few_reviews': 'レビューがまだ少ない',
  'reason.one_shop': '比べられた店が1つだけ',

  // 短い理由（shortReason の結果。カード用）
  'short.trap_hike': '直前に値上げ→値下げ',
  'short.trap_list': '参考価格だけ高い',
  'short.weak_quality': '割引大・評価が弱い',
  'short.old_lowest': '最安値だが旧モデル',
  'short.old_cheap': '安いが旧モデル',
  'short.near_usual': '普段とほぼ同じ値段',
  'short.market_far': '相場と差が大きすぎる',
  'short.market_clear': '他店の相場よりはっきり安い',
  'short.market_slight': '他店の相場より少し安い',
  'short.niche_real': 'ニッチ上位品が値下げ',
  'short.small_classic': '高評価の定番・小幅値下げ',
  'short.new_real': '最新モデルが本物の値下げ',
  'short.lowest_ever': '過去いちばん安い',
  'short.popular_real': '高評価の売れ筋が本物の値下げ',
  'short.real': '本物の値下げ',
  'short.weak': '比べた元の価格が怪しい',
  'short.resale': '定価で売る品',
  'short.virtual': 'サービス・チャージ類',
  'short.accessory': '特定の製品向けの付属品',
  'short.few_reviews': 'レビューがまだ少ない',
  'short.one_shop': '比べられた店が1つだけ',

  // 値動き（trendOf）
  'trend.hike': '値上げ→値下げ',
  'trend.start': '記録開始',
  'trend.new_low': '最安値を更新',
  'trend.plunge': '直近で急落',
  'trend.gradual': 'じわじわ下落',
  'trend.flat': '横ばい',

  // 最安の記録（recLabel）
  'rec.all': '史上最安',
  'rec.90': '90日最安',
  'rec.first': '記録開始以来最安',
  'rec.days': '{days}日ぶり最安',

  // Amazon の長期の価格（カードの y1・yl。表示だけ）
  'long.y1': 'Amazon の1年の最安 {price}（{month}月）',
  'long.y1low': '1年で最安',

  // 順位（カードの rk）
  'rank': '{genre} {rank}位',

  // 商品の種類（kind.<コード>）と楽天の大ジャンル（genre.<ID>）
  ...Object.fromEntries(Object.entries(KIND_CODES).map(([ja, code]) => [`kind.${code}`, ja])),
  ...Object.fromEntries(Object.entries(GENRE_NAMES).map(([id, ja]) => [`genre.${id}`, ja]))
} as Record<string, string>;

/** 順位の言葉。gid は楽天の大ジャンル ID */
export const rankText = (gid: string, rank: number) => t('rank', { genre: t(`genre.${gid}`) ?? gid, rank });

/** カタログの言葉を、パラメータを埋めて返す。キーが無ければ undefined */
export function t(key: string, params: Record<string, string | number> = {}): string | undefined {
  const s = JA[key];
  if (s === undefined) return undefined;
  return s.replace(/\{(\w+)\}/g, (_, k: string) => (k in params ? String(params[k]) : `{${k}}`));
}
