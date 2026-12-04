import { describe, expect, it } from 'vitest';
import { computeMetrics, finalize, popularityScore, qualityScore, tierOf, type MetricsInput } from '../src/engine/scoring';

const today = 2500;
const w = { baseline: [today - 90, today - 28] as const, pre: [today - 28, today] as const };
const flat = (price: number, days = 120): [number, number][] =>
  Array.from({ length: days }, (_, i) => [today - days + i, price + ((i * 37) % 7) * 10 - 30]);

const base = (over: Partial<MetricsInput>): MetricsInput => ({
  hist: [], today, now: 10000, nowBody: 10000, reviews: 500, rating: 4.4, windows: w, ...over
});

describe('品質 Q（ベイズ平均）', () => {
  it('レビューが少ないと全体平均（4.0）に寄せる', () => {
    expect(qualityScore(5.0, 3)).toBeLessThan(qualityScore(4.6, 5000));
    expect(qualityScore(undefined, 0)).toBeCloseTo(40);
  });
  it('評価が低くて件数が多いと低い', () => {
    expect(qualityScore(3.2, 3000)).toBeLessThan(35);
  });
});

describe('人気 P', () => {
  it('ランキング上位ほど高く、順位が上がると加点', () => {
    expect(popularityScore(1, undefined, 0)).toBe(100);
    expect(popularityScore(20, 30, 0)).toBeGreaterThan(popularityScore(20, undefined, 0));
  });
  it('ランキング外はレビュー件数で見る', () => {
    expect(popularityScore(undefined, undefined, 10000)).toBeGreaterThan(popularityScore(undefined, undefined, 10));
  });
});

describe('お得 D と普段価格', () => {
  it('履歴があれば基準期間の中央値を普段価格にする', () => {
    const m = computeMetrics(base({ hist: [...flat(20000), [today, 14000]], now: 14000, nowBody: 14000 }));
    expect(m.usualSrc).toBe('history');
    expect(m.usual).toBeGreaterThan(19900);
    expect(m.real).toBeCloseTo(0.3, 1);
    expect(m.D).toBeCloseTo(90, 0);
    expect(m.trend).toBe('最安値を更新');
  });
  it('履歴が短いうちは他店の相場（通常価格）と比べ、控えめに採点する', () => {
    const m = computeMetrics(base({ hist: [[today, 8000]], now: 8000, regular: 10000 }));
    expect(m.usualSrc).toBe('market');
    expect(m.real).toBeCloseTo(0.2);
    expect(m.D).toBeCloseTo(0.85 * 50);
    expect(m.trend).toBe('記録開始');
  });
  it('値段がほとんど動かない商品は、過去最安でも D を上げすぎない', () => {
    const m = computeMetrics(base({ hist: [...flat(3000), [today, 2850]], now: 2850, nowBody: 2850 }));
    expect(m.D).toBeLessThan(55);
  });
});

describe('TRAP', () => {
  it('セール直前だけ値上げしてから戻した物は値上げ型 TRAP', () => {
    const hist = flat(10000);
    for (const h of hist) if (h[0] >= today - 14) h[1] = 12500;
    const m = computeMetrics(base({ hist: [...hist, [today, 9900]], now: 9900, nowBody: 9900 }));
    expect(m.trap).toEqual({ kind: 'hike', weeks: 2 });
    expect(m.trend).toBe('値上げ→値下げ');
  });
  it('ずっと高かった物が下がったのは TRAP ではない（直前の大半が高値）', () => {
    const hist = flat(10000);
    for (const h of hist) if (h[0] >= today - 27) h[1] = 12500;
    const m = computeMetrics(base({ hist: [...hist, [today, 9900]], now: 9900, nowBody: 9900 }));
    expect(m.trap).toBeNull();
  });
  it('参考価格だけ高くて実際は普段どおりなら参考価格型 TRAP', () => {
    const m = computeMetrics(base({ hist: [...flat(10000), [today, 9900]], now: 9900, nowBody: 9900, listPrice: 19800 }));
    expect(m.trap?.kind).toBe('list');
  });
});

