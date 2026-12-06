// カードに中身の量あたりの価格を出してよいか（種類で決める。ドメインに依らない）。
// 中身の量（ml・g）や数（枚・組・錠など）で値段を比べるのは、食べ物・飲み物・洗剤・化粧品・紙・袋などの使ってなくなる物だけ。
// 家電・道具・ベビー用品の本体など（トースター「4 枚焼き」、ホットプレート「3 枚」、スーツケースの 57L、スプレーボトル）は、
// 量や数が中身ではなく大きさ・作りを表すので出さない。

/** 量・数が中身の種類（AI の種類 KINDS のうち） */
export const CONSUMABLE_KINDS = new Set([
  '洗剤', '食品', '飲料', 'お酒', 'サプリメント', '化粧品', 'ヘアケア', 'ボディケア', '医薬品'
]);
/** 消耗品と本体・道具が混ざる種類：ジャンル名・商品名の言葉で決める（おむつは出す、抱っこ紐は出さない） */
export const MIXED_KINDS = new Set(['日用品', 'キッチン用品', 'ベビー用品', 'ペット用品']);
/** AI の種類が無い・「その他」・混ざる種類のときの見当（ジャンル名・商品名） */
export const CONSUMABLE_WORDS = /食品|飲料|ドリンク|水|茶|コーヒー|ジュース|酒|ビール|ワイン|調味料|油|米|麺|菓子|スナック|洗剤|柔軟剤|漂白|シャンプー|コンディショナー|トリートメント|ボディ|ソープ|石けん|石鹸|化粧|スキンケア|乳液|ローション|美容液|クリーム|日焼け止め|サプリ|プロテイン|医薬|フード|おやつ|消臭|芳香|入浴剤|歯磨|洗口|殺虫|虫よけ|蚊|おむつ|オムツ|おしりふき|ミルク|離乳食|ティッシュ|トイレットペーパー|キッチンペーパー|ペーパータオル|マスク|ゴミ袋|ごみ袋|ポリ袋|保存袋|ジッパー|ラップ|ホイル|ウェット|綿棒|コットン|ナプキン|カイロ|猫砂|ペットシーツ|トイレシート|電池|コンタクト/;

/** 入れ物・道具・本体の言葉（「水筒」の水、「米びつ」の米、「哺乳瓶」のミルクのように、消耗品の言葉を含んでいても中身ではない） */
export const CONTAINER_WORDS = /水筒|ペットボトルホルダー|ボトル(?:カバー|ケース|ホルダー)|マグボトル|マグカップ|タンブラー|ケトル|(?<!ス)ポット|湯沸|米びつ|容器|収納|ケース(?!販売)|カバー|ホルダー|ジャグ|ディスペンサー|スプレーボトル|空ボトル|詰め替えボトル|哺乳瓶|ミルクメーカー|調乳|抱っこ|ベビーカー|チャイルドシート|ケージ|キャリー|給水器|給餌器|食器(?!用)|スタンド|プロセッサー|ミキサー|ブレンダー|ジューサー|メーカー|焼き器|調理器|家電/;
export function contentShown(c: { n: number; u: string } | undefined, p: { kind?: string | null; leaf?: string | null; title?: string | null }): boolean {
  if (!c) return false;
  if (p.kind && p.kind !== 'その他' && !MIXED_KINDS.has(p.kind)) return CONSUMABLE_KINDS.has(p.kind) || (CONSUMABLE_WORDS.test(p.kind) && !CONTAINER_WORDS.test(p.kind));
  // 種類が分からない・混ざる種類のときはジャンル名と商品名で（入れ物・道具の言葉があれば出さない）
  const s = `${p.leaf ?? ''} ${p.title ?? ''}`;
  return CONSUMABLE_WORDS.test(s) && !CONTAINER_WORDS.test(s);
}

