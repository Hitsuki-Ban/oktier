// 通販ドメイン：出品の突き合わせと集約（JAN で同じ商品をまとめ、エンジンの Collected にする）
import { effective, type Collected, type Detail, type DetailKey, type SellerBest } from '../../engine/types';
import { PAST, type Offer, type PastDay, type ShopKey } from './adapters/types';
import { packQty } from './pack';
import { pickSize } from './unit';

export const SHOP_LABEL: Record<ShopKey, string> = { a: 'Amazon', r: '楽天', y: 'Yahoo!' };

export const median = (xs: number[]): number | undefined => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** 商品名からショップの宣伝文句を落とす */
export function cleanTitle(t: string): string {
  return t
    .replace(/【[^】]*】|\[[^\]]*\]|［[^］]*］|＼[^／]*／|《[^》]*》|<[^>]*>/g, ' ')
    .replace(/\d{1,2}\/\d{1,2}まで\S*|ポイント(利用|消化)\S*|ギフトにも。?|(P|ポイント)最大\d+倍/g, ' ')
    .replace(/(送料無料|ポイント\d+倍|P\d+倍|\d+%OFF|クーポン[^ ]*|あす楽|即納|正規品|国内正規品|楽天\S*|期間限定|SALE|セール)/gi, ' ')
    .replace(/[★☆◆◇■□●○※!！]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const bigrams = (s: string): Set<string> => {
  const t = s.toLowerCase().normalize('NFKC').replace(/\s+/g, '');
  const out = new Set<string>();
  for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2));
  return out;
};

/** 文字 bigram の Jaccard 係数（0〜1） */
export function similarity(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / (A.size + B.size - n);
}

/**
 * 楽天のランキング商品に対応する JAN を、Yahoo! の検索結果から選ぶ。
 * 名前が近く、価格が大きく外れていない出品のうち、いちばん多く出てくる JAN。
 */
export function pickJan(title: string, price: number, hits: Offer[]): string | undefined {
  const score = new Map<string, number>();
  const clean = cleanTitle(title);
  for (const h of hits) {
    if (!h.jan) continue;
    if (h.price < price * 0.6 || h.price > price * 1.6) continue;
    const sim = similarity(clean, cleanTitle(h.title));
    if (sim < 0.2) continue;
    score.set(h.jan, (score.get(h.jan) ?? 0) + sim);
  }
  let best: string | undefined;
  let bestScore = 0;
  for (const [jan, s] of score) if (s > bestScore) { best = jan; bestScore = s; }
  return bestScore >= 0.35 ? best : undefined;
}

/**
 * 履歴を持つ売り手（Keepa の Amazon）の過去の価格を、今日の実質最安に合わせて縮める。
 * 他店の過去の価格は分からないので、Amazon と他店の差はいつも同じとみなす（店の違いを値下げと見なさない、控えめな見方）。
 * Amazon が他店より普段から高い商品で、「他店の方が安い」だけを値下げと見なさないため。
 * （Amazon が最安なら縮めない。今日 Amazon の出品が無ければ使わない）
 */
export function scalePast(offers: Offer[], sellers: SellerBest[]): [number, number][] | undefined {
  const src = offers.find((o) => o.past?.length);
  if (!src?.past || !sellers.length) return undefined;
  const own = sellers.find((s) => s.seller === src.shop);
  if (!own) return undefined;
  // 基準にする Amazon の価格：今日の価格と過去 90 日の中央値の低い方（Amazon が今だけ値上げ中のとき、縮めすぎないため）
  const recent = median(src.past.slice(-90).map(([, p]) => p));
  const ref = Math.min(effective(own), recent ?? Infinity);
  const r = Math.min(1, effective(sellers[0]) / ref);
  return src.past.map(([t, p]) => [t, r === 1 ? p : Math.round(p * r)]);
}

/** 項目ごとに、どのショップの値を優先するか（Amazon は型番・特徴が構造化されている。Yahoo! はジャンルの階層と説明が日本語で揃う） */
const DETAIL_ORDER: Record<DetailKey, ShopKey[]> = {
  brand: ['a', 'y', 'r'], maker: ['a', 'y', 'r'], model: ['a', 'y', 'r'], part: ['a', 'y', 'r'], group: ['a', 'y', 'r'],
  features: ['a', 'y', 'r'], color: ['a', 'y', 'r'], size: ['a', 'y', 'r'],
  category: ['y', 'a', 'r'], desc: ['y', 'a', 'r']
};

