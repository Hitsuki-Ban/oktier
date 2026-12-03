// 出品の「何個分か」（まとめ売り・セット・ケース）を商品名から読む。
// 同じ JAN でも 2 個セットやケース売りの出品が混ざると、相場（中央値）が上がって 1 個の出品が「相場より極端に安い」に見える。
// 読めないときは 1 個とみなす（内容量の「7枚入」「500ml」は 1 個の中身なので数えない）。

/** 個数の単位（中身の量ではなく、売り物の数） */
const UNIT = '(?:個|本|袋|箱|缶|パック|P|p|コ|点|セット|set|SET|ケース|瓶|食|玉|足|着)';
/** 直後にこれが続く「×N」は寸法・中身の量（22cm×50m、350ml×24 の 350ml 側など） */
const MEASURE = /^\s*(?:mm|cm|m|ml|mL|L|l|g|kg|枚|錠|粒|包|回|cc|インチ|W|V)/;

/** 商品名から何個分かを読む（読めなければ 1） */
export function packQty(title: string): number {
  const t = title.normalize('NFKC');
  let best = 1;
  const take = (n: number) => { if (n >= 2 && n <= 999) best = Math.max(best, n); };
  // ×N / xN / *N（後ろが寸法・量の単位でないもの）
  for (const m of t.matchAll(/[×xX*]\s*(\d{1,3})(?!\d)/g)) {
    const rest = t.slice((m.index ?? 0) + m[0].length);
    if (!MEASURE.test(rest)) take(Number(m[1]));
  }
  // N個セット・N本入・N袋組・Nパック・Nケース など（「4個用」のような容量は数えない）
  for (const m of t.matchAll(new RegExp(`(\\d{1,3})\\s*${UNIT}\\s*(?:セット|組|入り?|まとめ|パック|販売)`, 'g'))) take(Number(m[1]));
  // Nセット / Nパック / N個パック（単独）
  for (const m of t.matchAll(/(\d{1,3})\s*(?:セット|パック|set|SET|P)(?![a-zA-Zー])/g)) take(Number(m[1]));
  // セット・まとめ買い・N個 で、単独の「N個」「N本」（「4個用」「1個あたり」は除く）
  for (const m of t.matchAll(new RegExp(`(\\d{1,3})\\s*(?:個|本|袋|箱|缶)(?!\\s*(?:用|あたり|当たり|分|まで|以上|目))`, 'g'))) {
    if (/セット|まとめ|ケース|入り?|組/.test(t)) take(Number(m[1]));
  }
  return best;
}
