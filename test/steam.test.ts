import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSearchHtml } from '../src/domains/steam/api';
import { createSteamDomain, headerOf, releasedAt, resetSteamCache, steamSaleName, steamUsage } from '../src/domains/steam';
import { SkipError } from '../src/lib/http';

// 検索の行（12/8 の probe で見た形に合わせた例）
const row = (appid: number, name: string, disc: number, fin: string, orig: string, pct: number, n: string) => `<a href="https://store.steampowered.com/app/${appid}/x/?snr=1" data-ds-appid="${appid}" data-ds-itemkey="App_${appid}" class="search_result_row ds_collapse_flag ">
<div class="search_capsule"><img src="https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/abc123/capsule_231x87.jpg?t=1" ></div>
<div class="responsive_search_name_combined"><div class="search_name ellipsis"><span class="title">${name}</span></div>
<div class="search_released responsive_secondrow">2022年11月9日</div>
<div class="search_reviewscore responsive_secondrow"><span class="search_review_summary positive" data-tooltip-html="圧倒的に好評&lt;br&gt;このゲームのユーザーレビュー ${n} 件のうち ${pct}% が好評です"></span></div>
<div class="search_price_discount_combined responsive_secondrow" data-price-final="${Number(fin.replace(/\D/g, '')) * 100}"><div class="discount_block search_discount_block" data-price-final="${Number(fin.replace(/\D/g, '')) * 100}" data-bundlediscount="0" data-discount="${disc}"><div class="discount_pct">-${disc}%</div><div class="discount_prices"><div class="discount_original_price">${orig}</div><div class="discount_final_price">${fin}</div></div></div></div></div></a>`;