describe('Tier', () => {
  it('仕様どおりのしきい値', () => {
    const m = (D: number, Q: number, real = 0.3, trap: { kind: 'list'; weeks: 0 } | null = null) => ({ D, Q, trap, usualSrc: 'history' as const, real });
    expect(tierOf(m(80, 70), 80)).toBe('S');
    expect(tierOf(m(70, 70), 80)).toBe('A'); // D<75 は S にしない
    expect(tierOf(m(80, 30), 80)).toBe('B'); // Q<35 は S/A を B に
    expect(tierOf(m(40, 90, 0.1), 70)).toBe('C'); // D<45 は C
    expect(tierOf(m(90, 90, 0, { kind: 'list', weeks: 0 }), 90)).toBe('T');
  });
  it('履歴が無い商品は S にしない。相場より極端に安い物はデータの食い違いとして C', () => {
    expect(tierOf({ D: 80, Q: 80, trap: null, usualSrc: 'market', real: 0.12 }, 80)).toBe('A');
    expect(tierOf({ D: 80, Q: 80, trap: null, usualSrc: 'market', real: 0.3 }, 80)).toBe('A');
    expect(tierOf({ D: 85, Q: 89, trap: null, usualSrc: 'market', real: 0.66 }, 85)).toBe('C');
    expect(tierOf({ D: 85, Q: 89, trap: null, usualSrc: 'history', real: 0.66 }, 85)).toBe('S');
  });
  it('同類比 V：同じジャンルの中で相対評価し、旧モデルは減点', () => {
    const m = (D: number) => computeMetrics(base({ hist: [[today, 10000]], now: 10000, regular: 10000 / (1 - D / 212.5) }));
    const items = [1, 2, 3, 4, 5, 6].map((i) => ({ id: i, genre: '家電', m: m(i * 15), ser: null as null | 'old', reviews: 500 }));
    items[5].ser = 'old';
    const f = finalize(items);
    expect(f.get(5)!.V).toBeGreaterThan(f.get(1)!.V);
    expect(f.get(6)!.reason).toContain('旧モデル');
  });
});

import { shortReason, SHORT_MAX, reasonOf as reasonOf2, scoringConfig as sc2 } from '../src/engine/scoring';
describe('カードの短い理由', () => {
  // 起こりうる理由文をすべて並べる
  const all = [
    'セール直前の2週間だけ値上げしてから値下げ', 'セール直前の12週間だけ値上げしてから値下げ', '参考価格が高いだけで、実際は普段どおり',
    '割引は大きいが、レビューの評価が弱い', '最安値だが旧モデル（後継機あり）', '安いが旧モデル（後継機あり）', '普段とほぼ同じ値段',
    '相場と差が大きすぎる（セット違いかも）', '他店の相場よりはっきり安い', '他店の相場より少し安い', 'ニッチ分野の上位品が本物の値下げ',
    '割引は小さめだが、高評価の定番', '最新モデルが本物の値下げ', '過去いちばん安い', '高評価の売れ筋が本物の値下げ', '本物の値下げ',
    'サービス・チャージ類（物の値下げではない）', '特定の製品向けの付属品'
  ];
  it(`すべて ${SHORT_MAX} 字以内で、… で切らない`, () => {
    for (const r of all) {
      const s = shortReason(r);
      expect([...s].length, r).toBeLessThanOrEqual(SHORT_MAX);
      expect(s).not.toMatch(/…|（|）/);
      expect(s.length).toBeGreaterThan(2);
    }
    expect(shortReason('相場と差が大きすぎる（セット違いかも）')).toBe('相場と差が大きすぎる');
    expect(shortReason('参考価格が高いだけで、実際は普段どおり')).toBe('参考価格だけ高い');
    expect(shortReason('セール直前の2週間だけ値上げしてから値下げ')).toBe('直前に値上げ→値下げ');
  });
  it('幅 320px の画面（2 列、文字の幅 123px、12px）で 2 行に収まる', () => {
    const lineChars = Math.floor(123 / 12); // 全角 1 字 = 12px
    for (const r of all) expect(Math.ceil([...shortReason(r)].length / lineChars), r).toBeLessThanOrEqual(2);
  });
  it('理由文の一覧が実装と食い違っていない（旧モデルの文言）', () => {
    const cfg = sc2({});
    expect(all).toContain('最安値だが' + cfg.labels.old);
    expect(typeof reasonOf2).toBe('function');
  });
});

describe('普段の価格の出し方（詳細の「価格の計算」）', () => {
  it('比べる期間に 7 日以上あれば、その期間の中央値（日付つき）', () => {
    const m = computeMetrics(base({ hist: flat(10000) }));
    expect(m.ub).toMatchObject({ how: 'win', from: today - 90, to: today - 29 });
    expect(m.ub!.n).toBe(62);
  });
  it('記録が足りなければ、通常価格・相場・今の価格の順で、どれを使ったかを残す', () => {
    expect(computeMetrics(base({ hist: flat(10000, 5), regular: 12000 })).ub).toEqual({ how: 'reg', n: 0 });
    expect(computeMetrics(base({ hist: [], marketMedian: 11000 })).ub).toEqual({ how: 'mkt', n: 0 });
    expect(computeMetrics(base({ hist: [] })).ub).toEqual({ how: 'now', n: 0 });
  });
});
