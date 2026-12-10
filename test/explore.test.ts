// 探索まわり：目玉枠（Keepa Deals）、Yahoo! の 429 で止める、ジャンルの周回で検索語を進める
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShoppingDomain } from '../src/domains/shopping';
import { DEAL_QUERY, keepaImage, pickEan } from '../src/domains/shopping/adapters/keepa';
import { GENRES, YAHOO_QUERIES } from '../src/domains/shopping/genres';
import { resetUsage, usage } from '../src/domains/shopping/usage';
import { SkipError } from '../src/lib/http';

// 1 秒あける待ちを飛ばす
const slept: number[] = [];
vi.mock('../src/lib/http', async (orig) => ({ ...(await orig<typeof import('../src/lib/http')>()), sleep: async (ms: number) => { slept.push(ms); } }));

const base = { rakutenSearchUrl: '', rakutenRankingUrl: '', yahooSearchUrl: 'https://yahoo.example/search', siteUrl: '', shippingEstimate: 660 };
const yahooHit = (jan: string) => ({ name: 'テスト ' + jan, url: 'https://store.shopping.yahoo.co.jp/x/1.html', price: 9000, janCode: jan, shipping: { code: 2 } });

beforeEach(() => { resetUsage(); slept.length = 0; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('目玉枠（Keepa Deals）', () => {
  it('Deals を 1 回 POST し、まだ調べていない ASIN だけ /product で JAN を引いて候補にする', async () => {
    const calls: { url: string; body?: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const url = String(u);
      calls.push({ url, body: init?.body as string | undefined });
      if (url.startsWith('https://keepa.example/deal')) {
        return new Response(JSON.stringify({ tokensLeft: 1000, tokensConsumed: 5, refillRate: 20, deals: { dr: [{ asin: 'B0OLD00001' }, { asin: 'B0NEW00001' }, { asin: 'B0NEW00002' }, { asin: 'B0NEW00003' }] } }));
      }
      return new Response(JSON.stringify({ tokensLeft: 998, tokensConsumed: 2, refillRate: 20, products: [
        { asin: 'B0NEW00001', title: 'ノイキャン イヤホン', eanList: ['0123456789012', '4901234567894'] },
        { asin: 'B0NEW00002', title: 'JAN なし', eanList: [] }
      ] }));
    }));
    const d = createShoppingDomain({ ...base, yahooClientId: 'y', keepaApiKey: 'k', keepaUrl: 'https://keepa.example/product' });
    const r = await d.deals!(2, async (codes) => new Set(codes.filter((c) => c === 'asin:B0OLD00001')));
    expect(r.checked).toEqual(['asin:B0NEW00001', 'asin:B0NEW00002']);           // 上限 2 件
    expect(r.cands).toEqual([{ code: 'jan:4901234567894', title: 'ノイキャン イヤホン', price: 0, genreId: 'deals' }]);
    expect(calls[0].url).not.toContain('selection');
    expect(JSON.parse(calls[0].body!)).toEqual(DEAL_QUERY);
    expect(calls[1].url).toContain('asin=B0NEW00001%2CB0NEW00002');
    expect(usage.keepa).toMatchObject({ calls: 2, consumed: 7, left: 998, deals: 4, dealAsins: 2 });
  });

  it('同じ親のサイズ違いは 1 回に 1 つだけ、もう追っている親は取り込まない', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const url = String(u);
      if (url.startsWith('https://keepa.example/deal')) {
        return new Response(JSON.stringify({ tokensLeft: 1000, tokensConsumed: 5, refillRate: 20, deals: { dr: [{ asin: 'B0K1000001' }, { asin: 'B0K1000002' }, { asin: 'B0K2000001' }, { asin: 'B0SOLO0001' }, { asin: 'B0SSD00001' }] } }));
      }
      return new Response(JSON.stringify({ tokensLeft: 996, tokensConsumed: 4, refillRate: 20, products: [
        { asin: 'B0K1000001', parentAsin: 'B0P1000000', title: 'シャツ M', eanList: ['4901234567001'] },
        { asin: 'B0K1000002', parentAsin: 'B0P1000000', title: 'シャツ L', eanList: ['4901234567002'] },
        { asin: 'B0K2000001', parentAsin: 'B0P2000000', title: 'ランニングシューズ 25cm', eanList: ['4901234567003'] },
        { asin: 'B0SOLO0001', parentAsin: 'B0SOLO0001', title: '単品', eanList: ['4901234567004'] },
        { asin: 'B0SSD00001', parentAsin: 'B0PSSD0000', title: 'SSD 1TB', eanList: ['4901234567005'] }
      ] }));
    }));
    const d = createShoppingDomain({ ...base, yahooClientId: 'y', keepaApiKey: 'k', keepaUrl: 'https://keepa.example/product' });
    const asked: string[][] = [];
    const r = await d.deals!(10, async (codes) => { asked.push(codes); return new Set(codes.filter((c) => c === 'parent:B0P2000000')); });
    expect(asked[1]).toEqual(['parent:B0P1000000', 'parent:B0P2000000']);
    // 服・靴以外（SSD の容量違いなど）は親が同じでも別の品なので、そのまま
    expect(r.cands.map((c) => c.code)).toEqual(['jan:4901234567001', 'jan:4901234567004', 'jan:4901234567005']);
    expect(r.checked).toHaveLength(5); // 調べた ASIN は全部覚える（次は取り込まない）
  });

  it('知らない ASIN が足りなければ次のページへ進み、トークンの上限で止める（ページ 5・1 件 2 の見込み）', async () => {
    const pages: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const url = String(u);
      if (url.startsWith('https://keepa.example/deal')) {
        const page = JSON.parse(init!.body as string).page as number;
        pages.push(page);
        const dr = Array.from({ length: 150 }, (_, i) => ({ asin: `B0P${page}${String(i).padStart(6, '0')}` }));
        return new Response(JSON.stringify({ tokensLeft: 1000, tokensConsumed: 5, refillRate: 20, deals: { dr } }));
      }
      const asins = new URL(url).searchParams.get('asin')!.split(',');
      return new Response(JSON.stringify({ tokensLeft: 990, tokensConsumed: asins.length, refillRate: 20,
        products: asins.map((a, i) => ({ asin: a, title: a, eanList: [`49${String(i).padStart(11, '0')}`] })) }));
    }));
    const d = createShoppingDomain({ ...base, yahooClientId: 'y', keepaApiKey: 'k', keepaUrl: 'https://keepa.example/product' });
    // 1 ページ目は全部知っている。2 ページ目から 50 件。上限 120 = ページ 2 回 10 + 55 件 × 2 → 50 件で止まる
    const r = await d.deals!(50, async (codes) => new Set(codes.filter((c) => c.startsWith('asin:B0P0'))), { pages: 4, tokens: 120 });
    expect(pages).toEqual([0, 1]);
    expect(r.checked).toHaveLength(50);
    expect(r.checked[0]).toBe('asin:B0P1000000');
    // 上限が小さければ、ページ代を引いた残りで件数を減らす：30 − 10 = 20 → 10 件
    pages.length = 0;
    const r2 = await d.deals!(50, async (codes) => new Set(codes.filter((c) => c.startsWith('asin:B0P0'))), { pages: 4, tokens: 30 });
    expect(pages).toEqual([0, 1]);
    expect(r2.checked).toHaveLength(10);
  });

  it('Amazon の画像の URL を作る（無い・おかしい名前なら無し）', () => {
    expect(keepaImage({ imagesCSV: '51abc+XY.jpg,41def.jpg' })).toBe('https://m.media-amazon.com/images/I/51abc+XY.jpg');
    expect(keepaImage({ images: [{ l: '61k3Lay7JUL.jpg' }] })).toBe('https://m.media-amazon.com/images/I/61k3Lay7JUL.jpg');
    expect(keepaImage({})).toBeUndefined();
    expect(keepaImage({ imagesCSV: '../x"y.jpg' })).toBeUndefined();
  });

  it('JAN は日本の 45・49 始まりを優先する', () => {
    expect(pickEan(['0012345678905', '4512345678901'])).toBe('4512345678901');
    expect(pickEan(['0012345678905'])).toBe('0012345678905');
    expect(pickEan(['B0XXXX', '123'])).toBeUndefined();
    expect(pickEan(undefined)).toBeUndefined();
  });
});

