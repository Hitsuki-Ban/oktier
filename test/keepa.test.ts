import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShoppingDomain } from '../src/domains/shopping';
import { KeepaAdapter, keepaDaily } from '../src/domains/shopping/adapters/keepa';

const t = (s: string) => Math.floor(Date.parse(s) / 1000);
const km = (unix: number) => unix / 60 - 21564000; // UNIX 秒 → Keepa 分
const now = t('2026-12-03T13:00:00+09:00');

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('Keepa の履歴を日ごとの価格に', () => {
  it('変化点の間は直前の値を引き継ぎ、Amazon 本体と新品の安い方を取る。今日は含めない', () => {
    const p = { csv: [
      [km(t('2026-11-01T10:00:00+09:00')), 20000, km(t('2026-11-27T00:00:00+09:00')), 15000],
      [km(t('2026-11-20T00:00:00+09:00')), 19000, km(t('2026-11-25T00:00:00+09:00')), -1]
    ] };
    const d = new Map(keepaDaily(p, now, 40).map(([s, v]) => [new Date((s + 9 * 3600) * 1000).toISOString().slice(0, 10), v]));
    expect(d.has('2026-10-31')).toBe(false);
    expect(d.get('2026-11-01')).toBe(20000);
    expect(d.get('2026-11-22')).toBe(19000);   // 新品の方が安い
    expect(d.get('2026-11-25')).toBe(20000);   // 新品が在庫切れ（-1）
    expect(d.get('2026-11-27')).toBe(15000);
    expect(d.get('2026-12-02')).toBe(15000);
    expect(d.has('2026-12-03')).toBe(false);
  });
});

describe('トークンの残りを見て呼ぶ', () => {
  const store = () => { let v: string | null = null; return { get: async () => v, set: async (x: string) => { v = x; } }; };
  const resp = (tokensLeft: number) => new Response(JSON.stringify({
    tokensLeft, refillRate: 20, refillIn: 3000,
    products: [{ asin: 'B000TEST01', title: 'x', csv: [[km(now - 30 * 86400), 10000]], stats: { current: [8000] } }]
  }));

  it('残りが予備より少なければ呼ばずに空を返し、補充されたらまた呼ぶ', async () => {
    vi.useFakeTimers({ now: now * 1000 });
    const f = vi.fn(async () => resp(2));
    vi.stubGlobal('fetch', f);
    const k = new KeepaAdapter('k', store(), 5, 'https://keepa.example/product');
    const o = await k.offersByJan('4901234567894');
    expect(o[0]?.price).toBe(8000);
    expect(o[0]?.past?.length).toBeGreaterThan(20);
    expect(await k.offersByJan('4901234567894')).toEqual([]); // 残り 2 < 5
    expect(f).toHaveBeenCalledTimes(1);
    vi.setSystemTime(now * 1000 + 15000); // 15 秒で 5 トークン補充
    expect((await k.offersByJan('4901234567894')).length).toBe(1);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('429（トークン切れ）なら 1 分ほど止め、その間も Yahoo! だけで価格が取れる', async () => {
    vi.useFakeTimers({ now: now * 1000, shouldAdvanceTime: true, advanceTimeDelta: 200 });
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      if (String(u).startsWith('https://api.keepa.com/')) return new Response('{"tokensLeft":-3}', { status: 429 });
      return new Response(JSON.stringify({ hits: [{ name: 'テスト', url: 'https://store.shopping.yahoo.co.jp/x/1.html', price: 9000, janCode: '4901234567894', shipping: { code: 2 } }] }));
    }));
    const tokens = store();
    const d = createShoppingDomain({
      yahooClientId: 'y', keepaApiKey: 'k', keepaTokens: tokens, keepaReserve: 5, rakutenSearchUrl: '', rakutenRankingUrl: '',
      yahooSearchUrl: 'https://y.example/search', siteUrl: 'https://oktier.hitsuki.space', shippingEstimate: 660
    });
    const a = await d.collect('4901234567894');
    expect(a.sellers.map((s) => s.seller)).toEqual(['y']);
    const b = await d.collect('4901234567894');
    expect(b.sellers.map((s) => s.seller)).toEqual(['y']);
    expect(urls.filter((u) => u.includes('keepa')).length).toBe(1); // 2 回目は Keepa を呼ばない
    expect(urls.every((u) => !u.includes('B000') )).toBe(true);
  });
});

describe('Amazon に無い JAN は 7 日（設定で変更可）呼ばない', () => {
  it('見つからなければ覚えて、次からはトークンを使わない。7 日たてばまた呼ぶ', async () => {
    vi.useFakeTimers({ now: now * 1000 });
    const f = vi.fn(async () => new Response(JSON.stringify({ tokensLeft: 500, refillRate: 20, products: [] })));
    vi.stubGlobal('fetch', f);
    const seen = new Map<string, number>();
    const misses = { checkedAt: async (j: string) => seen.get(j) ?? null, add: async (j: string, at: number) => { seen.set(j, at); } };
    const k = new KeepaAdapter('k', undefined, 5, 'https://keepa.example/product', misses);
    expect(await k.offersByJan('4900000000001')).toEqual([]);
    expect(seen.has('4900000000001')).toBe(true);
    expect(await k.offersByJan('4900000000001')).toEqual([]);
    expect(f).toHaveBeenCalledTimes(1);
    vi.setSystemTime((now + 6 * 86400) * 1000);
    await k.offersByJan('4900000000001');
    expect(f).toHaveBeenCalledTimes(1);
    vi.setSystemTime((now + 8 * 86400) * 1000);
    await k.offersByJan('4900000000001');
    expect(f).toHaveBeenCalledTimes(2);
  });
});
