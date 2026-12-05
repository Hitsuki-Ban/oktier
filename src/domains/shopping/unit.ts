// 出品の中身の量（内容量）を商品名から読む。1 個あたり・100ml あたりの価格を出すのと、
// 同じ JAN に混ざった別の容量（7 枚入りと 30 枚入りなど）を見分けるのに使う。
import { packQty } from './pack';

export type ContentUnit = 'ml' | 'g' | '枚' | '組' | '錠' | '粒' | '包';
export interface Content { n: number; u: ContentUnit }

// 数字のあとの単位。G（大文字）は 5G・128GB と紛れるので数えない。L は「Lサイズ」と紛れないよう、数字の直後だけ
const RE = /(\d+(?:\.\d+)?)\s*(ml|mL|ML|ミリリットル|L|l|リットル|kg|KG|Kg|キロ(?!メートル)|g|グラム|枚|組|錠|粒|包)(?![a-zA-Z])/g;
const UNIT: Record<string, [ContentUnit, number]> = {
  ml: ['ml', 1], mL: ['ml', 1], ML: ['ml', 1], ミリリットル: ['ml', 1], L: ['ml', 1000], l: ['ml', 1000], リットル: ['ml', 1000],
  kg: ['g', 1000], KG: ['g', 1000], Kg: ['g', 1000], キロ: ['g', 1000], g: ['g', 1], グラム: ['g', 1],
  枚: ['枚', 1], 組: ['組', 1], 錠: ['錠', 1], 粒: ['粒', 1], 包: ['包', 1]
};
// 量（ml・g）を優先。無ければ枚・組など
const RANK: ContentUnit[] = ['ml', 'g', '枚', '組', '錠', '粒', '包'];

/**
 * 出品 1 つの中身の量（全部で）。読めなければ undefined。
 *  - 「350ml×24本」「18g×10袋」のように量のすぐ後ろに ×N があれば、量×N
 *  - そうでなく、商品名にまとめ売りの個数（2L 6本セット）や本数・缶数（500ml 48本）があれば、量×個数
 *  - 同じ単位が何度も出るときは、いちばん大きい量（「180g（18g×10袋）」は 180g。「合計 8.4L」も拾える）
 */
export function contentOf(title: string): Content | undefined {
  const t = title.normalize('NFKC');
  const found = new Map<ContentUnit, { n: number; mul: boolean }>();
  for (const m of t.matchAll(RE)) {
    const [u, k] = UNIT[m[2]];
    let n = Number(m[1]) * k;
    if (!(n > 0)) continue;
    const after = t.slice((m.index ?? 0) + m[0].length).match(/^\s*[×xX*]\s*(\d{1,3})(?!\d)(?!\s*(?:mm|cm|m(?![a-zA-Z])))/);
    const mul = !!after;
    if (after) n *= Number(after[1]);
    const prev = found.get(u);
    if (!prev || n > prev.n) found.set(u, { n, mul: mul || !!prev?.mul });
    else if (mul) prev.mul = true;
  }
  const u = RANK.find((x) => found.has(x));
  if (!u) return undefined;
  const { n, mul } = found.get(u)!;
  const q = mul ? 1 : Math.max(packQty(t), u === 'ml' || u === 'g' ? bottles(t) : 1);
  return { n: Math.round(n * q * 100) / 100, u };
}

/** 「500ml 48本」「350ml 24缶」の本数（セット・ケースの言葉が無くても、量と並んだ本数・缶数は中身の個数）。2 以上でなければ 1 */
function bottles(t: string): number {
  let best = 1;
  for (const m of t.matchAll(/(\d{1,3})\s*(?:本|缶)(?!\s*(?:用|あたり|当たり|分|まで|以上|目|指))/g)) {
    const n = Number(m[1]);
    if (n >= 2 && n <= 120) best = Math.max(best, n);
  }
  return best;
}

/**
 * 出品の中身の量をそろえる。いちばん多い量（±15%）から外れた出品は別の容量とみなして落とす
 * （その量の出品が 2 件以上あるときだけ。量が読めない出品は残す）。
 */
export function pickSize<T extends { title: string }>(offers: T[]): { offers: T[]; content?: Content } {
  const read = offers.map((o) => ({ o, c: contentOf(o.title) }));
  const known = read.filter((x) => x.c);
  if (!known.length) return { offers };
  // 単位ごと・量ごとに数える（±15% は同じ量）
  const groups: { c: Content; n: number }[] = [];
  for (const { c } of known) {
    const g = groups.find((x) => x.c.u === c!.u && Math.abs(x.c.n - c!.n) / x.c.n <= 0.15);
    if (g) g.n++;
    else groups.push({ c: c!, n: 1 });
  }
  groups.sort((a, b) => b.n - a.n || RANK.indexOf(a.c.u) - RANK.indexOf(b.c.u));
  const top = groups[0];
  if (top.n < 2) return { offers, content: known.length === 1 ? top.c : undefined };
  const same = (c?: Content) => !c || c.u !== top.c.u || Math.abs(c.n - top.c.n) / top.c.n <= 0.15;
  return { offers: read.filter((x) => same(x.c)).map((x) => x.o), content: top.c };
}

/**
 * 1 単位あたりの価格の表し方。ml・g は 100 あたり、枚・錠などは 1 あたり（1 円未満なら 10・100 あたり）。
 * 例：{ per: '100ml', yen: 38 }、{ per: '10枚', yen: 6 }
 */
export function unitPrice(price: number, c: Content): { per: string; yen: number } | undefined {
  if (!(c.n > 0) || !(price > 0)) return undefined;
  let base = c.u === 'ml' || c.u === 'g' ? 100 : 1;
  while (price / c.n * base < 1 && base < 1000) base *= 10;
  // 中身が 1 単位より少ない（50ml の 100ml あたり）は、そのまま出すと誤解を招くので出さない
  if (c.n < base / 10) return undefined;
  const yen = (price / c.n) * base;
  return { per: `${base}${c.u}`, yen: yen < 10 ? Math.round(yen * 10) / 10 : Math.round(yen) };
}