describe('Steam の検索の行を読む', () => {
  it('名前・割引率・円の値段・定価・発売日・好評率・レビュー数', () => {
    const rs = parseSearchHtml(row(2070550, 'A Castle Full of Cats', 60, '¥ 188', '¥ 470', 99, '4,125') + '<a href="https://store.steampowered.com/bundle/1/x/" data-ds-bundleid="1"><span class="title">Bundle</span></a>');
    expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({ appid: 2070550, name: 'A Castle Full of Cats', discount: 60, final: 188, original: 470, released: '2022年11月9日', reviewPct: 99, reviewN: 4125, reviewDesc: '圧倒的に好評' });
  });
  it('ヘッダー画像はカプセルと同じ置き場所。発売日は JST の 0 時。セールの名前は季節だけ', () => {
    expect(headerOf(1, 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1/abc/capsule_231x87.jpg?t=2')).toBe('https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1/abc/header.jpg');
    expect(headerOf(1)).toContain('/apps/1/header.jpg');
    expect(releasedAt('2026年9月21日')).toBe(Date.parse('2026-09-21T00:00:00+09:00') / 1000);
    expect(releasedAt('近日登場')).toBeUndefined();
    expect(steamSaleName(null, Date.parse('2026-12-18T03:00:00+09:00') / 1000)).toBe('Steam 冬のセール');
  });
});

describe('Steam のドメイン', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetSteamCache(); });
  it('全ページをなめ、レビュー 100 件以上をレビュー数の多い順に。価格・評価は検索の行から（ほかは呼ばない）', async () => {
    const urls: string[] = [];
    const page = (start: number) => start === 0
      ? [row(10, 'A', 50, '¥ 500', '¥ 1,000', 90, '250'), row(20, 'B', 75, '¥ 250', '¥ 1,000', 95, '9,000'), row(30, 'C', 50, '¥ 100', '¥ 200', 80, '99')].join('')
      : row(40, 'D', 20, '¥ 800', '¥ 1,000', 70, '1,200');
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      const start = Number(new URL(String(u)).searchParams.get('start'));
      return new Response(JSON.stringify({ success: 1, total_count: 150, results_html: page(start) }));
    }));
    const cands = await createSteamDomain({ gapMs: 0 }).discover('specials');
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('cc=JP');
    expect(cands.map((c) => c.code)).toEqual(['steam:20', 'steam:40', 'steam:10']);
    // ジョブごとに Domain を作り直しても、探索で見た行を使う
    const col = await createSteamDomain({ gapMs: 0 }).collect('steam:20');
    expect(urls).toHaveLength(2);
    expect(col.sellers[0]).toMatchObject({ seller: 'steam', price: 250, listPrice: 1000, rating: 95, reviews: 9000, url: 'https://store.steampowered.com/app/20/' });
    expect(col.regular).toBe(1000);
    expect(col.image).toContain('/apps/20/abc123/header.jpg');
  });
  it('S・A になりうる品だけ待ちに積み、次の回の初め（検索の前）に確かめる。7 日以内は置いた結果を使う（Steam を呼ばない）', async () => {
    const urls: string[] = [];
    let n429 = 0;
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      if (String(u).includes('/GetAppReviews/')) {
        if (n429-- > 0) return new Response('', { status: 429 });
        const steam = JSON.parse(new URL(String(u)).searchParams.get('input_json') ?? '{}').purchase_type === 0;
        return new Response(JSON.stringify({ response: { query_summary: steam ? { total_positive: 600, total_reviews: 1000 } : { total_positive: 490, total_reviews: 500 } } }));
      }
      return new Response(JSON.stringify({ success: 1, total_count: 2, results_html: row(20, 'B', 75, '¥ 250', '¥ 1,000', 95, '9,000') + row(30, 'C', 10, '¥ 900', '¥ 1,000', 60, '300') }));
    }));
    let saved: Record<string, number[]> = {};
    const trustStore = { load: async () => structuredClone(saved) as never, save: async (m: Record<string, number[]>) => { saved = structuredClone(m); } };
    // 1 回目：Steam のレビュー集計は呼ばず、対象（20）だけ待ちに積む
    const b = await createSteamDomain({ gapMs: 0, trustStore }).collect('steam:20');
    const c = await createSteamDomain({ gapMs: 0, trustStore }).collect('steam:30');
    expect(b.game).toMatchObject({ trust: 0, reviewWord: '圧倒的に好評' });
    expect(c.game?.trust).toBe(0);
    expect(urls.filter((u) => u.includes('/GetAppReviews/'))).toHaveLength(0);
    expect(saved['20']?.[2]).toBe(1);
    expect(saved['30']).toBeUndefined();
    // 2 回目：検索の前に待ちを確かめる（1 度 429 でも待ってやり直す）。価格はそのまま取れる
    resetSteamCache(); urls.length = 0; n429 = 1;
    const b2 = await createSteamDomain({ gapMs: 0, backoffMs: 0, trustStore }).collect('steam:20');
    expect(b2.game?.trust).toBe(2);
    expect(b2.sellers[0]?.price).toBe(250);
    const first = urls.findIndex((u) => u.includes('/search/'));
    expect(urls.slice(0, first).filter((u) => u.includes('/GetAppReviews/'))).toHaveLength(3);
    expect(saved['20']).toHaveLength(2);
    expect(saved['20']?.[0]).toBe(2);
    // 3 回目：置いた結果を読むだけ
    resetSteamCache(); urls.length = 0;
    const b3 = await createSteamDomain({ gapMs: 0, trustStore }).collect('steam:20');
    expect(b3.game?.trust).toBe(2);
    expect(urls.filter((u) => u.includes('/GetAppReviews/'))).toHaveLength(0);
  });
  it('待ちは、いま一覧で上の Tier の品から確かめる（同じ順なら古い順）', async () => {
    const asked: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      if (String(u).includes('/GetAppReviews/')) {
        const j = JSON.parse(new URL(String(u)).searchParams.get('input_json') ?? '{}');
        if (j.purchase_type === 0) asked.push(Number(j.appid ?? new URL(String(u)).searchParams.get('appid')));
        return new Response(JSON.stringify({ response: { query_summary: { total_positive: 90, total_reviews: 100 } } }));
      }
      return new Response(JSON.stringify({ success: 1, total_count: 1, results_html: row(20, 'B', 75, '¥ 250', '¥ 1,000', 95, '9,000') }));
    }));
    const trustStore = {
      load: async () => ({ 1: [0, 5, 1], 2: [0, 1, 1], 3: [0, 9, 1], 4: [0, 2, 1] }) as never,
      save: async () => {},
      rank: async () => new Map([['3', 0], ['4', 1]])
    };
    await createSteamDomain({ gapMs: 0, trustStore, trustPerRun: 3 }).collect('steam:20');
    expect(asked).toEqual([3, 4, 2]);
  });
  it('確かめが 2 度 429 なら、この回の確かめを止めて検索・価格は続ける', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => String(u).includes('/GetAppReviews/')
      ? new Response('', { status: 429 })
      : new Response(JSON.stringify({ success: 1, total_count: 1, results_html: row(20, 'B', 75, '¥ 250', '¥ 1,000', 95, '9,000') }))));
    const trustStore = { load: async () => ({ 20: [0, 0, 1], 21: [0, 0, 1] }) as never, save: async () => {} };
    const f0 = steamUsage.trustFailed;
    const e = await createSteamDomain({ gapMs: 0, backoffMs: 0, trustStore }).collect('steam:20');
    expect(e.sellers[0]?.price).toBe(250);
    expect(e.game?.trust).toBe(0);
    expect(steamUsage.trustFailed - f0).toBe(1);
  });
  it('確かめの返事が JSON でない（ストアのトップに飛ばされた HTML など）ときも、止めて検索・価格は続ける', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => String(u).includes('/GetAppReviews/')
      ? new Response('<html>Welcome to Steam</html>', { status: 200 })
      : new Response(JSON.stringify({ success: 1, total_count: 1, results_html: row(20, 'B', 75, '¥ 250', '¥ 1,000', 95, '9,000') }))));
    const trustStore = { load: async () => ({ 20: [0, 0, 1] }) as never, save: async () => {} };
    const logs: string[] = [];
    const e = await createSteamDomain({ gapMs: 0, backoffMs: 0, trustStore, log: (m: string) => logs.push(m) }).collect('steam:20');
    expect(e.sellers[0]?.price).toBe(250);
    expect(logs.some((m) => m.includes('JSON でない返事'))).toBe(true);
  });
  it('取り直しが探索より先に来ても、検索を 1 回だけなめて使う（個別 API は呼ばない）。レビューが少ない品の行も使う', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ success: 1, total_count: 2, results_html: row(10, 'A', 50, '¥ 500', '¥ 1,000', 90, '250') + row(30, 'C', 50, '¥ 100', '¥ 200', 80, '99') }));
    }));
    const [a, c] = await Promise.all([createSteamDomain({ gapMs: 0 }).collect('steam:10'), createSteamDomain({ gapMs: 0 }).collect('steam:30')]);
    expect(a.sellers[0].price).toBe(500);
    expect(c.sellers[0].price).toBe(100);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('search/results');
  });
  it('検索に出てこなかった品は appdetails（円は 100 倍）と GetAppReviews で取る', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      if (String(u).includes('appdetails')) return new Response(JSON.stringify({ 99: { success: true, data: { price_overview: { currency: 'JPY', initial: 198000, final: 198000, discount_percent: 0 } } } }));
      expect(String(u)).toContain('api.steampowered.com/IUserReviewsService/GetAppReviews/v1/');
      expect(JSON.parse(new URL(String(u)).searchParams.get('input_json') ?? '{}')).toMatchObject({ appid: 99, purchase_type: 1, num_per_page: 1, day_range: 0 });
      return new Response(JSON.stringify({ response: { query_summary: { total_positive: 900, total_negative: 100, total_reviews: 1000 } } }));
    }));
    const col = await createSteamDomain({ gapMs: 0 }).collect('steam:99');
    expect(col.sellers[0]).toMatchObject({ price: 1980, listPrice: 1980, rating: 90, reviews: 1000 });
  });
});

