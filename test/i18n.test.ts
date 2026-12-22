import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { KINDS } from '../src/ai';
import {
  DEFAULT_SCORING, RESALE_REASON, REC_ALL_DAYS, WEAK_REASON, computeMetrics, reasonOf, recLabel, shortReason, trendOf,
  type Metrics, type Series, type Tier
} from '../src/engine/scoring';
import { buildTiers, makeCard, type BuildRow } from '../src/engine/tiers';
import { addCodes } from '../src/i18n/tiers';
import { GENRES } from '../src/domains/shopping/genres';
import { resolve, normalize } from '../src/i18n/locale';
import { yen, num, date } from '../src/i18n/format';
import { JA, t, rankText } from '../src/i18n/ja';
import {
  KIND_CODES, KIND_BY_CODE, GENRE_IDS, GENRE_NAMES, kindCode, genreId, reasonCode, shortCode, trendCode, recCode, rankCode, type Code
} from '../src/i18n/codes';
// @ts-expect-error 素の JS（フロント）
import { KIND_CAT } from '../public/cats.js';

/** コード → 日本語（カタログ）。逆引きの結果から元の言葉を作り直す */
const text = (prefix: string, c: Code | undefined) =>
  c === undefined ? undefined : typeof c === 'string' ? t(`${prefix}.${c}`) : t(`${prefix}.${c[0]}`, c[1]);
const round = (prefix: string, back: (s: string) => Code | undefined, s: string) => expect(text(prefix, back(s)), s).toBe(s);

describe('言語の決め方', () => {
  it('?lang= → 保存 → 端末の言語の順。対応していなければ日本語', () => {
    expect(resolve(null, null, ['en-US', 'ja'])).toBe('en');
    expect(resolve(null, null, ['fr-FR', 'de'])).toBe('ja');
    expect(resolve(null, null, ['zh-TW'])).toBe('zh-Hans');
    expect(resolve('en', 'ja', [], ['ja', 'en'])).toBe('en');
    expect(resolve(null, 'en', ['ja'], ['ja', 'en'])).toBe('en');
    expect(resolve(null, null, ['fr', 'zh-TW', 'en'], ['ja', 'en', 'zh-Hans'])).toBe('zh-Hans');
    expect(resolve('xx', 'yy', ['fr'])).toBe('ja');
  });
  it('言語タグの寄せ方', () => {
    expect(normalize('ja-JP')).toBe('ja');
    expect(normalize('en-GB')).toBe('en');
    for (const z of ['zh', 'zh-CN', 'zh-SG', 'zh-Hans', 'zh-TW', 'zh-HK', 'zh-Hant-TW']) expect(normalize(z), z).toBe('zh-Hans');
    expect(normalize('fr')).toBeUndefined();
  });
});

describe('数・値段・日付', () => {
  it('円は半角の ¥ とカンマ（Intl の通貨は全角 ￥ になるので使わない）', () => {
    expect(yen(1234)).toBe('¥1,234');
    expect(yen(1234.6)).toBe('¥1,235');
    expect(num(1234567, 'ja')).toBe('1,234,567');
  });
  it('日付は日本時間', () => {
    // 2026-12-04 15:30 UTC は日本時間で 12/5
    expect(date(Date.UTC(2026, 11, 4, 15, 30), 'ja', { month: 'numeric', day: 'numeric' })).toBe('12/5');
  });
});