describe('Yahoo! の 429', () => {
  it('429 は待つ時間を伸ばして試し直し、通れば続ける', async () => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => (++n === 1
      ? new Response('{"Status":429}', { status: 429 })
      : new Response(JSON.stringify({ hits: [yahooHit('4901234567894')] })))));
    const d = createShoppingDomain({ ...base, yahooClientId: 'y' });
    const col = await d.collect('4901234567894');
    expect(col.sellers.length).toBe(1);
    expect(usage.yahoo).toMatchObject({ n429: 1, backoffs: 1, stopped: false, calls: 2 });
    expect(slept).toContain(5000);
  });

  it('ジョブごとにドメインを作り直しても、Yahoo! は前の呼び出しから 1 秒あける', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"hits":[]}')));
    await createShoppingDomain({ ...base, yahooClientId: 'y' }).collect('4901234567894');
    await createShoppingDomain({ ...base, yahooClientId: 'y' }).collect('4901234567895');
    expect(slept.some((ms) => ms > 900 && ms <= 1000)).toBe(true);
  });

  it('429 が出たら、その回は Yahoo! を呼ばず、価格の取得も飛ばす（Keepa も呼ばない）', async () => {
    let n = 0;
    const f = vi.fn(async (u: string) => {
      if (String(u).startsWith('https://yahoo.example/')) {
        n++;
        return n === 1
          ? new Response(JSON.stringify({ hits: [yahooHit('4901234567894')] }))
          : new Response('{"Status":429,"Message":"The AppID is denied"}', { status: 429 }); // 2 回目以降はずっと 429
      }
      return new Response('{}');
    });
    vi.stubGlobal('fetch', f);
    const d = createShoppingDomain({ ...base, yahooClientId: 'y', keepaApiKey: 'k', keepaUrl: 'https://keepa.example/product' });
    await d.collect('4901234567894');
    await expect(d.collect('4901234567895')).rejects.toThrow(/429/);
    expect(usage.yahoo).toMatchObject({ n429: 4, backoffs: 3, stopped: true }); // 5 秒・20 秒・60 秒待って 3 回試し直した
    const before = f.mock.calls.length;
    await expect(d.collect('4901234567896')).rejects.toBeInstanceOf(SkipError);
    await expect(d.discover(GENRES[1].id, 0)).rejects.toBeInstanceOf(SkipError);
    expect(f.mock.calls.length).toBe(before); // 止めた後は 1 回も呼ばない（429 も再試行しない）
    expect(n).toBe(5);
  });

  it('1 回の呼び出し数の上限に達したら飛ばす', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ hits: [] }))));
    const d = createShoppingDomain({ ...base, yahooClientId: 'y', yahooMaxCalls: 1 });
    await d.collect('4901234567894');
    await expect(d.collect('4901234567895')).rejects.toBeInstanceOf(SkipError);
    expect(usage.yahoo.calls).toBe(1);
  });
});

describe('検索語の選び方', () => {
  it('ジャンルを回るたび（visit）に次の言葉へ進み、語の数 ÷ 2 回で全部の言葉を使う', async () => {
    const queries: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => { queries.push(new URL(String(u)).searchParams.get('query')!); return new Response('{"hits":[]}'); }));
    const d = createShoppingDomain({ ...base, yahooClientId: 'y', wordsPerGenre: 2 });
    const [id, words] = Object.entries(YAHOO_QUERIES).sort((a, b) => b[1].length - a[1].length)[0];
    for (let v = 0; v < Math.ceil(words.length / 2); v++) await d.discover(id, v);
    expect(new Set(queries)).toEqual(new Set(words));
  });
});