describe('Steam の検索で 429 が返ったとき', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetSteamCache(); });
  it('待ってから同じページを取り直す。待ちの上限を超えたら、読めた分で続ける', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      calls++;
      const start = Number(new URL(String(u)).searchParams.get('start'));
      if (start === 100 && calls === 2) return new Response('<html>error</html>', { status: 429 });
      if (start === 200) return new Response('<html>error</html>', { status: 429 });
      return new Response(JSON.stringify({ total_count: 300, results_html: row(start + 1, `G${start}`, 50, '¥ 500', '¥ 1,000', 90, '500') }));
    }));
    const logs: string[] = [];
    const d = createSteamDomain({ gapMs: 0, backoffMs: 1, maxWaitMs: 10, log: (s) => logs.push(s) });
    const cands = await d.discover('specials');
    expect(cands.map((c) => c.code).sort()).toEqual(['steam:1', 'steam:101']);
    expect(logs.at(-1)).toContain('読めた 2 行で続ける');
  });
});

describe('Steam の個別取得で JSON が返らないとき', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetSteamCache(); });
  it('HTML のエラーページなら、その品を飛ばして次の回に回す（失敗と数えない）。上限を超えた品も次の回に', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!DOCTYPE html><html>error</html>', { status: 200 })));
    const d = createSteamDomain({ gapMs: 0, fallbackPerRun: 1 });
    await expect(d.collect('steam:1')).rejects.toBeInstanceOf(SkipError);
    await expect(d.collect('steam:2')).rejects.toThrow('個別取得の上限');
  });
});