describe('種類・ジャンルのコード', () => {
  it('72 種類すべてにコードがあり、重ならない', () => {
    expect(KINDS.length).toBe(72);
    for (const k of KINDS) expect(KIND_CODES[k], k).toMatch(/^[a-z][a-z_]*$/);
    expect(new Set(Object.values(KIND_CODES)).size).toBe(KINDS.length);
    for (const k of KINDS) expect(KIND_BY_CODE[kindCode(k)!]).toBe(k);
    for (const k of KINDS) expect(t(`kind.${kindCode(k)}`)).toBe(k);
  });
  it('public/cats.js の分類と食い違わない（分類のある種類はすべてコードがある。知らない種類は無い）', () => {
    for (const k of Object.keys(KIND_CAT)) expect(KIND_CODES[k as (typeof KINDS)[number]], k).toBeTruthy();
    for (const k of KINDS) if (k !== 'その他') expect(KIND_CAT[k], k).toBeTruthy();
  });
  it('探索のジャンル名はすべて楽天の大ジャンル ID になり、ID から名前に戻る', () => {
    for (const g of GENRES.filter((g) => !g.broad)) {
      expect(genreId(g.name)).toBe(g.id);
      expect(GENRE_NAMES[g.id]).toBe(g.name);
      expect(t(`genre.${g.id}`)).toBe(g.name);
    }
    expect(genreId('CD')).toBe('101240');
    expect(genreId('その他')).toBeUndefined();
    expect(Object.values(GENRE_IDS).every((id) => GENRE_NAMES[id])).toBe(true);
  });
  it('順位は [ジャンル ID, 順位]。カタログで元の言葉に戻る', () => {
    expect(rankCode('家電 12位')).toEqual(['562637', 12]);
    expect(rankCode('AV・カメラ 3位')).toEqual(['211742', 3]);
    expect(rankText('562637', 12)).toBe('家電 12位');
    expect(rankCode('その他 5位')).toBeUndefined();
    expect(rankCode('家電')).toBeUndefined();
  });
});

// reasonOf の全部の分岐（cfg の足切りに合わせた値で作る）
const c = DEFAULT_SCORING.tier;
const base = { trap: null, Q: 70, D: 80, usualSrc: 'history', real: 0.3, P: 70, trend: '横ばい', rec: undefined } as const;
const M = (o: Partial<Record<keyof typeof base, unknown>>) => ({ ...base, ...o }) as unknown as Metrics;
const REASONS: [string, Metrics, Series, Tier, number][] = [
  ['trap_hike', M({ trap: { kind: 'hike', weeks: 3 } }), null, 'T', 500],
  ['trap_list', M({ trap: { kind: 'list', weeks: 0 } }), null, 'T', 500],
  ['weak_quality', M({ Q: c.minQ - 1 }), null, 'B', 500],
  ['old_lowest', M({ D: c.SminD }), 'old', 'A', 500],
  ['old_cheap', M({ D: c.SminD - 1 }), 'old', 'B', 500],
  ['near_usual', M({ D: c.minD - 1 }), null, 'C', 500],
  ['market_far', M({ usualSrc: 'market', real: DEFAULT_SCORING.marketOnlyMaxReal + 0.01 }), null, 'C', 500],
  ['market_clear', M({ usualSrc: 'market' }), null, 'A', 500],
  ['market_slight', M({ usualSrc: 'market' }), null, 'B', 500],
  ['niche_real', M({ Q: 60 }), null, 'A', 50],
  ['small_classic', M({ D: 59 }), null, 'A', 500],
  ['new_real', M({}), 'new', 'A', 500],
  ['lowest_ever', M({ trend: '最安値を更新' }), null, 'S', 500],
  ['lowest_ever', M({ rec: { first: true, since: 200 } }), null, 'S', 500],
  ['popular_real', M({ P: 60 }), null, 'S', 500],
  ['real', M({ P: 59 }), null, 'A', 500]
];

describe('理由のコード（scoring.ts の言葉と一字一句同じ）', () => {
  it('reasonOf の全分岐がコードになり、カタログで元に戻る。短い理由も同じ', () => {
    for (const [code, m, ser, tier, reviews] of REASONS) {
      const why = reasonOf(m, ser, tier, reviews);
      const rc = reasonCode(why);
      expect(typeof rc === 'string' ? rc : rc?.[0], why).toBe(code);
      round('reason', reasonCode, why);
      const w = shortReason(why);
      const sc = shortCode(w);
      expect(typeof sc === 'string' ? sc : sc?.[0], w).toBe(code);
      round('short', shortCode, w);
    }
    expect(reasonCode('セール直前の3週間だけ値上げしてから値下げ')).toEqual(['trap_hike', { weeks: 3 }]);
  });
  it('finalize の決まった理由（WEAK_REASON・RESALE_REASON・サービス・付属品）', () => {
    const fixed: [string, string][] = [
      ['weak', WEAK_REASON], ['resale', RESALE_REASON],
      ['virtual', 'サービス・チャージ類（物の値下げではない）'], ['accessory', '特定の製品向けの付属品']
    ];
    for (const [code, why] of fixed) {
      expect(reasonCode(why)).toBe(code);
      expect(shortCode(shortReason(why))).toBe(code);
      round('reason', reasonCode, why);
      round('short', shortCode, shortReason(why));
    }
  });
  it('カタログの reason.* と short.* は同じ並び。short はすべて shortReason(reason) と同じ', () => {
    const keys = (p: string) => Object.keys(JA).filter((k) => k.startsWith(p + '.')).map((k) => k.slice(p.length + 1));
    expect(keys('short')).toEqual(keys('reason'));
    for (const k of keys('reason')) {
      const p: Record<string, number> = k === 'trap_hike' ? { weeks: 2 } : {};
      expect(t(`short.${k}`, p), k).toBe(shortReason(t(`reason.${k}`, p)!));
    }
  });
  it('知らない言葉は undefined', () => {
    expect(reasonCode('なにか新しい理由')).toBeUndefined();
    expect(shortCode('')).toBeUndefined();
    expect(trendCode(undefined)).toBeUndefined();
  });
});

