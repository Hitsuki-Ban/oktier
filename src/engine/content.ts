// カードに中身の量あたりの価格を出してよいか（種類で決める。ドメインに依らない）。
// ml・g が中身の量なのは、食べ物・飲み物・洗剤・化粧品などの使ってなくなる物だけ。スーツケースの 57L、電気ケトルの 1L、
// マウスの 85g のように、入れ物の大きさや本体の重さを表す種類では「100ml あたり」を出しても意味がないので出さない。
// 枚・組・錠などの数（ジッパー袋 30 枚など）はいつも出す。

/** 量が中身の量の種類（AI の種類 KINDS のうち） */
export const CONSUMABLE_KINDS = new Set([
  '日用品', '洗剤', '食品', '飲料', 'お酒', 'サプリメント', '化粧品', 'ヘアケア', 'ボディケア', '医薬品', 'ベビー用品', 'ペット用品'
]);
/** AI の種類が無い・「その他」・一覧に無い古い種類のときの見当（種類名・ショップの細かいジャンル名） */
export const CONSUMABLE_WORDS = /食品|飲料|ドリンク|水|茶|コーヒー|ジュース|酒|ビール|ワイン|調味料|油|米|麺|菓子|スナック|洗剤|柔軟剤|漂白|シャンプー|コンディショナー|トリートメント|ボディ|ソープ|石けん|石鹸|化粧|スキンケア|乳液|ローション|美容液|クリーム|日焼け止め|サプリ|プロテイン|医薬|フード|おやつ|消臭|芳香|入浴剤|歯磨|洗口|殺虫|虫よけ/;

export function contentShown(c: { n: number; u: string } | undefined, p: { kind?: string | null; leaf?: string | null; title?: string | null }): boolean {
  if (!c) return false;
  if (c.u !== 'ml' && c.u !== 'g') return true;
  if (p.kind && p.kind !== 'その他') return CONSUMABLE_KINDS.has(p.kind) || CONSUMABLE_WORDS.test(p.kind);
  // 種類が分からないときはジャンル名で。ジャンル名も無ければ商品名で
  return CONSUMABLE_WORDS.test(p.leaf || p.title || '');
}
