import { describe, expect, it } from 'vitest';
import { EPIC_URL, normTitle, steamInfoUrl, parseEpic, refreshEpic, steamMatch, steamSearchUrl, tiersTitles, wideImageOf, type EpicStore } from '../src/domains/steam/epic';

// 2026-12-18 に読んだ返事の形（ホリデーセールの日替わり：今無料 1 本・次は謎のゲーム・終わった物 1 本）
const T = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const free = (s: string, e: string) => [{ promotionalOffers: [{ startDate: s, endDate: e, discountSetting: { discountType: 'PERCENTAGE', discountPercentage: 0 } }] }];
const EL = (o: object) => ({ price: { totalPrice: { discountPrice: 0, originalPrice: 4400 } }, ...o });
const reply = {
  data: { Catalog: { searchStore: { elements: [
    EL({ title: 'My Time at Sandrock', productSlug: 'my-time-at-sandrock', offerMappings: [{ pageSlug: 'my-time-at-sandrock', pageType: 'productHome' }],
      promotions: { promotionalOffers: free('2026-12-17T16:00:00.000Z', '2026-12-18T16:00:00.000Z'), upcomingPromotionalOffers: [] } }),
    EL({ title: 'Mystery Game 3 - Holiday Sale 2026', productSlug: '[]', offerMappings: [],
      promotions: { promotionalOffers: [], upcomingPromotionalOffers: free('2026-12-18T16:00:00.000Z', '2026-12-19T16:00:00.000Z') } }),
    EL({ title: 'Skull and Bones Deluxe Edition', productSlug: 'skull-and-bones', promotions: { promotionalOffers: [], upcomingPromotionalOffers: [] } }),
    // 半額（無料ではない）は出さない
    EL({ title: 'Half Off', productSlug: 'half-off', price: { totalPrice: { discountPrice: 2200 } },
      promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: '2026-12-17T00:00:00.000Z', endDate: '2026-12-25T00:00:00.000Z', discountSetting: { discountPercentage: 50 } }] }] } }),
    // 変なページ名はリンクにしない
    EL({ title: 'Odd', productSlug: 'javascript:alert(1)', promotions: { promotionalOffers: free('2026-12-17T16:00:00.000Z', '2026-12-18T16:00:00.000Z') } })
  ] } } }
};
const NOW = T('2026-12-18T03:20:00Z');