describe('値動き・最安の記録のコード', () => {
  it('trendOf の全分岐', () => {
    const d = (n: number, p: number): [number, number][] => Array.from({ length: n }, (_, i) => [100 - n + i, p]);
    const cases: [string, string][] = [
      ['hike', trendOf(d(10, 100), 100, 90, { kind: 'hike', weeks: 1 })],
      ['start', trendOf(d(2, 100), 100, 90, null)],
      ['new_low', trendOf(d(10, 100), 100, 90, null)],
      ['plunge', trendOf([...d(10, 100), [95, 50]], 100, 80, null)],
      ['gradual', trendOf([[70, 100], [71, 100], [72, 100], [98, 90]], 100, 90, null)],
      ['flat', trendOf([[70, 100], [71, 100], [72, 100], [98, 100]], 100, 100, null)]
    ];
    for (const [code, s] of cases) { expect(trendCode(s), s).toBe(code); round('trend', trendCode, s); }
  });
  it('recLabel の全分岐', () => {
    const cases: [string | [string, Record<string, number>], string][] = [
      ['all', recLabel({ first: true, since: REC_ALL_DAYS } as never)!],
      ['90', recLabel({ first: true, since: 90 } as never)!],
      ['first', recLabel({ first: true, since: 30 } as never)!],
      ['90', recLabel({ since: 120 } as never)!],
      [['days', { days: 46 }], recLabel({ since: 46 } as never)!]
    ];
    for (const [code, s] of cases) { expect(recCode(s), s).toEqual(code); round('rec', recCode, s); }
  });
});

describe('本番の tiers（test/fixtures）', () => {
  const fx = JSON.parse(readFileSync('test/fixtures/tiers-prod-2026-12-04.json', 'utf8')) as {
    items: { t: string; why: string; w: string; kind?: string; c: { g?: string; tr?: string; rec?: string; rk?: string } }[];
  };
  it('全品の why・w・tr・rec・rk が、コード＋日本語カタログで一字一句戻る（戻らない言葉があれば失敗）', () => {
    expect(fx.items.length).toBeGreaterThan(500);
    const miss: string[] = [];
    const check = (prefix: string, back: (s: string) => Code | undefined, s: string | undefined) => {
      if (s === undefined) return;
      if (text(prefix, back(s)) !== s) miss.push(`${prefix}: ${s}`);
    };
    for (const x of fx.items) {
      check('reason', reasonCode, x.why);
      check('short', shortCode, x.w);
      check('trend', trendCode, x.c.tr);
      check('rec', recCode, x.c.rec);
      if (x.c.rk) { const r = rankCode(x.c.rk); if (!r || rankText(...r) !== x.c.rk) miss.push(`rank: ${x.c.rk}`); }
    }
    expect(miss).toEqual([]);
  });
  it('種類は 72 語のものだけコードになる（v2 より前の AI が付けた自由な種類は c.kc を出さない）', () => {
    const kinds = fx.items.filter((x) => x.kind).map((x) => x.kind!);
    for (const k of kinds) expect(!!kindCode(k), k).toBe((KINDS as readonly string[]).includes(k));
    // 2026-12-04 の本番では 318 品のうち 18 品が古い自由な種類
    expect(kinds.filter((k) => !kindCode(k)).length).toBeLessThan(kinds.length * 0.1);
  });
});

