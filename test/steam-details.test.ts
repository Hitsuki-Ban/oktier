import { describe, expect, it } from 'vitest';
import { dayOf, detailUrl, dueAppids, japaneseOf, modesOf, padOf, parseDetail, parsePlaytime, playtimeUrl, plain, prune, refreshDetails, shotOf, shownAppids, type DetailStore } from '../src/domains/steam/details';

const SS = (id: number, h: string) => ({ path_thumbnail: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/ss_${h}.600x338.jpg?t=1700000000` });
const reply = (id: number, data: object) => ({ [id]: { success: true, data } });

describe('ゲームの中身（appdetails）', () => {
  it('URL は日本向け・日本語で、必要な欄だけ', () => {
    const u = new URL(detailUrl(1145360));
    expect(u.searchParams.get('cc')).toBe('JP');
    expect(u.searchParams.get('l')).toBe('japanese');
    expect(u.searchParams.get('filters')).toBe('basic,developers,categories,screenshots,movies');
  });
  it('HTML を外して文字参照を戻す', () => {
    expect(plain('A &amp; B<br>C <b>D</b> &#12354;&quot;')).toBe('A & B C D あ"');
  });
  it('日本語対応：音声つき・字幕だけ・なし', () => {
    expect(japaneseOf('英語<strong>*</strong>, 日本語<strong>*</strong>')).toBe(2);
    expect(japaneseOf('英語<strong>*</strong>, 日本語, 韓国語')).toBe(1);
    expect(japaneseOf('英語, フランス語')).toBe(0);
    expect(japaneseOf(undefined)).toBe(0);
  });
  it('遊び方：協力・対戦が分かればマルチは出さない。同じ画面も拾う', () => {
    expect(modesOf([{ id: 2 }, { id: 1 }, { id: 9 }, { id: 39 }])).toEqual(['s', 'c', 'l']);
    expect(modesOf([{ id: 1 }])).toEqual(['m']);
    expect(modesOf([{ id: 2 }, { id: 36 }, { id: 44 }])).toEqual(['s', 'v', 'l']);
    expect(modesOf(undefined)).toEqual([]);
  });
  it('画面写真は Steam の形の物だけ', () => {
    expect(shotOf(SS(10, 'abc_1').path_thumbnail, 10)).toBe('ss_abc_1');
    expect(shotOf(SS(10, 'abc').path_thumbnail, 11)).toBeUndefined();
    expect(shotOf('https://evil.example.com/store_item_assets/steam/apps/10/ss_x.600x338.jpg', 10)).toBeUndefined();
    expect(shotOf('https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/10/ss_x".600x338.jpg', 10)).toBeUndefined();
  });
  it('1 本分を組み立てる', () => {
    const g = parseDetail(reply(10, {
      short_description: '死者の国の神に背き、<b>冥界</b>を脱出せよ。',
      supported_languages: '英語<strong>*</strong>, 日本語',
      developers: ['Supergiant Games'],
      categories: [{ id: 2 }, { id: 28 }],
      screenshots: [SS(10, 'a'), SS(10, 'b'), SS(10, 'c'), SS(10, 'd'), SS(10, 'e')],
      movies: [{ id: 1 }]
    }), 10, 20000);
    expect(g).toEqual({ at: 20000, d: '死者の国の神に背き、冥界を脱出せよ。', ja: 1, m: ['s'], ss: ['ss_a', 'ss_b', 'ss_c', 'ss_d'], mv: 1, dev: 'Supergiant Games', h: '-', pad: 2 });
  });
  it('コントローラーの対応（28 完全・18 一部・無し）', () => {
    expect(padOf([{ id: 18 }, { id: 28 }])).toBe(2);
    expect(padOf([{ id: 18 }])).toBe(1);
    expect(padOf([{ id: 2 }])).toBe(0);
    expect(padOf(undefined)).toBe(0);
  });
  it('長い説明は切る', () => {
    const g = parseDetail(reply(10, { short_description: 'あ'.repeat(100) + '。' + 'い'.repeat(100) }), 10, 1);
    expect(g.d).toBe('あ'.repeat(100) + '。');
  });
  it('返らない品は x', () => {
    expect(parseDetail({ 10: { success: false } }, 10, 5)).toEqual({ at: 5, x: 1 });
    expect(parseDetail({ 10: { success: true, data: [] } }, 10, 5)).toEqual({ at: 5, x: 1 });
    expect(parseDetail(null, 10, 5)).toEqual({ at: 5, x: 1 });
  });
});

const tiers = (rows: [string, string][]) => JSON.stringify({ items: rows.map(([t, key]) => ({ t, c: { key } })) });

describe('取り直す順', () => {
  it('Tier の上から、重ねず', () => {
    expect(shownAppids(tiers([['C', 'steam:4'], ['S', 'steam:1'], ['A', 'steam:2'], ['S', 'steam:1'], ['B', 'x:9']]))).toEqual([1, 2, 4]);
  });
  it('無い物 → 古い物。返らなかった品は早めに', () => {
    const store: DetailStore = { v: 1, items: { 1: { at: 100 }, 2: { at: 80 }, 3: { at: 98, x: 1 }, 4: { at: 90 } } };
    expect(dueAppids([1, 2, 3, 4, 5], store, 104)).toEqual([5, 2, 4, 3]);
  });
  it('一覧から外れて古い物は消す', () => {
    const store: DetailStore = { v: 1, items: { 1: { at: 10 }, 2: { at: 10 }, 3: { at: 40 } } };
    expect(prune(store, [1], 40)).toBe(1);
    expect(Object.keys(store.items)).toEqual(['1', '3']);
  });
});

describe('refreshDetails', () => {
  const nowSec = 20000 * 86400;
  const base = { perRun: 10, gapMs: 0, deadline: Date.now() + 60_000, nowSec, sleep: async () => {} };
  it('取って置く。429 などが出たらそこでやめる', async () => {
    const puts: string[] = [];
    const r = await refreshDetails({
      ...base,
      tiersJson: tiers([['S', 'steam:1'], ['A', 'steam:2'], ['B', 'steam:3']]),
      current: null,
      fetchJson: async (url) => {
        if (url.includes('GetAppReviews')) return { response: { reviews: [] } };
        const id = Number(new URL(url).searchParams.get('appids'));
        if (id === 2) throw new Error('steam-details 429');
        return reply(id, { short_description: `game ${id}`, supported_languages: '日本語' });
      },
      put: async (v) => { puts.push(v); }
    });
    expect(r).toMatchObject({ shown: 3, have: 1, due: 3, fetched: 1, failed: 1, stopped: 'steam-details 429' });
    expect(JSON.parse(puts[0]).items[1]).toEqual({ at: dayOf(nowSec), d: 'game 1', ja: 1, h: '-', pad: 0, pt: -1, ptn: 0 });
  });
  it('取る物が無ければ書かない', async () => {
    const day = dayOf(nowSec);
    let put = 0;
    const r = await refreshDetails({ ...base, tiersJson: tiers([['S', 'steam:1']]), current: JSON.stringify({ v: 1, items: { 1: { at: day, h: 'header.jpg', pad: 0, pt: -1 } } }), fetchJson: async () => { throw new Error('呼ばない'); }, put: async () => { put++; } });
    expect(r).toMatchObject({ due: 0, fetched: 0, have: 1 });
    expect(put).toBe(0);
  });
  it('perRun 本まで', async () => {
    let n = 0;
    await refreshDetails({ ...base, perRun: 2, tiersJson: tiers([['S', 'steam:1'], ['S', 'steam:2'], ['S', 'steam:3']]), current: null, fetchJson: async (u) => { if (u.includes('GetAppReviews')) return { response: { reviews: [] } }; n++; return reply(Number(new URL(u).searchParams.get('appids')), {}); }, put: async () => {} });
    expect(n).toBe(2);
  });
});

describe('コントローラーの対応を持たない物', () => {
  it('1 回取り直して pad が付く。付いた物は取り直さない', async () => {
    const day = dayOf(1_800_000_000);
    const got: number[] = [];
    let saved = '';
    await refreshDetails({ tiersJson: JSON.stringify({ items: [{ t: 'S', c: { key: 'steam:1' } }, { t: 'A', c: { key: 'steam:2' } }] }), current: JSON.stringify({ v: 1, items: { 1: { at: day, h: 'header.jpg', pt: -1 }, 2: { at: day, h: 'header.jpg', pad: 1, pt: -1 } } }), fetchJson: async (u: string) => { if (u.includes('GetAppReviews')) return { response: { reviews: [] } }; const id = Number(new URL(u).searchParams.get('appids')); got.push(id); return { [id]: { success: true, data: { categories: [{ id: 18 }] } } }; }, put: async (v: string) => { saved = v; }, perRun: 10, gapMs: 0, deadline: Date.now() + 60_000, nowSec: 1_800_000_000 } as never);
    expect(got).toEqual([1]);
    expect(JSON.parse(saved).items[1].pad).toBe(1);
  });
});

describe('レビューした人の遊んだ時間', () => {
  const rv = (mins: number[]) => ({ response: { reviews: mins.map((m) => ({ author: { playtime_forever: m } })) } });
  it('中央値を時間で（10 時間未満は小数 1 桁）。0 分は数えない。20 人未満は -1', () => {
    expect(parsePlaytime(rv(Array.from({ length: 21 }, (_, i) => (i + 1) * 60)))).toEqual({ pt: 11, ptn: 21 });
    expect(parsePlaytime(rv([...Array(20).fill(90), 0, 0]))).toEqual({ pt: 1.5, ptn: 20 });
    expect(parsePlaytime(rv(Array(19).fill(600)))).toEqual({ pt: -1, ptn: 19 });
    expect(parsePlaytime(null)).toEqual({ pt: -1, ptn: 0 });
  });
  it('新しい順・Steam で買った人・100 件で取る', () => {
    const q = JSON.parse(new URL(playtimeUrl(10)).searchParams.get('input_json')!);
    expect(q).toMatchObject({ appid: 10, filter: 1, purchase_type: 0, num_per_page: 100 });
  });
  it('pt を持たない物は 1 回取り直して付ける', async () => {
    const day = dayOf(1_800_000_000);
    let saved = '';
    await refreshDetails({ tiersJson: JSON.stringify({ items: [{ t: 'S', c: { key: 'steam:1' } }] }), current: JSON.stringify({ v: 1, items: { 1: { at: day, h: 'header.jpg', pad: 0 } } }), fetchJson: async (u: string) => (u.includes('GetAppReviews') ? rv(Array(30).fill(300)) : { 1: { success: true, data: {} } }), put: async (v: string) => { saved = v; }, perRun: 10, gapMs: 0, deadline: Date.now() + 60_000, nowSec: 1_800_000_000, sleep: async () => {} } as never);
    expect(JSON.parse(saved).items[1]).toMatchObject({ pt: 5, ptn: 30 });
  });
});

describe('表紙の置き場所を持たない物', () => {
  it('新しい物の後に 1 回取り直す', async () => {
    const day = dayOf(1_800_000_000);
    const got: number[] = [];
    await refreshDetails({ tiersJson: JSON.stringify({ items: [{ t: 'S', c: { key: 'steam:1' } }, { t: 'A', c: { key: 'steam:2' } }] }), current: JSON.stringify({ v: 1, items: { 1: { at: day, pad: 0, pt: -1 }, 2: { at: day, h: 'header.jpg', pad: 0, pt: -1 } } }), fetchJson: async (u: string) => { if (u.includes('GetAppReviews')) return { response: { reviews: [] } }; const id = Number(new URL(u).searchParams.get('appids')); got.push(id); return { [id]: { success: true, data: { header_image: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg` } } }; }, put: async () => {}, perRun: 10, gapMs: 0, deadline: Date.now() + 60_000, nowSec: 1_800_000_000, log: () => {} } as never);
    expect(got).toEqual([1]);
  });
});
