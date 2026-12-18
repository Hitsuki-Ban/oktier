import { describe, expect, it } from 'vitest';
import { levelOf, japaneseOf } from '../src/domains/steam/details';
import { parseLocal, pickLang, refreshLocal, localUrl } from '../src/domains/steam/local';
import { gameTier, GAME_TIER } from '../src/domains/steam/scoring';
import { UI_JA } from '../src/i18n/ui';
import { UI_EN, UI_ZH } from '../src/i18n/ui-langs';

describe('ゲーム版の英中の名前・説明', () => {
  it('supported_languages から言語ごとの対応', () => {
    const en = 'English<strong>*</strong>, French, Japanese, Simplified Chinese<br><strong>*</strong>languages with full audio support';
    expect(levelOf(en, 'English')).toBe(2);
    expect(levelOf(en, 'Japanese')).toBe(1);
    expect(levelOf(en, 'German')).toBe(0);
    const zh = '英语<strong>*</strong>, 简体中文<strong>*</strong>, 繁体中文';
    expect(levelOf(zh, '简体中文')).toBe(2);
    expect(levelOf('英语, 繁体中文', '简体中文')).toBe(0);
    expect(japaneseOf('英語<strong>*</strong>, 日本語')).toBe(1);
    expect(japaneseOf('英語, 日本語<strong>*</strong>')).toBe(2);
  });

  it('appdetails の返事から 1 言語分。返らなければ undefined', () => {
    const r = { 10: { success: true, data: { name: '针影裁梦', short_description: '<b>一段</b>说明 &amp; 更多', supported_languages: '英语, 简体中文<strong>*</strong>' } } };
    expect(parseLocal(r, 10, 'zh-Hans')).toEqual({ n: '针影裁梦', d: '一段说明 & 更多', lv: 2 });
    expect(parseLocal({ 10: { success: false } }, 10, 'en')).toBeUndefined();
    expect(localUrl(10, 'zh-Hans')).toContain('l=schinese');
  });

  it('画面には 1 言語分だけ返す', () => {
    const raw = JSON.stringify({ v: 1, items: { 1: { en: { n: 'A', lv: 1 }, 'zh-Hans': { n: '甲', lv: 0 }, at: 1 }, 2: { at: 1, x: 1 } } });
    expect(pickLang(raw, 'zh-Hans')).toEqual({ v: 1, items: { 1: { n: '甲', lv: 0 } } });
    expect(pickLang('{壊れた', 'en')).toEqual({ v: 1, items: {} });
  });

  it('画面に出ている品を全言語ぶん取って、1 回だけ書く。途中で止まった品は入れない', async () => {
    const tiers = JSON.stringify({ items: [{ t: 'S', c: { key: 'steam:1' } }, { t: 'A', c: { key: 'steam:2' } }] });
    const calls: string[] = [];
    const puts: string[] = [];
    const r = await refreshLocal({
      tiersJson: tiers, current: null,
      fetchJson: async (url) => {
        calls.push(url);
        const id = Number(new URL(url).searchParams.get('appids'));
        if (id === 2 && url.includes('schinese')) throw new Error('429');
        return { [id]: { success: true, data: { name: `n${id}`, supported_languages: 'English' } } };
      },
      put: async (v) => { puts.push(v); },
      perRun: 5, gapMs: 0, deadline: Date.now() + 10000, nowSec: 1_800_000_000, sleep: async () => {}
    });
    expect(calls).toHaveLength(4);
    expect(r).toMatchObject({ shown: 2, fetched: 1, failed: 1 });
    expect(puts).toHaveLength(1);
    const s = JSON.parse(puts[0]);
    expect(Object.keys(s.items)).toEqual(['1']);
    expect(s.items[1].en).toEqual({ n: 'n1', lv: 1 });
  });

  it('Tier の理由はすべて画面のカタログ（game.r.*）にあり、英中の訳もある', () => {
    const vals = new Set<string>(Object.entries(UI_JA).filter(([k]) => k.startsWith('game.r.')).map(([, v]) => v));
    const c = GAME_TIER;
    const cases = [
      { launch: true }, { trust: 2, discount: 90 }, { trust: 2, discount: 0 },
      { rating: 99, reviews: 1e6, discount: 90, atRecord: true, histDays: 999 }, { rating: 99, reviews: 1e6, discount: 90, atRecord: true, histDays: 0 },
      { rating: c.aRating, reviews: c.aReviews, discount: c.aDiscount }, { rating: 10, reviews: 1, discount: 95 }, { rating: 50, reviews: 1e6, discount: 95 }, { discount: 1 }
    ];
    for (const x of cases) {
      const { reason } = gameTier({ rating: 0, reviews: 0, discount: 0, atRecord: false, histDays: 0, launch: false, ...x });
      expect(vals.has(reason), reason).toBe(true);
    }
    for (const k of Object.keys(UI_JA).filter((k) => /^game\.(r|rd)\./.test(k))) {
      expect(UI_EN[k as keyof typeof UI_EN], k).toBeTruthy();
      expect(UI_ZH[k as keyof typeof UI_ZH], k).toBeTruthy();
    }
  });
});

describe('表紙の置き場所', () => {
  it('header_image から apps/{appid}/ より後ろを取る', async () => {
    const { headerPathOf, parseDetail } = await import('../src/domains/steam/details');
    const hash = 'a'.repeat(40);
    expect(headerPathOf(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/70/header.jpg?t=1`, 70)).toBe('header.jpg');
    expect(headerPathOf(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1637320/${hash}/header_japanese.jpg?t=1`, 1637320)).toBe(`${hash}/header_japanese.jpg`);
    expect(headerPathOf(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/71/header.jpg`, 70)).toBeUndefined();
    expect(headerPathOf(`https://evil.example.com/store_item_assets/steam/apps/70/header.jpg`, 70)).toBeUndefined();
    expect(parseDetail({ 70: { success: true, data: { header_image: 'x' } } }, 70, 1).h).toBe('-');
  });
});
