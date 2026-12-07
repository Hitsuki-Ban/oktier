// 服・バッグ・靴の「一部サイズのみ」：表示の値段で買えるサイズ・色違いが少ない品を見分ける（Keepa の値段を使う。呼び出しは src/node/sizeCheck.ts）
import type { VarKid } from './adapters/keepa';
export { judgeSizes, sizeOddOf, SIZE_NEAR } from '../../engine/scoring';

/** 1 品で値段を見る子の数（この品を含む） */
export const SIZE_PICK = 10;

const COLOR = /colou?r|カラー|色/i;

/** 値段を見る兄弟（この品を除く、n 個まで）。同じ色のサイズ違いを先に、多ければ端から端まで間引いて選ぶ */
export function pickSiblings(own: string, kids: VarKid[], n = SIZE_PICK - 1): string[] {
  const me = kids.find((k) => k.asin === own);
  const colorOf = (k: VarKid) => k.attrs.find((a) => COLOR.test(a.dimension))?.value;
  const myColor = me ? colorOf(me) : undefined;
  const others = kids.filter((k) => k.asin !== own);
  const same = myColor === undefined ? others : others.filter((k) => colorOf(k) === myColor);
  const rest = others.filter((k) => !same.includes(k));
  const spread = (xs: VarKid[], m: number) => xs.length <= m ? xs : Array.from({ length: m }, (_, i) => xs[Math.round((i * (xs.length - 1)) / Math.max(1, m - 1))]);
  const a = spread(same, n);
  return [...a, ...spread(rest, n - a.length)].map((k) => k.asin);
}
