import { describe, expect, it } from 'vitest';
import { keepaLong } from '../src/domains/shopping/adapters/keepa';
import { applyLong, Y1_MIN_DAYS } from '../src/engine/tiers';
import { dayIndex } from '../src/engine/time';

const t = (s: string) => Math.floor(Date.parse(s) / 1000);
const km = (unix: number) => unix / 60 - 21564000;
const at = (s: string) => km(t(`${s}T00:00:00+09:00`));
const now = t('2026-12-08T13:00:00+09:00');

describe('keepaLong（長期の価格の要約）', () => {
  it('直近 1 年・全期間・月ごとの最安。本体を主に、裏付けのない出品者価格（weak）は使わない', () => {
    const p = { csv: [
      [at('2023-03-10'), 3000, at('2024-06-01'), 2000, at('2024-06-05'), 3000, at('2026-02-01'), 2500, at('2026-02-03'), 2900, at('2026-11-01'), -1],
      // 本体が在庫切れの 11 月：参考価格・複数の出品者が無いので weak（使わない）
      [at('2026-11-01'), 2600]
    ] };
    const l = keepaLong(p, now)!;
    expect(l.all).toEqual({ lo: 2000, d: 20240604, first: 20230310 });
    expect(l.y1!.lo).toBe(2500);
    expect(l.y1!.d).toBe(20260202);
    // 2025-12-08〜2026-10-31 に価格がある（11 月は weak で除く）
    expect(l.y1!.n).toBe(328);
    expect(l.y1!.near).toBe(2);   // 2500 の 1.03 倍以内は 2/1・2/2
    expect(l.y1!.med).toBe(2900);
    expect(l.m!.length).toBe(46); // 2023-03〜2026-12
    expect(l.m0).toBe(202303);
    expect(l.m!.at(-1)).toBe(0);  // 12 月（今日まで）は価格なし
    expect(l.m![15]).toBe(2000);  // 2024-06
    expect(JSON.stringify(l).length).toBeLessThan(600);
  });
  it('月は最大 60 か月。履歴が無ければ undefined', () => {
    const l = keepaLong({ csv: [[at('2015-01-01'), 1000]] }, now)!;
    expect(l.m!.length).toBe(60);
    expect(l.m0).toBe(202201);
    expect(l.all!.first).toBe(20150101);
    expect(keepaLong({ csv: [] }, now)).toBeUndefined();
  });
});

describe('applyLong（カードの表示だけ）', () => {
  const today = dayIndex(now);
  const card = (p: number, rec?: string) => ({ sh: [{ k: 'a', p, pt: 0, s: 0 }], ...(rec ? { rec } : {}) }) as Record<string, unknown>;
  const long = (o: object) => JSON.stringify(o);
  it('1 年の最安を出し、今が最安以下で価格のあった日が 300 日以上なら「1年で最安」', () => {
    const c = card(900);
    applyLong(c, long({ y1: { lo: 916, d: 20251212, n: Y1_MIN_DAYS, near: 3, med: 1400 } }), today);
    expect(c.y1).toEqual([916, 20251212]);
    expect(c.yl).toBe(1);
    const d = card(900);
    applyLong(d, long({ y1: { lo: 916, d: 20251212, n: Y1_MIN_DAYS - 1, near: 3, med: 1400 } }), today);
    expect(d.yl).toBeUndefined();
    // 他店が安くても、比べるのは Amazon の今の価格。y1 はそのまま出す
    const o = { sh: [{ k: 'y', p: 800, pt: 0, s: 0 }, { k: 'a', p: 1000, pt: 0, s: 0 }] } as Record<string, unknown>;
    applyLong(o, long({ y1: { lo: 916, d: 20251212, n: 365, near: 3, med: 1400 } }), today);
    expect(o.y1).toEqual([916, 20251212]);
    expect(o.yl).toBeUndefined();
    const ok = { sh: [{ k: 'y', p: 800, pt: 0, s: 0 }, { k: 'a', p: 900, pt: 0, s: 0 }] } as Record<string, unknown>;
    applyLong(ok, long({ y1: { lo: 916, d: 20251212, n: 365, near: 3, med: 1400 } }), today);
    expect(ok.yl).toBe(1);
    const e = card(917);
    applyLong(e, long({ y1: { lo: 916, d: 20251212, n: 365, near: 3, med: 1400 } }), today);
    expect(e.yl).toBeUndefined();
  });
  it('全期間に今より安い日があれば「史上最安」を出さない', () => {
    const c = card(1000, '史上最安');
    applyLong(c, long({ all: { lo: 800, d: 20200101, first: 20190101 } }), today);
    expect(c.rec).toBeUndefined();
    const ok = card(1000, '史上最安');
    applyLong(ok, long({ all: { lo: 998, d: 20200101, first: 20190101 } }), today);
    expect(ok.rec).toBe('史上最安');
  });
  it('直近 90 日に今より安い日があれば「90日最安」を出さない（1 年の最安の日、または 90 日に丸ごと入る月）', () => {
    const a = card(1000, '90日最安');
    applyLong(a, long({ y1: { lo: 900, d: 20261101, n: 365 } }), today);
    expect(a.rec).toBeUndefined();
    const b = card(1000, '90日最安');
    applyLong(b, long({ y1: { lo: 700, d: 20260101, n: 365 }, m0: 202609, m: [700, 1200, 950, 1100] }), today); // 10 月に 950
    expect(b.rec).toBeUndefined();
    const c = card(1000, '90日最安');
    applyLong(c, long({ y1: { lo: 700, d: 20260101, n: 365 }, m0: 202609, m: [700, 1200, 1100, 1100] }), today);
    expect(c.rec).toBe('90日最安');
  });
});

describe('取り直しで全期間を取り、出品に長期の要約を付ける', () => {
  it('Keepa の URL に days を付けない。past は今まで通り 120 日まで', async () => {
    const { vi } = await import('vitest');
    const { KeepaAdapter } = await import('../src/domains/shopping/adapters/keepa');
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ tokensLeft: 100, tokensConsumed: 1, refillRate: 20,
        products: [{ asin: 'B000000001', title: 'x', csv: [[at('2020-01-01'), 5000, at('2026-06-01'), 4000]], stats: { current: [4000] } }] }));
    }));
    const k = new KeepaAdapter('k', undefined, 5, 'https://keepa.example/product');
    const [o] = await k.offersByJan('4901234567894');
    vi.unstubAllGlobals();
    expect(urls[0]).not.toContain('days=');
    expect(o.past!.length).toBe(120);
    expect(o.long?.all?.first).toBe(20200101);
    expect(o.long?.y1?.lo).toBe(4000);
  });
  it('多言語のコードの所で、1 年の最安と「1年で最安」の文言を ja.ts から足す', async () => {
    const { addCodes } = await import('../src/i18n/tiers');
    const r = addCodes({ reason: '', short: '', ai: null }, '{"n":"x","y1":[916,20251212],"yl":1}');
    expect(r.card).toContain('"y1t":"Amazon の1年の最安 ¥916（12月）"');
    expect(r.card).toContain('"ylt":"1年で最安"');
  });
});
