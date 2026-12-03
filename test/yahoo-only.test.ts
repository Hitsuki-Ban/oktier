import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShoppingDomain } from '../src/domains/shopping';

const cfg = {
  yahooClientId: 'test-client', rakutenSearchUrl: 'https://r.example/s', rakutenRankingUrl: 'https://r.example/r',
  yahooSearchUrl: 'https://y.example/search', siteUrl: 'https://oktier.hitsuki.space', shippingEstimate: 660
};
const hit = (jan: string, price: number) => ({
  name: `テスト 商品 ${jan}`, url: `https://store.shopping.yahoo.co.jp/x/${jan}-${price}.html`, price, condition: 'new', janCode: jan,
  priceLabel: { defaultPrice: 10000, discountedPrice: price, fixedPrice: 12000, periodStart: 1795705200, periodEnd: 1796655540 },
  shipping: { code: 2 }, review: { rate: 4.4, count: 300 }
});

afterEach(() => vi.unstubAllGlobals());

describe('楽天のキーが無いとき（Yahoo! だけ）', () => {
  it('Yahoo! の検索で探し、JAN つきの候補を返す。楽天には問い合わせない', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ hits: [hit('4901234567894', 9000), hit('4901234567894', 9100), hit('4900000000001', 5000)] }));
    }));
    const d = createShoppingDomain(cfg);
    expect(d.canDiscover).toBe(true);
    expect(await d.discover('0')).toEqual([]); // 総合は楽天ランキングだけ
    const cands = await d.discover('562637');
    expect(cands.map((c) => c.code)).toEqual(['jan:4901234567894', 'jan:4900000000001']);
    expect(cands[0].rank).toBeUndefined();
    expect(await d.resolve(cands[0])).toEqual({ key: '4901234567894', title: 'テスト 商品 4901234567894' });
    const col = await d.collect('4901234567894');
    expect(col.sellers.map((s) => s.seller)).toEqual(['y']);
    expect(col.periods.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.startsWith('https://y.example/'))).toBe(true);
    expect(urls[0]).toContain('sort=-review_count');
  });
  it('キーが何も無ければ探索も取得もしない', () => {
    const d = createShoppingDomain({ ...cfg, yahooClientId: undefined });
    expect(d.canDiscover).toBe(false);
    expect(d.canCollect).toBe(false);
  });
});