/** 出品ごとの事実を 1 つにまとめる（項目ごとに優先するショップの値を取る） */
export function mergeDetail(offers: Offer[]): Detail | undefined {
  const out: Detail = {};
  for (const k of Object.keys(DETAIL_ORDER) as DetailKey[]) {
    for (const shop of DETAIL_ORDER[k]) {
      const hit = offers.find((o) => o.shop === shop && o.detail?.[k]?.v);
      if (hit) { out[k] = hit.detail![k]; break; }
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** 同じ JAN の出品を、ショップ別の最安と市場の目安価格にまとめる */
export function aggregate(all: Offer[]): Collected {
  // 同じ JAN でも、2 個セット・ケース売りの出品は別の物として比べる（混ぜると相場が上がり、1 個の出品が極端に安く見える）。
  // 1 個の出品があればそれを、無ければいちばん多い個数の出品を使う
  const { offers: packs, qty } = pickPack(all);
  // 同じ JAN に別の容量（7 枚入りと 30 枚入りなど）が混ざっていれば、いちばん多い容量の出品だけで比べる
  const { offers, content } = pickSize(packs);
  const center = median(offers.map((o) => o.price));
  // 部品・付属品などの外れ値を落とす
  const inBand = center ? offers.filter((o) => o.price >= center * 0.45 && o.price <= center * 2.5) : [];
  // 個数が商品名から読めないまとめ売り：価格が「安い塊の 2〜6 倍ちょうど」の塊に分かれていれば、高い塊を落とす
  const ok0 = dropMultiples(inBand);
  // 相場の中央値は、同じ入数の出品だけで出す（値段が近いので足した、入数の違う・読み違いの出品は入れない）
  const same = ok0.filter((o) => qtyOf(o) === qty);
  const otherMedian = median(same.filter((o) => o.shop !== 'a').map((o) => o.price + o.ship));
  // 今の Amazon の価格が出品者価格だけで裏付けが無いとき：Yahoo! などの相場の 1.2 倍以内でなければ比べない（カードにも出さない）
  const trusted = (o: Offer) => !o.weak || (!!otherMedian && o.price + o.ship <= otherMedian * WEAK_OK_RATIO);
  const ok = ok0.filter(trusted);
  const weakNowDropped = ok.length < ok0.length;
  const { past: pastOk, stats } = resolvePast(ok, otherMedian);
  const byShop = new Map<ShopKey, Offer[]>();
  for (const o of ok) byShop.set(o.shop, [...(byShop.get(o.shop) ?? []), o]);

  const shops: SellerBest[] = [];
  for (const [shop, list] of byShop) {
    const best = list.reduce((a, b) => (effective(b) < effective(a) ? b : a));
    const rated = list.filter((o) => o.rating && o.reviews);
    const reviews = rated.reduce((s, o) => s + (o.reviews ?? 0), 0);
    shops.push({
      seller: shop,
      label: SHOP_LABEL[shop],
      price: best.price,
      points: best.points,
      ship: best.ship,
      shipKnown: best.shipKnown,
      url: best.url,
      listPrice: best.listPrice,
      regularPrice: best.regularPrice,
      rating: reviews ? rated.reduce((s, o) => s + (o.rating ?? 0) * (o.reviews ?? 0), 0) / reviews : undefined,
      reviews,
      offersN: list.length,
      at: best.at
    });
  }
  shops.sort((a, b) => effective(a) - effective(b));

  const rated = ok.filter((o) => o.rating && o.reviews);
  const reviews = rated.reduce((s, o) => s + (o.reviews ?? 0), 0);
  const lists = ok.map((o) => o.listPrice).filter((x): x is number => !!x && !!center && x <= center * 3);
  const regulars = ok.map((o) => o.regularPrice).filter((x): x is number => !!x);
  const rep = ok.find((o) => o.shop === 'y') ?? ok[0];
  return {
    sellers: shops,
    marketMedian: median(same.filter(trusted).map((o) => o.price + o.ship)),
    // Amazon 以外（Yahoo! など）の出品の中央値。Amazon の価格を信用するかの物差し（Amazon 自身が入ると、出品が少ないとき引っぱられる）
    otherMedian,
    regular: median(regulars),
    listPrice: lists.length ? Math.max(...lists) : undefined,
    rating: reviews ? rated.reduce((s, o) => s + (o.rating ?? 0) * (o.reviews ?? 0), 0) / reviews : undefined,
    reviews,
    title: rep?.title,
    image: ok.find((o) => o.image)?.image,
    leafGenre: ok.find((o) => o.genreName)?.genreName,
    rootGenre: ok.find((o) => o.rootGenreName)?.rootGenreName,
    description: ok.find((o) => o.description)?.description,
    periods: ok.filter((o) => o.period).map((o) => ({ source: o.shop, ...o.period! })),
    past: scalePast(pastOk, shops),
    ...(() => { const k = all.find((o) => o.past?.length); return k?.past?.length ? { pastFrom: k.past[0][0] } : {}; })(),
    ...(() => {
      const a = ok.find((o) => o.shop === 'a' && o.amz);
      return a ? { amz: { ...a.amz!, ownDays: (a.past ?? []).filter((x) => (x[2] ?? PAST.own) === PAST.own).map((x) => x[0]) } } : {};
    })(),
    // 長期の要約は、Amazon の出品を比べているとき（売り手に Amazon がいる）だけ
    ...(() => { const a = ok.find((o) => o.shop === 'a' && o.long); return a?.long && shops.some((s) => s.seller === 'a') ? { long: a.long as unknown as Record<string, unknown> } : {}; })(),
    ...(() => { const a = all.find((o) => o.shop === 'a')?.url.match(/\/dp\/([A-Z0-9]{10})/); return a ? { asin: a[1] } : {}; })(),
    ...(() => { const a = all.find((o) => o.shop === 'a' && o.parent); return a?.parent ? { parentAsin: a.parent } : {}; })(),
    guard: { ...stats, ...(weakNowDropped ? { weakNowDropped: true as const } : {}) },
    detail: mergeDetail(ok),
    ...(qty > 1 ? { packQty: qty } : {}),
    ...(content ? { content } : {})
  };
}

const qtyOf = (o: Offer) => (o.qty && o.qty > 1 ? o.qty : packQty(o.title));

/** 出品者価格（裏付けなし）を使う幅：同じ入数の Yahoo! などの相場の中央値のこの倍まで */
export const WEAK_OK_RATIO = 1.2;

/**
 * 履歴を持つ出品（Keepa）の過去の価格を、出どころで選り分ける。本体と裏付けのある出品者価格は使い、
 * 裏付けの無い出品者価格は今日の相場（同じ入数・Amazon 以外）の 1.2 倍以内のときだけ使う。PAST.drop は使わない
 */
export function resolvePast(offers: Offer[], otherMedian: number | undefined) {
  const stats = { own: 0, sellerOk: 0, sellerWeakKept: 0, dropped: 0, sellerDays: [] as number[] };
  const out = offers.map((o) => {
    if (!o.past?.length) return o;
    const past: [number, number][] = [];
    for (const [t, p, src = PAST.own] of o.past as PastDay[]) {
      const keep = src === PAST.own || src === PAST.sellerOk || (src === PAST.sellerWeak && !!otherMedian && p <= otherMedian * WEAK_OK_RATIO);
      if (!keep) { stats.dropped++; continue; }
      if (src === PAST.own) stats.own++;
      else { if (src === PAST.sellerOk) stats.sellerOk++; else stats.sellerWeakKept++; stats.sellerDays.push(t); }
      past.push([t, p]);
    }
    return { ...o, past };
  });
  return { past: out, stats };
}

/** 何個分かで出品を分け、比べる組を選ぶ */
export function pickPack(all: Offer[]): { offers: Offer[]; qty: number } {
  const groups = new Map<number, Offer[]>();
  for (const o of all) {
    const q = o.qty && o.qty > 1 ? o.qty : packQty(o.title);
    groups.set(q, [...(groups.get(q) ?? []), o]);
  }
  if (groups.size === 0) return { offers: [], qty: 1 };
  // いちばん多い塊を選ぶ。1 個の塊は、いちばん多い塊の半分以上あれば優先（1 個の出品で比べたいため）
  const sorted = [...groups].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
  const one = groups.get(1);
  const [qty, chosen] = one && one.length * 2 >= sorted[0][1].length ? [1, one] as const : sorted[0];
  // 個数の読み違い（「180組／箱 1パック（5箱）」が 1、「18g×10袋」が 10 など）：値段がほぼ同じ塊は同じ物とみなして足す
  const mid = median(chosen.map((o) => o.price))!;
  const offers = [...chosen];
  for (const [q, g] of groups) {
    if (q === qty) continue;
    const r = median(g.map((o) => o.price))! / mid;
    if (r >= 0.7 && r <= 1.4) offers.push(...g);
  }
  return { offers, qty };
}

/**
 * 価格が 2 つの塊に分かれ、高い塊の中央値が安い塊のほぼ整数倍（2〜6 倍、±12%）なら、高い塊をまとめ売りとみなして落とす。
 * 1 店だけの大きな値下げ（安い塊が 1 件）は落とさない（本物の値下げを消さないため、安い塊が 2 件以上のときだけ）。
 */
export function dropMultiples(offers: Offer[]): Offer[] {
  if (offers.length < 4) return offers;
  const s = [...offers].sort((a, b) => a.price - b.price);
  let cut = -1, gap = 1;
  for (let i = 1; i < s.length; i++) {
    const r = s[i].price / s[i - 1].price;
    if (r > gap) { gap = r; cut = i; }
  }
  if (gap < 1.5 || cut < 2) return offers;
  const lo = median(s.slice(0, cut).map((o) => o.price))!;
  const hi = median(s.slice(cut).map((o) => o.price))!;
  const k = Math.round(hi / lo);
  return k >= 2 && k <= 6 && Math.abs(hi / lo - k) / k <= 0.12 ? s.slice(0, cut) : offers;
}