describe('roundReviews', () => {
  it('画面の細かさに丸める', async () => {
    const { roundReviews } = await import('../src/domains/steam');
    expect([undefined, 57, 345, 999, 1234, 56789, 123456].map(roundReviews)).toEqual([undefined, 57, 350, 1000, 1200, 57000, 120000]);
  });
});

describe('headerOf', () => {
  it('配信元のホストが変わっても同じ URL', async () => {
    const { headerOf } = await import('../src/domains/steam');
    const a = headerOf(20, 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/20/abc123/capsule_sm_120.jpg?t=1');
    const b = headerOf(20, 'https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/20/abc123/capsule_sm_120.jpg?t=2');
    expect(a).toBe('https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/20/abc123/header.jpg');
    expect(b).toBe(a);
    expect(headerOf(7)).toBe('https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/7/header.jpg');
  });
});

describe('セールが終わった品（検索に無い品）', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetSteamCache(); });
  it('検索を最後のページまでなめた回は、検索に無い品を gone にする（個別 API は呼ばない）', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ success: 1, total_count: 1, results_html: row(10, 'A', 50, '¥ 500', '¥ 1,000', 90, '250') }));
    }));
    const col = await createSteamDomain({ gapMs: 0 }).collect('steam:99');
    expect(col).toMatchObject({ sellers: [], gone: true });
    expect(urls.every((u) => u.includes('search/results'))).toBe(true);
  });
  it('429 で検索を諦めた回は外さず、個別 API で取る', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const s = String(u);
      if (s.includes('search/results')) {
        const start = Number(new URL(s).searchParams.get('start'));
        return start === 0
          ? new Response(JSON.stringify({ success: 1, total_count: 200, results_html: row(10, 'A', 50, '¥ 500', '¥ 1,000', 90, '250') }))
          : new Response('<html>error</html>', { status: 429 });
      }
      if (s.includes('appdetails')) return new Response(JSON.stringify({ 99: { success: true, data: { price_overview: { currency: 'JPY', initial: 100000, final: 100000, discount_percent: 0 } } } }));
      return new Response(JSON.stringify({ response: { query_summary: { total_positive: 90, total_negative: 10, total_reviews: 100 } } }));
    }));
    const col = await createSteamDomain({ gapMs: 0, backoffMs: 1, maxWaitMs: 1 }).collect('steam:99');
    expect(col.gone).toBeUndefined();
    expect(col.sellers[0].price).toBe(1000);
  });
});