/** 名前に書かれたまとめ売りの個数（「4本」「(48本)」「6缶セット」）。無ければ undefined */
const PACK_IN_NAME = /(?:\s*[×xX*]\s*)?[（(]?\s*(\d{1,3})\s*(?:本|個|缶|袋|箱|パック|ケース)\s*(?:セット|組|入り?|まとめ)?\s*[)）]?/g;
export function packInName(name: string): number | undefined {
  let n: number | undefined;
  for (const m of name.normalize('NFKC').matchAll(PACK_IN_NAME)) { const v = Number(m[1]); if (v >= 2) n = Math.max(n ?? 0, v); }
  return n;
}

/**
 * 名前の個数が、比べている出品の個数（q、無ければ 1）と違えば、名前から個数を外す。
 * 例：「ICE NAVI 7 4本」で 1 本の値段を比べている、「綾鷹 48本」で 24 本の値段を比べている。
 * 外すのは、まとめ売りの別の個数で比べているとき（q が 2 以上で名前と違う）と、1 本ずつ売るタイヤで「4本セット」と書いて 1 本の値段のとき。
 * q が無い（個数の読めない出品の値段）ほかの品は残す（「飲み比べ 12本」は 12 本の値段のことが多い）
 */
export function fitPackName(name: string, q: number | undefined, title: string | undefined, force = false): string {
  const n = packInName(name);
  if (!n || (!force && n === (q ?? 1))) return name;
  const t = `${title ?? ''} ${name}`.normalize('NFKC');
  if (!force && !(q && q > 1) && !/タイヤ/.test(t)) return name;
  const out = name.normalize('NFKC').replace(PACK_IN_NAME, (m, d) => (Number(d) >= 2 ? '' : m)).replace(/\s*[×x]\s*\d+\s*(?:ケース|セット)?/g, '').replace(/\s{2,}/g, ' ').trim();
  return out || name;
}

/**
 * まとめ売り飲料の 1 本あたりの値段の下限（円）。名前の本数（「48本」）で量を出したのに、実際は 24 本の値段、というときに
 * 1 本あたりが安すぎて見えるのを見つける。お茶・水・炭酸・ジュースは 500ml あたりに直して比べる。
 */
export const PACK_FLOOR = {
  /** 缶ビール・チューハイなど：1 本（缶）あたり */
  alcohol: 50,
  /** 炭酸・ジュース・スポーツドリンクなど：500ml あたり */
  soft: 30,
  /** お茶・水：500ml あたり */
  tea: 30
} as const;
const ALCOHOL = /ビール|発泡酒|チューハイ|酎ハイ|サワー|ハイボール|焼酎|日本酒|ワイン|お酒|リキュール|カクテル/;
const SOFT = /炭酸|ジュース|コーラ|サイダー|スポーツドリンク|アクエリアス|ポカリ|エナジー|ソーダ|ラムネ|乳酸菌飲料/;
const TEA = /茶|水|ウォーター|ミネラル/;

/**
 * 名前の本数で量を出した飲み物で、1 本あたりの値段が PACK_FLOOR を下回る（本数の読み違い・実は半分の本数の値段）か。
 * price はいちばん安い出品の値段、title は元の商品名と名前
 */
export function packTooCheap(ct: { n: number; u: string } | undefined, price: number, title: string, kind?: string | null): boolean {
  if (!ct || ct.u !== 'ml' || !(price > 0)) return false;
  const t = title.normalize('NFKC');
  if (!packInName(t)) return false;
  const k = `${kind ?? ''} ${t}`;
  // 1 本の量：商品名の ml・L のうちいちばん小さいもの（「350ml×24本」の 350）
  const vols = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(ml|mL|ML|L|l|リットル)(?![a-zA-Z])/g)].map((m) => Number(m[1]) * (/^(L|l|リットル)$/.test(m[2]) ? 1000 : 1)).filter((v) => v > 0);
  if (!vols.length) return false;
  const one = Math.min(...vols);
  const bottles = ct.n / one;
  if (!(bottles >= 2)) return false;
  const perBottle = price / bottles;
  if (ALCOHOL.test(k)) return perBottle < PACK_FLOOR.alcohol;
  if (SOFT.test(k)) return (perBottle * 500) / one < PACK_FLOOR.soft;
  if (TEA.test(k) || kind === '飲料') return (perBottle * 500) / one < PACK_FLOOR.tea;
  return false;
}
