import { describe, expect, it } from 'vitest';

import { aggregate as aggregate2, resolvePast } from '../src/domains/shopping/match';
describe('価格の守り（集約）', () => {
  const y = (price: number, title = 'テスト 洗剤') => ({ shop: 'y' as const, title, url: 'u', price, points: 0, ship: 0, shipKnown: true });
  it('裏付けの無い Amazon の出品者価格は、相場の 1.2 倍以内でなければ比べない', () => {
    const amz = { ...y(1600), shop: 'a' as const, weak: true };
    const c = aggregate2([amz, y(1000), y(1100), y(1050)]);
    expect(c.sellers.map((s) => s.seller)).toEqual(['y']);
    expect(c.guard?.weakNowDropped).toBe(true);
    const ok = aggregate2([{ ...amz, price: 1150 }, y(1000), y(1100), y(1050)]);
    expect(ok.sellers.map((s) => s.seller).sort()).toEqual(['a', 'y']);
  });
  it('相場の中央値は同じ入数の出品だけで出す', () => {
    const c = aggregate2([y(1000), y(1040), y(1020), y(1300, 'テスト 洗剤 2個セット')]);
    expect(c.marketMedian).toBe(1020);
  });
  it('出品者価格の日は出どころで選り分ける', () => {
    const o = { ...y(1000), shop: 'a' as const, past: [[1, 900, 0], [2, 1100, 1], [3, 1150, 2], [4, 3000, 2], [5, 2000, 3]] as [number, number, number][] };
    const r = resolvePast([o], 1000);
    expect(r.past[0].past).toEqual([[1, 900], [2, 1100], [3, 1150]]);
    expect(r.stats).toMatchObject({ own: 1, sellerOk: 1, sellerWeakKept: 1, dropped: 2 });
  });
});