describe('buildTiers がコードを足す（日本語の欄はそのまま）', () => {
  it('wc・wsc・c.tc・c.rcd・c.kc・c.gid・c.rk2', () => {
    const today = 3000;
    const w = { baseline: [today - 90, today - 28] as const, pre: [today - 28, today] as const };
    const hist: [number, number][] = Array.from({ length: 120 }, (_, i) => [today - 120 + i, 10000]);
    const m = computeMetrics({ hist: [...hist, [today, 5000]], today, now: 5000, nowBody: 5000, rating: 4.6, reviews: 3000, windows: w });
    const sellers = [{ seller: 's1', label: 'ストアA', price: 5000, points: 0, ship: 0, shipKnown: true, url: 'https://example.com/1', offersN: 1 }];
    const card = makeCard({ id: 1, key: 'k1', title: '掃除機 "X"', rootGenre: '家電', firstSeen: 0, now: today * 86400, reviews: 3000, rating: 4.6, rank: 12, sellers, hist, m });
    const ai = JSON.stringify({ specs: { kind: 'テレビ' }, kind: '掃除機', name: 'X' });
    const row: BuildRow = { id: 1, genre: '家電', metrics: JSON.stringify(m), card: JSON.stringify(card), ai, ser: null, reviews: 3000, votes: 0, shops: 2 };
    const it0 = JSON.parse(buildTiers([row], null, 0, { codes: addCodes })).items[0];
    expect(text('reason', it0.wc)).toBe(it0.why);
    expect(text('short', it0.wsc)).toBe(it0.w);
    expect(text('trend', it0.c.tc)).toBe(it0.c.tr);
    expect(text('rec', it0.c.rcd)).toBe(it0.c.rec);
    expect(it0.c.kc).toBe('vacuum');
    expect(it0.c.gid).toBe('562637');
    expect(it0.c.rk2).toEqual(['562637', 12]);
    expect(it0.c.rk).toBe('家電 12位');
    expect(it0.c.n).toBe('掃除機 "X"');
  });
  it('コードにできない言葉（ドメインが別の言い回しを使う・楽天に無いジャンル）は欄ごと出さない', () => {
    const today = 3000;
    const w = { baseline: [today - 90, today - 28] as const, pre: [today - 28, today] as const };
    const m = computeMetrics({ hist: [[today, 100]], today, now: 100, nowBody: 100, reviews: 0, windows: w });
    const card = makeCard({ id: 2, key: 'k2', title: 'x', rootGenre: 'その他', firstSeen: 0, now: today * 86400, reviews: 0, sellers: [], hist: [[today, 100]], m });
    const it0 = JSON.parse(buildTiers([{ id: 2, genre: 'その他', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: null, ser: null, reviews: 0, votes: 0 }], null, 0, { codes: addCodes })).items[0];
    expect(it0.c.gid).toBeUndefined();
    expect(it0.c.kc).toBeUndefined();
    expect('rk2' in it0.c).toBe(false);
  });
  it('コードを付けるのに失敗しても、コードなしで出す（組み立てを止めない）', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const card = '{"n":"x","g":"家電"}';
    expect(addCodes({ reason: '本物の値下げ', short: '本物の値下げ', ai: '{壊れた JSON' }, card)).toEqual({ top: '', card });
    expect(addCodes({ reason: '本物の値下げ', short: '本物の値下げ', ai: '{壊れた' }, card)).toEqual({ top: '', card });
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
  it('codes を渡さなければ今までどおり（ゲームなど他のドメイン・テスト）', () => {
    const today = 3000;
    const w = { baseline: [today - 90, today - 28] as const, pre: [today - 28, today] as const };
    const m = computeMetrics({ hist: [[today, 100]], today, now: 100, nowBody: 100, reviews: 0, windows: w });
    const card = JSON.stringify(makeCard({ id: 3, key: 'k3', title: 'x', rootGenre: '家電', firstSeen: 0, now: today * 86400, reviews: 0, sellers: [], hist: [[today, 100]], m }));
    const it0 = JSON.parse(buildTiers([{ id: 3, genre: '家電', metrics: JSON.stringify(m), card, ai: null, ser: null, reviews: 0, votes: 0 }], null, 0)).items[0];
    expect('wc' in it0 || 'gid' in it0.c).toBe(false);
  });
});
