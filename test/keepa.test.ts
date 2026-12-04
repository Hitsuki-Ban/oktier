import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShoppingDomain } from '../src/domains/shopping';
import { KeepaAdapter, keepaDaily } from '../src/domains/shopping/adapters/keepa';

const t = (s: string) => Math.floor(Date.parse(s) / 1000);
const km = (unix: number) => unix / 60 - 21564000; // UNIX 秒 → Keepa 分
const now = t('2026-12-03T13:00:00+09:00');

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('Keepa の履歴を日ごとの価格に', () => {
  const day = (out: ReturnType<typeof keepaDaily>) => new Map(out.map(([s, v, src]) => [new Date((s + 9 * 3600) * 1000).toISOString().slice(0, 10), [v, src ?? 0]]));
  it('変化点の間は直前の値を引き継ぎ、Amazon 本体を主に使う。今日は含めない', () => {
    const p = { csv: [
      [km(t('2026-11-01T10:00:00+09:00')), 20000, km(t('2026-11-27T00:00:00+09:00')), 15000],
      [km(t('2026-11-20T00:00:00+09:00')), 19000, km(t('2026-11-25T00:00:00+09:00')), -1]
    ] };
    const d = day(keepaDaily(p, now, 40));
    expect(d.has('2026-10-31')).toBe(false);
    expect(d.get('2026-11-01')).toEqual([20000, 0]);
    expect(d.get('2026-11-22')).toEqual([20000, 0]);   // 出品者の方が安くても本体
    expect(d.get('2026-11-27')).toEqual([15000, 0]);
    expect(d.get('2026-12-02')).toEqual([15000, 0]);
    expect(d.has('2026-12-03')).toBe(false);
  });
  it('本体が在庫切れの日の出品者価格：1.3 倍超は使わない、参考価格 1.2 倍以内か複数出品者なら裏付けあり、それ以外は裏付けなし', () => {
    const at = (s: string) => km(t(`${s}T00:00:00+09:00`));
    const p = { csv: [
      [at('2026-11-01'), 1000, at('2026-11-10'), -1],
      [at('2026-11-10'), 1500, at('2026-11-15'), 1250, at('2026-11-20'), 1100],
      null, null,
      [at('2026-11-01'), 1000],
      null, null, null, null, null, null,
      [at('2026-11-01'), 1, at('2026-11-20'), 3]
    ] };
    const d = day(keepaDaily(p, now, 40));
    expect(d.get('2026-11-05')).toEqual([1000, 0]);
    expect(d.get('2026-11-12')).toEqual([1500, 3]);  // 本体の直近 1000 の 1.3 倍超
    expect(d.get('2026-11-16')).toEqual([1250, 2]);  // 1.3 倍以内だが参考価格の 1.2 倍超・出品者 1 人
    expect(d.get('2026-11-21')).toEqual([1100, 1]);  // 参考価格の 1.2 倍以内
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

describe('Keepa をまとめて取る', () => {
  it('JAN をまとめて 1 回で取り、その後の取得では呼ばない。無かった JAN は覚える。1 件 1 トークンのまま', async () => {
    vi.useFakeTimers({ now: now * 1000 });
    const urls: string[] = [];
    const prod = (asin: string, ean: string, price: number) => ({ asin, title: asin, eanList: [ean], csv: [[km(now - 30 * 86400), price]], stats: { current: [price] } });
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ tokensLeft: 500, refillRate: 20, tokensConsumed: 3, products: [prod('B0000000B', '4900000000002', 2000), prod('B0000000A', '4900000000001', 1000)] }));
    }));
    const seen = new Map<string, number>();
    const misses = { checkedAt: async (j: string) => seen.get(j) ?? null, add: async (j: string, at: number) => { seen.set(j, at); } };
    const k = new KeepaAdapter('k', undefined, 5, 'https://keepa.example/product', misses);
    expect(await k.prefetch(['4900000000001', '4900000000002', '4900000000003'])).toBe(3);
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]).searchParams.get('code')).toBe('4900000000001,4900000000002,4900000000003');
    expect((await k.offersByJan('4900000000001'))[0]?.price).toBe(1000); // 返ってきた順ではなく EAN で結び付ける
    expect((await k.offersByJan('4900000000002'))[0]?.price).toBe(2000);
    expect(await k.offersByJan('4900000000003')).toEqual([]);
    expect(urls).toHaveLength(1);
    expect(seen.has('4900000000003')).toBe(true);
    // 使った分は消える（次は 1 件ずつ取り直す）
    await k.offersByJan('4900000000001');
    expect(urls).toHaveLength(2);
  });
  it('トークンが足りなければまとめて取らない', async () => {
    vi.useFakeTimers({ now: now * 1000 });
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const k = new KeepaAdapter('k', { get: async () => JSON.stringify({ left: 3, rate: 0, at: now * 1000 }), set: async () => {} }, 5, 'https://keepa.example/product');
    expect(await k.prefetch(['4900000000001', '4900000000002'])).toBe(0);
    expect(f).not.toHaveBeenCalled();
  });
});
