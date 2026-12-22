import { describe, expect, it } from 'vitest';
import { computeMetrics, promoOf, scoringConfig, type MetricsInput } from '../src/engine/scoring';

const today = 2548;
const w = { baseline: [today - 96, today - 35] as const, pre: [today - 35, today] as const };
const base = (over: Partial<MetricsInput>): MetricsInput => ({
  hist: [], today, now: 44800, nowBody: 44800, reviews: 853, rating: 4.6, windows: w, ...over
});
/** 本番の掃除機（#3521）の形：¥99,800 に戻しては ¥44,800 前後に下げるのを 5 回 */
const seesaw = (): [number, number][] => {
  const h: [number, number][] = [];
  const lowRuns: [number, number, number][] = [[2418, 2437, 49799], [2469, 2476, 44800], [2499, 2507, 44800], [2515, 2521, 44800], [2540, 2545, 44800]];
  for (let d = 2411; d < today; d++) {
    const r = lowRuns.find(([a, b]) => d >= a && d <= b);
    h.push([d, r ? r[2] : 99800]);
  }
  return h;
};

describe('値下げを繰り返す品（promoOf）', () => {
  it('高い値段と安い値段を何度も行き来する品は、安い日の中央値が普段の価格', () => {
    const h = seesaw();
    const p = promoOf(h, today, 99800);
    expect(p).not.toBeNull();
    expect(p!.med).toBe(44800);
    const m = computeMetrics(base({ hist: [...h, [today, 44800]] }));
    expect(m.usual).toBe(44800);
    expect(m.real).toBeCloseTo(0);
    expect(m.ub?.promo).toBeGreaterThan(30);
    // 普段より下がっていれば、その差だけが割引
    const m2 = computeMetrics(base({ hist: [...h, [today, 39439]], now: 39439, nowBody: 39439 }));
    expect(Math.round(m2.real * 100)).toBe(12);
  });
  it('1 回の長い値下げ（値段そのものが下がった）は当たらない', () => {
    const h: [number, number][] = [];
    for (let d = today - 150; d < today; d++) h.push([d, d < today - 50 ? 10000 : 6000]);
    expect(promoOf(h, today, 10000)).toBeNull();
  });
  it('大きなセールのときだけ下がる品（120 日で 3 回・数日ずつ）は当たらない', () => {
    const h: [number, number][] = [];
    for (let d = today - 150; d < today; d++) {
      const sale = (d >= today - 80 && d < today - 76) || (d >= today - 30 && d < today - 18) || (d >= today - 5 && d < today - 1);
      h.push([d, sale ? 6000 : 10000]);
    }
    expect(promoOf(h, today, 10000)).toBeNull();
    const m = computeMetrics(base({ hist: [...h, [today, 6000]], now: 6000, nowBody: 6000 }));
    expect(m.usual).toBe(10000);
    expect(m.ub?.promo).toBeUndefined();
  });
  it('記録が短い（60 日未満）ときは見ない', () => {
    const h = seesaw().slice(-50);
    expect(promoOf(h, today, 99800)).toBeNull();
  });
  it('ゲーム版（promo: false）では使わない', () => {
    const m = computeMetrics(base({ hist: [...seesaw(), [today, 44800]] }), scoringConfig({ promo: false }));
    expect(m.usual).toBe(99800);
  });
});