describe('Epic の無料配布', () => {
  it('URL は日本向け', () => {
    const u = new URL(EPIC_URL);
    expect(u.searchParams.get('country')).toBe('JP');
    expect(u.searchParams.get('locale')).toBe('ja');
  });
  it('今無料と次に無料を分ける。謎のゲームはリンクしない。無料でない・期間外は出さない', () => {
    const r = parseEpic(reply, NOW);
    expect(r.now).toEqual([
      { t: 'My Time at Sandrock', p: 'my-time-at-sandrock', s: T('2026-12-17T16:00:00Z'), e: T('2026-12-18T16:00:00Z') },
      { t: 'Odd', s: T('2026-12-17T16:00:00Z'), e: T('2026-12-18T16:00:00Z') }
    ]);
    expect(r.next).toEqual([{ t: 'Mystery Game 3 - Holiday Sale 2026', my: 1, s: T('2026-12-18T16:00:00Z'), e: T('2026-12-19T16:00:00Z') }]);
  });
  it('日本時間では 12/18 1:00 から 12/19 1:00 まで', () => {
    const [x] = parseEpic(reply, NOW).now;
    const jst = (s: number) => new Intl.DateTimeFormat('ja', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric' }).format(s * 1000);
    expect(jst(x.s)).toBe('12/18 1時');
    expect(jst(x.e)).toBe('12/19 1時');
  });
  it('形が違えば投げる（画面は前の値のまま、時刻で隠れる）', () => {
    expect(() => parseEpic({ errors: [] }, NOW)).toThrow();
  });
  it('名前合わせ：記号・大小・™ を無視', () => {
    expect(normTitle('My Time at Sandrock™')).toBe(normTitle('MY TIME AT SANDROCK'));
    expect(normTitle('Hades II')).not.toBe(normTitle('Hades'));
    expect(steamMatch({ items: [{ id: 1, name: 'My Time at Sandrock Soundtrack' }, { id: 1084600, type: 'app', name: 'My Time at Sandrock' }] }, 'My Time at Sandrock')).toBe(1084600);
    expect(steamMatch({ items: [{ id: 1, name: 'Other' }] }, 'My Time at Sandrock')).toBe(0);
    expect(tiersTitles(JSON.stringify({ items: [{ c: { key: 'steam:1084600', n: 'My Time at Sandrock' } }, { c: { key: 'yahoo:x', n: 'Z' } }] })).get(normTitle('My Time at Sandrock'))).toBe(1084600);
  });
  it('一覧にあれば検索しない。無ければ 1 回検索して覚える。変わらなければ書かない', async () => {
    const calls: string[] = [];
    const puts: string[] = [];
    const fetchJson = async (url: string) => {
      calls.push(url);
      if (url === EPIC_URL) return reply;
      if (url === steamSearchUrl('Odd')) return { items: [] };
      if (url === steamInfoUrl(1084600, 'japanese')) return { 1084600: { success: true, data: { short_description: '砂漠の町で<b>工房</b>を営む', genres: [{ description: 'RPG' }, { description: 'シミュレーション' }], developers: ['Pathea Games'] } } };
      if (url.startsWith('https://store.steampowered.com/api/appdetails')) return { 1084600: { success: false } };
      throw new Error('unexpected');
    };
    const tiersJson = JSON.stringify({ items: [{ t: 'A', c: { key: 'steam:1084600', n: 'My Time at Sandrock' } }] });
    const r1 = await refreshEpic({ current: null, tiersJson, fetchJson, put: async (v) => { puts.push(v); }, nowSec: NOW });
    expect(r1).toMatchObject({ now: 2, next: 1, steam: 1, searched: 1, wrote: true });
    const st = JSON.parse(puts[0]) as EpicStore;
    expect(st.now[0].sa).toBe(1084600);
    expect(st.now[0].st).toEqual({ dev: 'Pathea Games', ja: { d: '砂漠の町で 工房 を営む', g: ['RPG', 'シミュレーション'] } });
    expect(st.sm?.[normTitle('Odd')]).toBe(0);
    calls.length = 0;
    const r2 = await refreshEpic({ current: puts[0], tiersJson, fetchJson, put: async (v) => { puts.push(v); }, nowSec: NOW + 60 });
    expect(r2).toMatchObject({ searched: 0, wrote: false });
    expect(calls).toEqual([EPIC_URL]);
    expect(puts.length).toBe(1);
  });
  it('バナーの材料：横長の画像（Epic の置き場だけ・縮めて読む）、紹介、販売元。謎のゲームは出さない', () => {
    const r = parseEpic({ data: { Catalog: { searchStore: { elements: [
      EL({ title: 'Graveyard Keeper', productSlug: 'graveyard-keeper', description: '中世の<b>墓守</b>として\n墓地を切り盛り', seller: { name: 'tinyBuild' },
        keyImages: [{ type: 'Thumbnail', url: 'https://cdn1.epicgames.com/a/thumb.jpg' }, { type: 'OfferImageWide', url: 'https://cdn1.epicgames.com/a/wide.jpg?x=1' }],
        promotions: { promotionalOffers: free('2026-12-17T16:00:00.000Z', '2026-12-18T16:00:00.000Z') } }),
      EL({ title: 'Mystery Game 4', productSlug: '[]', description: 'Mystery Game 4', keyImages: [{ type: 'OfferImageWide', url: 'https://cdn1.epicgames.com/m.jpg' }],
        promotions: { promotionalOffers: [], upcomingPromotionalOffers: free('2026-12-18T16:00:00.000Z', '2026-12-19T16:00:00.000Z') } })
    ] } } } }, NOW);
    expect(r.now[0]).toMatchObject({ t: 'Graveyard Keeper', d: '中世の 墓守 として 墓地を切り盛り', dev: 'tinyBuild' });
    expect(r.now[0].img).toBe('https://cdn1.epicgames.com/a/wide.jpg?h=360&w=640&resize=1&quality=medium');
    expect(parseEpic({ data: { Catalog: { searchStore: { elements: [EL({ title: 'X', productSlug: 'x', seller: { name: 'Epic Dev Test Account' }, promotions: { promotionalOffers: free('2026-12-17T16:00:00.000Z', '2026-12-18T16:00:00.000Z') } })] } } } }, NOW).now[0].dev).toBeUndefined();
    expect(r.next[0]).toEqual({ t: 'Mystery Game 4', my: 1, s: T('2026-12-18T16:00:00Z'), e: T('2026-12-19T16:00:00Z') });
    expect(wideImageOf([{ type: 'OfferImageWide', url: 'https://evil.example.com/x.jpg' }])).toBeUndefined();
    expect(wideImageOf([{ type: 'OfferImageWide', url: 'http://cdn1.epicgames.com/x.jpg' }])).toBeUndefined();
    expect(wideImageOf([{ type: 'Thumbnail', url: 'https://cdn1.epicgames.com/x.jpg' }])).toBeUndefined();
  });
});
