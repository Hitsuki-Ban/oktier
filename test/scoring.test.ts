import { describe, expect, it } from 'vitest';
import type { Metrics } from '../src/engine/scoring';
import { computeMetrics, dropUntrusted, finalize, trustCap, popularityScore, qualityScore, recBonus, recLabel, recordOf, tierOf, yenBonus, soldOf, type MetricsInput } from '../src/engine/scoring';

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
    const items = [1, 2, 3, 4, 5, 6].map((i) => ({ id: i, genre: '家電', m: m(i * 15), ser: null as null | 'old', reviews: 500, shops: 2 }));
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

describe('最安の記録と加点', () => {
  it('Tier の足切り（SminD・minD）は加点前の D で見る：割引 12% に +9 しても S にしない', () => {
    const m = { D: 76, Q: 80, trap: null, usualSrc: 'history' as const, real: 0.12 };
    expect(tierOf(m, 85)).toBe('S');           // 加点後の D だけで見ると S
    expect(tierOf(m, 85, undefined, 67)).toBe('A'); // 加点前 67 < SminD 75
    expect(tierOf(m, 85, undefined, 40)).toBe('C'); // 加点前 40 < minD 45
  });
  const past = (days: number, price: number): [number, number][] => Array.from({ length: days }, (_, i) => [today - days + i, price]);
  it('記録の中で今より安い日が無ければ first、あれば何日ぶりか', () => {
    expect(recordOf(past(200, 10000), today, 9000)).toEqual({ since: 200, first: true });
    const h = past(120, 10000); h[20][1] = 8800; // 100 日前に今より安い日
    expect(recordOf(h, today, 9000)).toEqual({ since: 100, first: false });
    const h2 = past(60, 10000); h2[30][1] = 8800; // 30 日前
    expect(recordOf(h2, today, 9000)).toEqual({ since: 30, first: false });
  });
  it('数円の揺れ（0.5% 未満）は同じ値段、記録が 30 日未満・直近 30 日以内に安い日があれば無し', () => {
    const h = past(60, 10000); h[50][1] = 8990;
    expect(recordOf(h, today, 9000)).toEqual({ since: 60, first: true });
    expect(recordOf(past(10, 10000), today, 9000)).toBeUndefined();
    // 記録が 25 日しか無い品は、今が最安でも「記録開始以来最安」と言わない
    expect(recordOf(past(25, 10000), today, 9000)).toBeUndefined();
    const h4 = past(120, 10000); h4[100][1] = 8800; // 20 日前に安い日
    expect(recordOf(h4, today, 9000)).toBeUndefined();
    const h3 = past(60, 10000); h3[55][1] = 8000;
    expect(recordOf(h3, today, 9000)).toBeUndefined();
  });
  it('バッジの文言', () => {
    expect(recLabel({ since: 200, first: true })).toBe('史上最安');
    expect(recLabel({ since: 40, first: true })).toBe('記録開始以来最安');
    // 記録の中に安い日が無くても、記録が 90 日以上あれば「90日最安」（ほぼ全品が約 120 日あるので、区別のため）
    expect(recLabel({ since: 120, first: true })).toBe('90日最安');
    expect(recLabel({ since: 180, first: true })).toBe('史上最安');
    expect(recLabel({ since: 120, first: false })).toBe('90日最安');
    expect(recLabel({ since: 37, first: false })).toBe('37日ぶり最安');
    expect(recLabel(undefined)).toBeUndefined();
  });
  it('記録の加点は履歴が基準・割引 5% 以上・TRAP でないときだけ', () => {
    const m = { rec: { since: 200, first: true }, real: 0.2, usualSrc: 'history' as const, trap: null };
    expect(recBonus(m)).toBe(12);
    expect(recBonus({ ...m, rec: { since: 120, first: false } })).toBe(9);
    expect(recBonus({ ...m, rec: { since: 30, first: false } })).toBe(3);
    expect(recBonus({ ...m, rec: { since: 120, first: true } })).toBe(9);
    expect(recBonus({ ...m, rec: { since: 20, first: false } })).toBe(0);
    expect(recBonus({ ...m, usualSrc: 'market' })).toBe(0);
    expect(recBonus({ ...m, real: 0.03 })).toBe(0);
    expect(recBonus({ ...m, trap: { kind: 'hike', weeks: 1 } })).toBe(0);
  });
  it('金額の加点は log で、足すだけ。相場が基準なら半分、相場と差が大きすぎる物は 0', () => {
    const m = { usual: 10000, real: 0.3, usualSrc: 'history' as const, trap: null };
    expect(yenBonus(m)).toBeCloseTo(4); // ¥3,000
    expect(yenBonus({ ...m, usual: 1000 })).toBeCloseTo(0); // ¥300
    expect(yenBonus({ ...m, usual: 500 })).toBe(0);
    expect(yenBonus({ ...m, usual: 10_000_000 })).toBe(8);
    expect(yenBonus({ ...m, usualSrc: 'market' })).toBeCloseTo(2);
    expect(yenBonus({ ...m, usualSrc: 'market', real: 0.55 })).toBe(0);
  });
  it('安い品でも史上最安・大きな割引なら S に届く', () => {
    const hist: [number, number][] = [...flat(600, 200), [today, 380]];
    const m = computeMetrics(base({ hist, now: 380, nowBody: 380, rating: 4.4, reviews: 800 }));
    expect(m.rec?.first).toBe(true);
    // S は母数（TRAP 以外）の上位 3%：41 件なら 1 枠
    const peers = Array.from({ length: 40 }, (_, i) => ({ id: 10 + i, genre: '日用品', m: { ...m, D: 40, real: 0.1, rec: undefined }, ser: null, reviews: 100, shops: 2 }));
    const f = finalize([{ id: 1, genre: '日用品', m, ser: null, reviews: 800, shops: 2 }, ...peers]);
    expect(f.get(1)!.tier).toBe('S');
  });
  it('包装違い（相場が基準で差が大きすぎる）は加点されず C のまま', () => {
    const m = computeMetrics(base({ hist: [[today, 400]], now: 400, nowBody: 400, regular: 880 }));
    expect(m.rec).toBeUndefined();
    const f = finalize([{ id: 1, genre: '美容', m, ser: null, reviews: 500, shops: 1 }]);
    expect(f.get(1)!.tier).toBe('C');
    expect(f.get(1)!.weak).toBe('marketSolo');   // 1 店の相場基準：割引は出さない
    expect(f.get(1)!.D).toBe(0);
  });
});

describe('相場の 3 倍を超える Amazon の価格は信用しない', () => {
  // #64 ナノックス：Amazon の 78,480 円（出品 1・レビュー 0）が 29 日続き、今日は Yahoo! の 3,567 円。Yahoo! の相場の中央値 4,385 円
  const hist: [number, number][] = [...Array.from({ length: 29 }, (_, i) => [2500 + i, 78480] as [number, number]), [2529, 3567]];
  it('上限は相場の 3 倍。相場が無ければ外さない', () => {
    expect(trustCap(4385)).toBe(13155);
    expect(trustCap(undefined)).toBe(Infinity);
    expect(dropUntrusted(hist, Infinity)).toEqual({ hist, dropped: 0 });
  });
  it('外すと履歴が足りなくなり、相場基準に戻る。-95% も「最安値を更新」も出ない', () => {
    const before = computeMetrics(base({ hist, today: 2529, now: 3567, nowBody: 3567, marketMedian: 4385, reviews: 0 }));
    expect(before.real).toBeGreaterThan(0.9);
    const { hist: kept, dropped } = dropUntrusted(hist.slice(0, -1), trustCap(4385));
    expect(dropped).toBe(29);
    const after = computeMetrics(base({ hist: [...kept, hist[hist.length - 1]], today: 2529, now: 3567, nowBody: 3567, marketMedian: 4385, reviews: 0 }));
    expect(after.usualSrc).toBe('market');
    expect(after.real).toBeLessThan(0.3);
    expect(after.trend).not.toBe('最安値を更新');
    expect(after.rec).toBeUndefined();
  });
  it('相場の 3 倍以内の値動きは外さない', () => {
    expect(dropUntrusted([[1, 12000], [2, 13155], [3, 13156]], trustCap(4385)).dropped).toBe(1);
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

import { dayInfoOf, dropSolo, usualCapOf } from '../src/engine/scoring';
import { dayIndexOfDay } from '../src/engine/time';

describe('価格の守り（吊り上げ）', () => {
  it('普段の価格は出品 2 件以上のとき相場の 1.5 倍まで', () => {
    expect(usualCapOf(1000, 3)).toBe(1500);
    expect(usualCapOf(1000, 1)).toBeUndefined();
    expect(usualCapOf(undefined, 5)).toBeUndefined();
    // 1 店だけの高い履歴（3000 円）でも、普段は 1500 円に抑えられ、大きな割引にならない
    const hist: [number, number][] = Array.from({ length: 30 }, (_, i) => [70 + i, 3000] as [number, number]);
    hist.push([100, 1000]);
    const m = computeMetrics(base({ hist, today: 100, now: 1000, nowBody: 1000, usualCap: 1500 }));
    expect(m.usual).toBe(1500);
    expect(m.usualCapped).toBe('market');
    expect(m.real).toBeCloseTo(1 / 3);
    expect(computeMetrics(base({ hist, today: 100, now: 1000, nowBody: 1000 })).usualCapped).toBeUndefined();
  });
  it('出品者 1 人・レビュー少・相場の 2 倍超の日だけを外す', () => {
    const hist: [number, number][] = [[1, 5000], [2, 5000], [3, 5000], [4, 1100]];
    const days = new Map([[1, { offers: 1, reviews: 0 }], [2, { offers: 4, reviews: 0 }], [3, { offers: 1, reviews: 50 }]]);
    const r = dropSolo(hist, days, 1000, 3, { offers: 1, reviews: 0 });
    expect(r.hist).toEqual([[2, 5000], [3, 5000], [4, 1100]]); // 複数店の日・レビューの多い日・相場並みの日は残す
    expect(r.dropped).toBe(1);
    // 記録の無い日は 1 店だけの記録として扱う
    expect(dropSolo([[9, 5000]], new Map(), 1000, 3, { offers: 1, reviews: 0 }).dropped).toBe(1);
    // 今日の出品が少なく相場が当てにならないときは外さない
    expect(dropSolo(hist, days, 1000, 2, { offers: 1, reviews: 0 }).dropped).toBe(0);
  });
  it('offers_daily の行を日ごとにまとめる', () => {
    const m = dayInfoOf([{ day: '2020-01-02', offers_n: 1, reviews: 3 }, { day: '2020-01-02', offers_n: 2, reviews: 10 }], dayIndexOfDay);
    expect(m.get(1)).toEqual({ offers: 3, reviews: 10 });
  });
});

import { listCapOf } from '../src/engine/scoring';
describe('普段の価格（続いている値段・参考価格）', () => {
  it('±3% で 21 日以上続いている値段は普段の価格（割引にしない）', () => {
    const hist: [number, number][] = [...Array.from({ length: 40 }, (_, i) => [40 + i, 1300] as [number, number]), ...Array.from({ length: 21 }, (_, i) => [80 + i, 500 + (i % 2) * 5] as [number, number])];
    hist.push([101, 495]);
    const m = computeMetrics(base({ hist, today: 101, now: 495, nowBody: 495 }));
    expect(m.usualStable).toBe(true);
    expect(m.real).toBeLessThan(0.03);
    // 20 日だけなら普段は前の高値のまま（プレセールの値下げを消さない）
    const m2 = computeMetrics(base({ hist: hist.filter(([d]) => d !== 80), today: 101, now: 495, nowBody: 495 }));
    expect(m2.usualStable).toBeUndefined();
  });
  it('1 日だけの外れ値や、帯の中での小さな値下がりでは切れない（#667・#413 の形）', () => {
    // 前の窓は 1216 円。28 日前から 628〜680 円、途中で 1 日だけ 560 円、今 659 円
    const hist: [number, number][] = Array.from({ length: 40 }, (_, i) => [30 + i, 1216] as [number, number]);
    for (let d = 72; d < 100; d++) hist.push([d, d === 85 ? 560 : d < 92 ? 680 - (d % 3) * 20 : 659]);
    const m = computeMetrics(base({ hist, today: 100, now: 659, nowBody: 659 }));
    expect(m.usualStable).toBe(true);
    expect(m.ub?.how).toBe('stable');
    expect(m.real).toBeLessThan(0.05);
    // 今の 1.06 倍以下の日が 20 日しかなければ、前の普段の価格のまま
    const short = hist.map(([d, p]) => [d, d >= 72 && d < 80 ? 900 : p] as [number, number]);
    expect(computeMetrics(base({ hist: short, today: 100, now: 659, nowBody: 659 })).usualStable).toBeUndefined();
  });
  it('今より安い日が混じっても切らない（#413 の形：普段 24,901 円、45 日 11,023〜11,878 円・一度 9,655 円、今 11,800 円）', () => {
    const hist: [number, number][] = Array.from({ length: 40 }, (_, i) => [20 + i, 24901] as [number, number]);
    for (let d = 60; d < 100; d++) hist.push([d, d === 70 ? 9655 : d >= 78 && d < 84 ? 11023 : 11365 + (d % 5) * 100]);
    const m = computeMetrics(base({ hist, today: 100, now: 11800, nowBody: 11800 }));
    expect(m.usualStable).toBe(true);
    expect(m.usual).toBeLessThan(11800);
    expect(m.real).toBeLessThanOrEqual(0);
  });
  it('普段の価格は参考価格の 1.2 倍まで', () => {
    expect(listCapOf(698)).toBeCloseTo(837.6);
    const hist: [number, number][] = Array.from({ length: 30 }, (_, i) => [70 + i, 1282] as [number, number]);
    hist.push([100, 490]);
    const m = computeMetrics(base({ hist, today: 100, now: 490, nowBody: 490, listCap: listCapOf(698) }));
    expect(m.usualCapped).toBe('list');
    expect(m.usual).toBe(838);
  });
});

describe('普段の価格の上限の安全弁', () => {
  it('参考価格が今の半分未満なら使わない。上限は今の価格より下げない', () => {
    const hist: [number, number][] = Array.from({ length: 30 }, (_, i) => [70 + i, 13088] as [number, number]);
    hist.push([100, 12000]);
    expect(computeMetrics(base({ hist, today: 100, now: 12000, nowBody: 12000, listCap: listCapOf(100) })).usualCapped).toBeUndefined();
    const m = computeMetrics(base({ hist, today: 100, now: 12000, nowBody: 12000, usualCap: 9000 }));
    expect(m.usual).toBe(12000);
    expect(m.real).toBe(0);
  });
});

describe('S・A に要る実質割引', () => {
  it('実質割引 10% 未満は、点が高くても B まで（#678 のように割引の無い定番）', () => {
    const m = { D: 80, Q: 90, trap: null, usualSrc: 'history' as const, real: 0 };
    expect(tierOf(m, 90)).toBe('B');
    expect(tierOf({ ...m, real: 0.09 }, 70)).toBe('B');
    expect(tierOf({ ...m, real: 0.1 }, 90)).toBe('S');
    expect(tierOf({ ...m, real: 0.12 }, 70)).toBe('A');
  });
});

describe('S・A の枠（上位 3%・15%）', () => {
  const mk = (id: number, D: number, real: number, extra: Partial<Metrics> = {}) => ({
    id, genre: 'g' + (id % 5), ser: null, reviews: 300, shops: 2,
    m: { usual: 1000, usualSrc: 'history', low: 0, high: 0, histDays: 90, real, D, Q: 80, P: 60, trap: null, trend: '', ...extra } as Metrics
  });
  const count = (f: Map<number, { tier: string }>) => { const c: Record<string, number> = {}; for (const v of f.values()) c[v.tier] = (c[v.tier] ?? 0) + 1; return c; };
  it('S は TRAP を除く母数の上位 3%、A は S を含めて 15% まで', () => {
    const items = Array.from({ length: 200 }, (_, i) => mk(i, 50 + (i % 50), 0.25));
    const trap = Array.from({ length: 20 }, (_, i) => mk(1000 + i, 90, 0.5, { trap: { kind: 'hike', weeks: 1 } }));
    const c = count(finalize([...items, ...trap]));
    expect(c.S).toBe(6);            // 200 × 3%
    expect(c.S + c.A).toBe(30);     // 200 × 15%
    expect(c.T).toBe(20);
  });
  it('候補が枠より少なければ S を減らす（実質割引 20% 未満・相場基準・1 店・レビュー無しは S にしない）', () => {
    const items = [
      ...Array.from({ length: 196 }, (_, i) => mk(i, 50, 0.12)),
      mk(500, 95, 0.3),
      mk(501, 95, 0.15),
      { ...mk(502, 95, 0.3), shops: 1 },
      { ...mk(503, 95, 0.3), reviews: 0 }
    ];
    const f = finalize(items);
    expect([...f.entries()].filter(([, v]) => v.tier === 'S').map(([k]) => k)).toEqual([500]);
    expect(f.get(501)!.tier).toBe('A');
    expect(f.get(502)!.tier).toBe('A');
    expect(f.get(503)!.tier).toBe('B');
  });
  it('A は実質割引 10% 以上。枠から漏れた S・A の点の品は B', () => {
    const items = Array.from({ length: 100 }, (_, i) => mk(i, 99, i < 50 ? 0.05 : 0.3));
    const f = finalize(items);
    for (let i = 0; i < 50; i++) expect(['B', 'C']).toContain(f.get(i)!.tier);
    const c = count(f);
    expect(c.S).toBe(3);
    expect(c.A).toBe(12);
    expect(c.B).toBe(85);
  });
});

import { weakEvidence, WEAK_REASON } from '../src/engine/scoring';
import { buildTiers as bt } from '../src/engine/tiers';
describe('普段の価格の根拠が弱い品（割引を出さず、ランクでも 0 扱い）', () => {
  const m0 = { usual: 10000, usualSrc: 'history', low: 4000, high: 12000, histDays: 120, real: 0.4, D: 90, Q: 70, P: 50, trap: null, trend: '' } as Metrics;
  it('履歴基準・1 店・レビュー 0・120 日の最高/最安 2.5 倍以上は spread', () => {
    expect(weakEvidence({ m: m0, reviews: 0, shops: 1 })).toBe('spread');
    expect(weakEvidence({ m: { ...m0, low: 5000 }, reviews: 0, shops: 1 })).toBeNull();   // 2.4 倍
    expect(weakEvidence({ m: m0, reviews: 3, shops: 1 })).toBeNull();
    expect(weakEvidence({ m: m0, reviews: 0, shops: 2 })).toBeNull();
    expect(weakEvidence({ m: { ...m0, trap: { kind: 'hike', weeks: 1 } }, reviews: 0, shops: 1 })).toBeNull();
  });
  it('相場基準・1 店は 30% 超で marketSolo、2 店以上でも上限超は marketFar', () => {
    const mm = { ...m0, usualSrc: 'market', low: 0, high: 0 } as Metrics;
    expect(weakEvidence({ m: { ...mm, real: 0.35 }, reviews: 50, shops: 1 })).toBe('marketSolo');
    expect(weakEvidence({ m: { ...mm, real: 0.25 }, reviews: 50, shops: 1 })).toBeNull();
    expect(weakEvidence({ m: { ...mm, real: 0.35 }, reviews: 50, shops: 3 })).toBeNull();
    expect(weakEvidence({ m: { ...mm, real: 0.6 }, reviews: 50, shops: 3 })).toBe('marketFar');
  });
  it('finalize では割引 0 として扱い、理由は控えめな一文。設定で切れる', () => {
    const f = finalize([{ id: 1, genre: 'g', m: m0, ser: null, reviews: 0, shops: 1 }]);
    expect(f.get(1)!.weak).toBe('spread');
    expect(f.get(1)!.tier).toBe('C');
    expect(f.get(1)!.reason).toBe(WEAK_REASON);
    const off = finalize([{ id: 1, genre: 'g', m: m0, ser: null, reviews: 0, shops: 1 }], { ...sc2(), weak: { on: false, spread: 2.5, marketSoloMaxReal: 0.3 } });
    expect(off.get(1)!.weak).toBeUndefined();
  });
  it('カードは割引を残して wk 1 にし、最安の記録と値動きの見出しを外す', () => {
    const card = { n: 'x', real: 40, rec: '過去最安', tr: '直近で急落', sh: [{ nm: 'A' }] };
    const out = JSON.parse(bt([{ id: 1, genre: 'g', metrics: JSON.stringify(m0), card: JSON.stringify(card), ai: null, ser: null, reviews: 0, votes: 0 }], null, 1));
    const c = out.items[0].c;
    expect([c.real, c.wk, c.rec, c.tr]).toEqual([40, 1, undefined, undefined]);
    expect(out.items[0].t).toBe('C');
  });
});

import { contentShown } from '../src/engine/content';
import { listBaseOf, isBookGenre } from '../src/engine/scoring';
describe('大点検の 3 点', () => {
  it('量あたり：種類が無いとき、入れ物（水筒・ケトル・米びつ・水筒カバー）は出さず、中身（炭酸水・洗剤・ティーバッグ）は出す', () => {
    const ml = { n: 500, u: 'ml' };
    for (const leaf of ['水筒', '水筒カバー、ケース', '電気ケトル', '電気ポット', '米びつ']) expect(contentShown(ml, { leaf })).toBe(false);
    for (const leaf of ['発泡水、炭酸水', '台所用洗剤', '緑茶、煎茶', 'カップ用ドリップバッグコーヒー', 'スポットクリーム']) expect(contentShown(ml, { leaf })).toBe(true);
    expect(contentShown(ml, { kind: 'スーツケース', leaf: 'x' })).toBe(false);
    expect(contentShown({ n: 30, u: '枚' }, { kind: '水筒' })).toBe(false);   // 12/5：道具は枚・組などの数でも出さない
  });
  it('作った時のカードでも、今の決まりで量あたりを外す', () => {
    const card = { n: 'スーツケース', real: 10, leaf: 'カジュアルスーツケース', ct: { n: 83000, u: 'ml' }, sh: [{ nm: 'A' }] };
    const m = { usual: 1000, usualSrc: 'history', low: 900, high: 1100, histDays: 120, real: 0.1, D: 30, Q: 70, P: 50, trap: null, trend: '' };
    const ai = JSON.stringify({ kind: 'スーツケース' });
    const out = JSON.parse(bt([{ id: 1, genre: 'g', metrics: JSON.stringify(m), card: JSON.stringify(card), ai, ser: null, reviews: 10, votes: 0, shops: 2 }], null, 1));
    expect(out.items[0].c.ct).toBeUndefined();
  });
  it('参考価格：Amazon が無ければ他店の中央値。本は定価まで', () => {
    expect(listBaseOf(undefined, [3080, undefined, 3300], 99999)).toBe(3080);
    expect(listBaseOf(2500, [9000], 99999)).toBe(2500);
    expect(listBaseOf(undefined, [9000], 5000)).toBeUndefined();
    expect(listCapOf(2500, 1.0)).toBe(2500);
    expect(listCapOf(2500)).toBe(3000);
    expect(isBookGenre('本')).toBe(true);
    expect(isBookGenre('CD', 'J-POP', 'アルバム 通常盤')).toBe(true);
    expect(isBookGenre('CD・DVD', '邦楽ロック、ポップスの音楽ソフト', 'アンコール 通常盤')).toBe(true);
    expect(isBookGenre('CD・DVD', '洋画その他の映像ソフト', 'トップガン ブルーレイ+DVD')).toBe(false);
    expect(isBookGenre('CD', '音楽', 'ライブ Blu-ray')).toBe(false);
    expect(isBookGenre('DVD', 'アニメ', 'x')).toBe(false);
    expect(isBookGenre('ゲーム', 'x', 'x')).toBe(false);
  });
  it('相場の上限は出品 2 件から', () => {
    expect(usualCapOf(700, 2)).toBe(1050);
    expect(usualCapOf(700, 1)).toBeUndefined();
  });
});

describe('案 A：相場基準・1 店は B まで、定価で売る品の相場の差は割引 0', () => {
  const mk = (id: number, extra: Partial<Metrics> = {}, it: Record<string, unknown> = {}) => ({
    id, genre: 'g' + (id % 5), ser: null, reviews: 300, shops: 2,
    m: { usual: 1000, usualSrc: 'history', low: 0, high: 0, histDays: 90, real: 0.25, D: 90, Q: 80, P: 60, trap: null, trend: '', ...extra } as Metrics, ...it
  });
  it('相場基準・1 店は割引が 30% 以下でも S・A にしない', () => {
    const items = [...Array.from({ length: 98 }, (_, i) => mk(i, { real: 0.12, D: 50 })), mk(500, { usualSrc: 'market', real: 0.28, D: 95 }, { shops: 1 }), mk(501, { usualSrc: 'market', real: 0.28, D: 95 }, { shops: 2 })];
    const f = finalize(items);
    expect(f.get(500)!.tier).toBe('B');
    expect(f.get(501)!.tier).toBe('A');
  });
  it('定価で売る品は、相場基準の割引を 0 として扱う（履歴基準はそのまま）', () => {
    const f = finalize([mk(1, { usualSrc: 'market', real: 0.26, D: 90 }, { resale: true }), mk(2, { real: 0.26, D: 90 }, { resale: true })]);
    expect(f.get(1)!.resale).toBe(true);
    expect(f.get(1)!.D).toBe(0);
    expect(f.get(1)!.tier).toBe('C');
    expect(f.get(2)!.resale).toBeUndefined();
  });
});

import { capTier, judgeSizes, sizeOddOf } from '../src/engine/scoring';
import { pickSiblings } from '../src/domains/shopping/sizes';
describe('Keepa の履歴が十分な 1 店の品', () => {
  const m = { usual: 1000, usualSrc: 'history', low: 0, high: 0, histDays: 120, real: 0.3, D: 95, Q: 80, P: 60, trap: null, trend: '' } as Metrics;
  it('strong でも 1 店なら A まで（S は 2 店以上）', () => {
    expect(capTier('S', { m, shops: 1, strong: true })).toBe('A');
    expect(capTier('S', { m, shops: 2, strong: true })).toBe('S');
    expect(capTier('S', { m, shops: 1 })).toBe('A');
    expect(capTier('S', { m: { ...m, usualSrc: 'market' }, shops: 1, strong: true })).toBe('B');
  });
});

import { strongOf } from '../src/engine/scoring';
describe('十分な履歴（strongOf）', () => {
  const ev = { n: 40, own: 38, in: 34, d30: 3, d90: 8, d180: 15, rc: 12 };
  const m = { usual: 10000, usualSrc: 'history', ub: { how: 'win', n: 40, from: 1, to: 40 }, low: 5000, high: 20000, histDays: 120, real: 0.3, D: 95, Q: 80, P: 60, trap: null, trend: '', ev } as Metrics;
  it('Amazon 本体の日が多く、安定し、売れていて、レビューがあれば十分', () => {
    expect(strongOf({ m, shops: 1 })).toBe(true);
  });
  it('どれか 1 つでも欠ければ十分ではない', () => {
    expect(strongOf({ m: { ...m, ev: { ...ev, d90: 2 } }, shops: 1 })).toBe(false);          // 売れた形跡が少ない
    expect(strongOf({ m: { ...m, ev: { ...ev, d90: undefined } }, shops: 1 })).toBe(false);   // 売れた形跡が分からない
    expect(strongOf({ m: { ...m, ev: { ...ev, rc: 0 } }, shops: 1 })).toBe(false);            // Keepa でもレビュー 0
    expect(strongOf({ m: { ...m, ev: { ...ev, rc: undefined } }, shops: 1 })).toBe(false);    // レビュー数を取っていない
    expect(strongOf({ m: { ...m, ev: { ...ev, own: 20 } }, shops: 1 })).toBe(false);          // Amazon 本体の日が少ない（出品者価格が多い）
    expect(strongOf({ m: { ...m, ev: { ...ev, in: 20 } }, shops: 1 })).toBe(false);           // 本体の価格が普段から外れている
    expect(strongOf({ m: { ...m, ev: { ...ev, n: 14 } }, shops: 1 })).toBe(false);            // 比べる期間が短い
    expect(strongOf({ m: { ...m, histDays: 80 }, shops: 1 })).toBe(false);
    expect(strongOf({ m, shops: 1, resale: true })).toBe(false);                             // 本・音楽 CD
    expect(strongOf({ m, shops: 2 })).toBe(false);                                           // 2 店以上は今までどおり
    expect(strongOf({ m: { ...m, ub: { how: 'all', n: 40 } }, shops: 1 })).toBe(false);
    expect(strongOf({ m: { ...m, ev: undefined }, shops: 1 })).toBe(false);
  });
  it('十分な品は Keepa のレビュー数で「レビュー 0 件は B まで」を判断し、spread も外す。売れた形跡が無ければ spread のまま', () => {
    const base = { genre: 'g', ser: null, reviews: 0, shops: 1 };
    const others = Array.from({ length: 60 }, (_, i) => ({ ...base, id: 100 + i, shops: 2, reviews: 10, m: { ...m, ev: undefined, real: 0.1, D: 40 + (i % 5) } }));
    const f = finalize([{ ...base, id: 1, m }, { ...base, id: 2, m: { ...m, ev: { ...ev, d90: 1 } } }, ...others] as never);
    expect(f.get(1)!.strong).toBe(true);
    expect(f.get(1)!.weak).toBeUndefined();
    expect(f.get(1)!.tier).not.toBe('S');
    expect(f.get(2)!.strong).toBeUndefined();
    expect(f.get(2)!.weak).toBe('spread');
    expect(weakEvidence({ m: { ...m, ev: { ...ev, d90: 1 } }, reviews: 0, shops: 1 })).toBe('spread');
  });
});

import { isFashion, soloSOf } from '../src/engine/scoring';
describe('1 店（Amazon だけ）のまま S に入れる条件（soloSOf）', () => {
  const ev = { n: 62, own: 62, in: 50, d30: 4, d90: 8, d180: 12, rc: 40, r: 4.3 };
  const m = { usual: 10000, usualSrc: 'history', ub: { how: 'win', n: 62, from: 1, to: 62 }, low: 5000, high: 12000, histDays: 120, real: 0.35, D: 95, Q: 80, P: 60, trap: null, trend: '', ev } as Metrics;
  it('十分な履歴・レビュー 20 件以上・評価 4.0 以上・参考価格で抑えていなければ S の候補', () => {
    expect(soloSOf({ m, shops: 1 })).toBe(true);
    expect(capTier('S', { m, shops: 1, soloS: true })).toBe('S');
    expect(capTier('S', { m, shops: 1, strong: true })).toBe('A');
  });
  it('どれか欠ければ A まで', () => {
    expect(soloSOf({ m: { ...m, ev: { ...ev, rc: 19 } }, shops: 1 })).toBe(false);
    expect(soloSOf({ m: { ...m, ev: { ...ev, r: 3.9 } }, shops: 1 })).toBe(false);
    expect(soloSOf({ m: { ...m, ev: { ...ev, r: undefined } }, shops: 1 })).toBe(false);
    expect(soloSOf({ m: { ...m, usualCapped: 'list' }, shops: 1 })).toBe(false);
    expect(soloSOf({ m: { ...m, ev: { ...ev, d90: 4 } }, shops: 1 })).toBe(false);   // 十分な履歴に届かない
  });
  it('服・バッグ・靴で 60% 超は、売れた形跡 10 回以上かつレビュー 100 件以上のときだけ', () => {
    const big = { ...m, real: 0.7 };
    expect(soloSOf({ m: big, shops: 1, fashion: true })).toBe(false);
    expect(soloSOf({ m: { ...big, ev: { ...ev, d90: 10, rc: 100 } }, shops: 1, fashion: true })).toBe(true);
    expect(soloSOf({ m: { ...big, ev: { ...ev, d90: 10, rc: 99 } }, shops: 1, fashion: true })).toBe(false);
    expect(soloSOf({ m: big, shops: 1 })).toBe(true);                                   // 服など以外は 60% 超でもよい
    expect(soloSOf({ m: { ...m, real: 0.6 }, shops: 1, fashion: true })).toBe(true);    // ちょうど 60% は超えていない
  });
  it('服・バッグ・靴の見分け', () => {
    expect(isFashion('その他', null, 'PAMPA HI SEEKER LITE+ WP+', '靴')).toBe(true);
    expect(isFashion('その他', null, '65973803_teamADDITIONS フーディー パーカー')).toBe(true);
    expect(isFashion('バッグ', null, 'A5 口金')).toBe(true);
    expect(isFashion('家電', 'イヤホン', 'ノイズキャンセリング イヤホン', 'イヤホン')).toBe(false);
    // 種類が「スポーツ用品」の服・靴は商品名の言葉で拾う
    expect(isFashion('スポーツ', null, 'GOLF COLLECTION ゴルフスカート レディース', 'スポーツ用品')).toBe(true);
    expect(isFashion('スポーツ', null, 'FootJoy ゴルフセーター メンズ 白', 'スポーツ用品')).toBe(true);
    expect(isFashion('スポーツ', null, 'MIZUNO 陸上スパイク 短距離', 'スポーツ用品')).toBe(true);
    expect(isFashion('その他', null, 'Crocs クラシック クロッグ サンダル', '靴')).toBe(true);
    // 言葉の誤一致は外す（コードレス→ドレス、おむつ、ピアノ）
    expect(isFashion('家電', '掃除機', 'コードレス掃除機 サイクロン', '掃除機')).toBe(false);
    expect(isFashion('家電', '掃除機', 'コードレス クリーナー ドレス', null)).toBe(false);
    expect(isFashion('ベビー', null, 'パンパース おむつ パンツ Lサイズ', 'ベビー用品')).toBe(false);
    expect(isFashion('楽器', null, '電子ピアノ 88鍵 ペダル', '楽器')).toBe(false);
    // 服と取り違えやすい種類は、服の言葉があっても服靴にしない
    expect(isFashion('カメラ', null, 'カメラ ストラップ シャツクリップ付き', 'カメラ')).toBe(false);
    // 種類が服靴以外で、服・靴の強い言葉が無ければ服靴にしない
    expect(isFashion('バッグ・小物', null, 'スマホ ショルダー ストラップ', 'スマホアクセサリー')).toBe(false);
  });
});

import { isAmazonBrand, soloKind } from '../src/engine/scoring';
describe('1 店が当たり前の品（自社ブランド・Amazon 限定）はレビュー基準を下げる', () => {
  const ev = { n: 62, own: 62, in: 50, d30: 4, d90: 8, d180: 12, rc: 6, r: 4.2 };
  const m = { usual: 10000, usualSrc: 'history', ub: { how: 'win', n: 62, from: 1, to: 62 }, low: 5000, high: 12000, histDays: 120, real: 0.35, D: 95, Q: 80, P: 60, trap: null, trend: '', ev } as Metrics;
  it('自社ブランドの見分け', () => {
    for (const b of ['Amazon', 'Amazonベーシック', 'Amazon Basics', 'Kindle', 'Echo', 'Fire TV', 'Ring', 'Blink', 'eero', 'Solimo', 'Happy Belly', 'ＡＭＡＺＯＮ']) expect(isAmazonBrand(b)).toBe(true);
    expect(isAmazonBrand(null, 'Basics by Amazon Japan')).toBe(true);
    for (const b of ['Ringke', 'Echoes', 'Amazonite Jewelry', 'Kindler', 'Anker', '']) expect(isAmazonBrand(b)).toBe(false);
  });
  it('自社ブランドはレビュー 5 件、Amazon 限定（今の価格が Amazon 本体で、期間の 80% 以上が本体）は 10 件、ほかは 20 件', () => {
    expect(soloKind({ m: { ...m, ev: { ...ev, ab: true } }, shops: 1 })).toBe('brand');
    expect(soloSOf({ m: { ...m, ev: { ...ev, ab: true } }, shops: 1 })).toBe(true);
    expect(soloSOf({ m: { ...m, ev: { ...ev, ab: true, rc: 4 } }, shops: 1 })).toBe(false);
    expect(soloKind({ m: { ...m, ev: { ...ev, body: true } }, shops: 1 })).toBe('only');
    expect(soloSOf({ m: { ...m, ev: { ...ev, body: true } }, shops: 1 })).toBe(false);              // 6 件 < 10 件
    expect(soloSOf({ m: { ...m, ev: { ...ev, body: true, rc: 10 } }, shops: 1 })).toBe(true);
    expect(soloKind({ m: { ...m, ev: { ...ev, body: true, own: 40 } }, shops: 1 })).toBeNull();      // 本体の日が少ない
    expect(soloSOf({ m: { ...m, ev: { ...ev, rc: 19 } }, shops: 1 })).toBe(false);
    expect(soloSOf({ m: { ...m, ev: { ...ev, ab: true, r: 3.9 } }, shops: 1 })).toBe(false);      // 評価 4.0 はそのまま
    expect(soloSOf({ m: { ...m, real: 0.7, ev: { ...ev, ab: true } }, shops: 1, fashion: true })).toBe(false); // 服などの 60% 超もそのまま
  });
});

describe('服・バッグ・靴で根拠が Amazon だけ・割引 50% 以上は、Amazon 本体でなければ B まで', () => {
  const ev = { n: 62, own: 62, in: 50, d30: 4, d90: 12, d180: 20, rc: 300, r: 4.5 };
  const m = { usual: 10000, usualSrc: 'history', ub: { how: 'win', n: 62, from: 1, to: 62 }, low: 5000, high: 12000, histDays: 120, real: 0.5, D: 95, Q: 80, P: 60, trap: null, trend: '', ev } as Metrics;
  it('本体でない（出品者の価格）なら S・A とも B', () => {
    for (const t of ['S', 'A'] as const) expect(capTier(t, { m, shops: 1, fashion: true, amzOnly: true, soloS: true })).toBe('B');
    expect(capTier('S', { m: { ...m, ev: undefined }, shops: 1, fashion: true, amzOnly: true })).toBe('B'); // 本体か分からない＝本体でない扱い
  });
  it('Amazon 本体なら今までどおり（S は soloS の条件しだい）', () => {
    const body = { ...m, ev: { ...ev, body: true } };
    expect(capTier('S', { m: body, shops: 1, fashion: true, amzOnly: true, soloS: true })).toBe('S');
    expect(capTier('A', { m: body, shops: 1, fashion: true, amzOnly: true })).toBe('A');
  });
  it('割引 50% 未満・服など以外・Amazon 以外の 1 店・2 店以上は当たらない', () => {
    expect(capTier('A', { m: { ...m, real: 0.49 }, shops: 1, fashion: true, amzOnly: true })).toBe('A');
    expect(capTier('A', { m, shops: 1, amzOnly: true })).toBe('A');
    expect(capTier('A', { m, shops: 1, fashion: true })).toBe('A');
    expect(capTier('A', { m, shops: 2, fashion: true })).toBe('A');
  });
  it('TRAP・C はそのまま', () => {
    expect(capTier('T', { m, shops: 1, fashion: true, amzOnly: true })).toBe('T');
    expect(capTier('C', { m, shops: 1, fashion: true, amzOnly: true })).toBe('C');
  });
});

import { thinAmz, weakEvidence as weakEv2, finalize as fin2 } from '../src/engine/scoring';
describe('PR #47 の最終：服などの A のレビュー 10 件、1 店で 70% 以上の裏付け', () => {
  const ev = { n: 62, own: 62, in: 50, d30: 4, d90: 12, d180: 20, rc: 300, r: 4.5, body: true, in120: 40 };
  const m = { usual: 10000, usualSrc: 'history', ub: { how: 'win', n: 62, from: 1, to: 62 }, low: 5000, high: 12000, histDays: 120, real: 0.6, D: 95, Q: 80, P: 60, trap: null, trend: '', ev } as Metrics;
  it('服・バッグ・靴で 1 店・割引 50% 以上は、A にもレビュー 10 件以上（カードと Keepa の多い方）', () => {
    const few = { ...m, ev: { ...ev, rc: 3 } };
    expect(capTier('A', { m: few, shops: 1, fashion: true, reviews: 3 })).toBe('B');
    expect(capTier('A', { m: few, shops: 1, fashion: true, reviews: 10 })).toBe('A');     // カードの件数で足りる
    expect(capTier('A', { m: { ...m, ev: { ...ev, rc: 10 } }, shops: 1, fashion: true, reviews: 1 })).toBe('A'); // Keepa の件数で足りる
    expect(capTier('A', { m: { ...few, real: 0.49 }, shops: 1, fashion: true, reviews: 3 })).toBe('A');
    expect(capTier('A', { m: few, shops: 2, fashion: true, reviews: 3 })).toBe('A');
    expect(capTier('A', { m: few, shops: 1, reviews: 3 })).toBe('A');                    // 服など以外は当たらない
  });
  it('1 店で 70% 以上は、直近 120 日に Amazon 本体が普段の ±10% で 30 日以上売っていなければ疑わしい割引', () => {
    const big = { ...m, real: 0.7 };
    expect(thinAmz({ m: big, shops: 1 })).toBeNull();
    expect(thinAmz({ m: { ...big, ev: { ...ev, in120: 29 } }, shops: 1 })).toBe('amzThin');
    expect(thinAmz({ m: { ...big, ev: undefined }, shops: 1 })).toBe('amzThin');          // Keepa の裏付けが無い
    expect(thinAmz({ m: { ...big, real: 0.69, ev: undefined }, shops: 1 })).toBeNull();
    expect(thinAmz({ m: { ...big, ev: undefined }, shops: 2 })).toBeNull();
    expect(weakEv2({ m: { ...big, ev: undefined }, shops: 1, reviews: 50 })).toBe('amzThin');
  });
  it('十分な履歴の品にも効き、順位では割引 0 として扱う', () => {
    const big = { ...m, real: 0.84, ev: { ...ev, in120: 10 } };
    const r = fin2([{ id: 1, genre: 'g', m: big, ser: null, reviews: 300, shops: 1 }]);
    expect(r.get(1)!.weak).toBe('amzThin');
    expect(r.get(1)!.reason).toBe('比べた元の価格が怪しい');
  });
});

import { dedupeRows } from '../src/engine/tiers';
describe('12/5 の表示の誤り', () => {
  const m = { usual: 1000, usualSrc: 'history', low: 900, high: 1100, histDays: 120, real: 0.3, D: 30, Q: 70, P: 50, trap: null, trend: '' } as unknown as Metrics;
  it('いちばん安い Amazon の価格が 3 時間以上古ければ S に置かない（A まで）', () => {
    expect(capTier('S', { m, shops: 2, amzStale: true })).toBe('A');
    expect(capTier('A', { m, shops: 2, amzStale: true })).toBe('A');
    expect(capTier('S', { m, shops: 2 })).toBe('S');
  });
  it('古い品のカードに「確認中」の印（stl）', () => {
    const card = { n: 'x', real: 30, sh: [{ k: 'a', nm: 'Amazon', at: 1 }] };
    const out = JSON.parse(bt([{ id: 1, genre: 'g', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: null, ser: null, reviews: 10, votes: 0, shops: 2, amzStale: true }], null, 1));
    expect(out.items[0].c.stl).toBe(1);
  });
  it('同じ Amazon の商品（ASIN）を指す 2 行は、レビューの多い方だけ残す（Tapo C200 / C210）', () => {
    const row = (id: number, reviews: number, u: string) => ({ id, reviews, card: JSON.stringify({ sh: [{ k: 'a', u }] }) });
    const r = dedupeRows([row(637, 3120, 'https://www.amazon.co.jp/dp/B07YG7RNF2'), row(1545, 977, 'https://www.amazon.co.jp/dp/B07YG7RNF2?tag=x'), row(1551, 280, 'https://www.amazon.co.jp/dp/B0BWCM6JFN')]);
    expect(r.rows.map((x) => x.id)).toEqual([637, 1551]);
    expect(r.dropped.map(([a, b]) => [a.id, b.id])).toEqual([[1545, 637]]);
  });
  it('検索リンク（ex）や ? の後ろだけ違う URL は、同じ品とみなさない（12/5 の事故：全部が 1 品に寄った）', () => {
    const row = (id: number, reviews: number, sh: string, ex: string) => ({ id, reviews, card: JSON.stringify({ sh: [{ k: 'r', u: sh }], ex: [{ nm: 'メルカリ', u: ex }] }) });
    const r = dedupeRows([
      row(1, 10, 'https://hb.afl.rakuten.co.jp/hgc/x/?pc=AAA', 'https://jp.mercari.com/search?keyword=a'),
      row(2, 9, 'https://hb.afl.rakuten.co.jp/hgc/x/?pc=BBB', 'https://jp.mercari.com/search?keyword=b'),
      row(3, 8, 'https://store.shopping.yahoo.co.jp/s/1.html', 'https://jp.mercari.com/search?keyword=c')
    ]);
    expect(r.rows.map((x) => x.id)).toEqual([1, 2, 3]);
    expect(r.dropped).toEqual([]);
  });
  it('カードのレビュー数は、ショップと Keepa の多い方', () => {
    const mk = { ...m, ev: { n: 60, own: 60, in: 50, rc: 406 } };
    const out = JSON.parse(bt([{ id: 1, genre: 'g', metrics: JSON.stringify(mk), card: JSON.stringify({ n: 'x', rc: 0, sh: [{ k: 'a' }] }), ai: null, ser: null, reviews: 0, votes: 0, shops: 1 }], null, 1));
    expect(out.items[0].c.rc).toBe(406);
  });
  it('名前の個数が比べている個数と違えば、作った時のカードでも外す', () => {
    const card = { n: 'グッドイヤー ICE NAVI 7 4本', on: '4本セット 155/65R13 グッドイヤー ICE NAVI 7 スタッドレスタイヤ', sh: [{ k: 'y' }] };
    const out = JSON.parse(bt([{ id: 1, genre: 'g', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: null, ser: null, reviews: 10, votes: 0, shops: 2 }], null, 1));
    expect(out.items[0].c.n).toBe('グッドイヤー ICE NAVI 7');
  });
});

describe('まとめ売り飲料の 1 本あたりが安すぎる品（12/5）', () => {
  const m = { usual: 4000, usualSrc: 'history', low: 3500, high: 4500, histDays: 120, real: 0.3, D: 90, Q: 80, P: 60, trap: null, trend: '' } as unknown as Metrics;
  it('S/A に置かず B、単価（量・個数）を出さず、名前の本数も外す', () => {
    const card = { id: 1, n: 'アサヒ スーパードライ 48本', on: 'アサヒ スーパードライ 350ml 48本', ct: { n: 16800, u: 'ml' }, q: 2, sh: [{ k: 'a', p: 2000 }, { k: 'y', p: 2100 }] };
    expect(capTier('S', { m, shops: 2, packOdd: true })).toBe('B');
    const out = JSON.parse(bt([{ id: 1, genre: 'g', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: JSON.stringify({ kind: 'お酒' }), ser: null, reviews: 100, votes: 0, shops: 2 }], null, 1));
    const c = out.items[0].c;
    expect('SA'.includes(out.items[0].t)).toBe(false);
    expect(c.ct).toBeUndefined();
    expect(c.q).toBeUndefined();
    expect(c.n).toBe('アサヒ スーパードライ');
  });
});

describe('一部サイズのみ（服・バッグ・靴、12/6）', () => {
  const m = { usual: 15000, usualSrc: 'history', low: 6000, high: 16000, histDays: 120, real: 0.6, D: 90, Q: 80, P: 60, trap: null, trend: '' } as unknown as Metrics;
  it('表示の値段の 1.1 倍以内で買える子が、値段の分かる子の半分に満たなければ一部サイズのみ', () => {
    expect(judgeSizes(5963, [5963, 15290, 14800, 0, 0])).toEqual({ priced: 3, ok: 1, partial: true });
    // ちょうど半分は印を付けない
    expect(judgeSizes(5000, [5000, 5400, 9000, 9000]).partial).toBe(false);
    // 兄弟に値段が無い（在庫なし・不明）なら今のまま
    expect(judgeSizes(5963, [5963, 0, 0, 0]).partial).toBe(false);
    expect(judgeSizes(5963, []).partial).toBe(false);
    // 4 色とも同じ値段
    expect(judgeSizes(2490, [2490, 2490, 2490, 2490]).partial).toBe(false);
  });
  it('保存した結果は 48 時間まで使う', () => {
    expect(sizeOddOf({ priced: 5, ok: 1, at: 1000 }, 1000 + 47 * 3600)).toBe(true);
    expect(sizeOddOf({ priced: 5, ok: 1, at: 1000 }, 1000 + 49 * 3600)).toBe(false);
    expect(sizeOddOf({ priced: null, ok: null, at: null }, 1000)).toBe(false);
  });
  it('S/A に置かず B、カードに ps', () => {
    expect(capTier('S', { m, shops: 2, sizeOdd: true })).toBe('B');
    expect(capTier('A', { m, shops: 2, sizeOdd: true })).toBe('B');
    expect(capTier('B', { m, shops: 2, sizeOdd: true })).toBe('B');
    const card = { id: 1, n: 'スニーカー', sh: [{ k: 'a', p: 5963 }, { k: 'y', p: 6100 }] };
    const row = { id: 1, genre: '靴', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: null, ser: null, reviews: 100, votes: 0, shops: 2, fashion: true };
    const on = JSON.parse(bt([{ ...row, sizeOdd: true }], null, 1)).items[0];
    expect(on.c.ps).toBe(1);
    expect('SA'.includes(on.t)).toBe(false);
    expect(JSON.parse(bt([row], null, 1)).items[0].c.ps).toBeUndefined();
  });
  it('兄弟は同じ色のサイズ違いを先に、多ければ端から端まで間引く', () => {
    const k = (asin: string, size: string, color: string) => ({ asin, attrs: [{ dimension: 'サイズ', value: size }, { dimension: 'カラー', value: color }] });
    const kids = [k('OWN', '26', '黒'), ...Array.from({ length: 12 }, (_, i) => k(`B${i}`, String(22 + i / 2), '黒')), k('W1', '26', '白'), k('W2', '27', '白')];
    const s = pickSiblings('OWN', kids, 9);
    expect(s).toHaveLength(9);
    expect(s[0]).toBe('B0');
    expect(s[8]).toBe('B11');
    expect(s.some((a) => a.startsWith('W'))).toBe(false);
    expect(pickSiblings('OWN', [kids[0], kids[1], kids[13]], 9)).toEqual(['B0', 'W1']);
    expect(pickSiblings('X', [], 9)).toEqual([]);
  });
});
describe('同じ名前と値段の別 ASIN（12/6）', () => {
  it('元の商品名と店ごとの値段が同じ別 ASIN は 1 枚（レビューの多い方）', () => {
    const c = (id: number, asin: string, p = 5940) => JSON.stringify({ id, n: 'SUPERGA', on: '3750 LEGGERA', sh: [{ k: 'a', p, u: `https://www.amazon.co.jp/dp/${asin}` }] });
    const rows = [{ id: 3025, card: c(3025, 'B0F1MBWFG6'), reviews: 5 }, { id: 3032, card: c(3032, 'B0F1MB82YY'), reviews: 9 }];
    expect(dedupeRows(rows).rows.map((r) => r.id)).toEqual([3032]);
    expect(dedupeRows(rows, { twins: false }).rows).toHaveLength(2);
    // 値段が違えば別
    expect(dedupeRows([rows[0], { id: 3032, card: c(3032, 'B0F1MB82YY', 6200), reviews: 9 }]).rows).toHaveLength(2);
  });
});

import { mergeVariants } from '../src/engine/tiers';
describe('服・靴のサイズ・色違い（同じ親 ASIN）を 1 行にまとめる', () => {
  const r = (id: number, D: number, reviews: number, parent: string | null, fashion = true): { id: number; metrics: string; reviews: number; parent: string | null; fashion: boolean; vn?: number } => ({ id, metrics: JSON.stringify({ D }), reviews, parent, fashion });
  it('お得の高い方を残し、まとめた数を vn に', () => {
    const out = mergeVariants([r(1, 70, 5, 'P1'), r(2, 90, 3, 'P1'), r(3, 80, 9, 'P1'), r(4, 60, 1, 'P2')]);
    expect(out.map((x) => x.id)).toEqual([2, 4]);
    expect(out[0].vn).toBe(3);
    expect(out[1].vn).toBeUndefined();
  });
  it('お得が同じならレビューの多い方', () => {
    expect(mergeVariants([r(1, 80, 5, 'P1'), r(2, 80, 12, 'P1')]).map((x) => x.id)).toEqual([2]);
  });
  it('服靴でない物・親の分からない物はまとめない', () => {
    const out = mergeVariants([r(1, 80, 5, 'P1', false), r(2, 90, 3, 'P1', false), r(3, 70, 1, null), r(4, 75, 1, null)]);
    expect(out.map((x) => x.id)).toEqual([1, 2, 3, 4]);
  });
});
import { sizeCoreOf, scaleNow } from '../src/engine/scoring';
describe('服・靴のサイズの中央（PR2）', () => {
  const sample = (ps: number[]) => JSON.stringify(ps.map((p, i) => [`A${i}`, p, `サイズ: ${i}`]));
  it('見た子の値段の中央値。表示より安ければ表示のまま、48 時間より古ければ分からない', () => {
    expect(sizeCoreOf({ price: 5000, sample: sample([5000, 9000, 10000]), kids: 12, at: 1000 }, 1000)).toEqual({ ratio: 1.8, core: 9000 });
    expect(sizeCoreOf({ price: 5000, sample: sample([5000, 9000, 10000, 12000]), kids: 12, at: 1000 }, 1000)!.core).toBe(9500);
    expect(sizeCoreOf({ price: 5000, sample: sample([4000, 4500, 5000]), kids: 12, at: 1000 }, 1000)).toEqual({ ratio: 1, core: 5000 });
    expect(sizeCoreOf({ price: 5000, sample: sample([5000, 9000]), kids: 12, at: 1000 }, 1000 + 49 * 3600)).toBeNull();
  });
  it('サイズ違いが無い品は分かったとみなし、兄弟の値段が分からなければ分からない', () => {
    expect(sizeCoreOf({ price: 5000, sample: sample([5000]), kids: 1, at: 1000 }, 1000)).toEqual({ ratio: 1, core: 5000 });
    expect(sizeCoreOf({ price: 5000, sample: sample([5000, 0, 0]), kids: 8, at: 1000 }, 1000)).toBeNull();
    expect(sizeCoreOf({ price: 5000, sample: null, kids: null, at: null }, 1000)).toBeNull();
  });
  it('今の値段を中央に上げて割引とお得を測り直す（式は computeMetrics と同じ）', () => {
    const m = { usual: 10000, usualSrc: 'history', low: 5000, high: 11000, histDays: 120, pct: 0, real: 0.5, D: 90, Q: 70, P: 50, trap: null, trend: '', rec: { since: 200, first: true } } as unknown as Metrics;
    const x = scaleNow(m, 1.6);
    expect(x.real).toBeCloseTo(0.2);
    expect(x.D).toBeLessThan(m.D);
    expect(x.rec).toBeDefined();
    expect(scaleNow(m, 1.95).rec).toBeUndefined();   // 割引 2.5% は最安の記録なし
    expect(scaleNow(m, 1)).toBe(m);
    // 1.1 倍を超えたら過去の中の位置を使わず割引だけで（表示のサイズが最安でも、中央の値段の位置は分からない）
    expect(scaleNow(m, 1.6).D).toBeCloseTo(0.85 * 50);
    expect(scaleNow(m, 1.05).D).toBeGreaterThan(0.85 * 100 * 0.5);
  });
  it('サイズを確かめていない服・靴は S に置かず A まで', () => {
    const m = { usual: 10000, usualSrc: 'history', low: 5000, high: 11000, histDays: 120, real: 0.5, D: 90, Q: 70, P: 50, trap: null, trend: '' } as Metrics;
    expect(capTier('S', { m, shops: 2, sizeUnseen: true })).toBe('A');
    expect(capTier('A', { m, shops: 2, sizeUnseen: true })).toBe('A');
  });
  it('カードにサイズの中央の値段 cs を出し、割引は測り直した値。表示の 1.1 倍を超えれば「一部サイズのみ」', () => {
    const m = { usual: 10000, usualSrc: 'history', low: 5000, high: 11000, histDays: 120, real: 0.2, D: 60, Q: 70, P: 50, trap: null, trend: '' } as Metrics;
    const card = { id: 1, n: 'スニーカー', real: 50, sh: [{ k: 'a', p: 5000 }] };
    const row = { id: 1, genre: '靴', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: null, ser: null, reviews: 100, votes: 0, shops: 2, fashion: true };
    const c = JSON.parse(bt([{ ...row, cs: 8000 }], null, 1)).items[0].c;
    expect([c.cs, c.real, c.ps]).toEqual([8000, 20, 1]);
    expect(JSON.parse(bt([{ ...row, cs: 5200 }], null, 1)).items[0].c.ps).toBeUndefined();
  });
});

describe('服・靴の売れた日の価格（記録だけ）', () => {
  it('比べる期間の売れた日だけの中央値と日数', () => {
    const hist: [number, number][] = [[10, 9000], [11, 5000], [12, 6000], [13, 9000], [40, 4000], [50, 3000]];
    expect(soldOf(hist, [11, 12, 40, 50, 99], [10, 45])).toEqual({ n: 3, med: 5000 });
  });
  it('売れた日が期間に無ければ null', () => {
    expect(soldOf([[10, 9000]], [5], [10, 45])).toBeNull();
  });
});

import { soldUsual } from '../src/engine/scoring';
describe('服・靴：売れたと見られる日の値段の中央値で普段の価格を抑える', () => {
  const m0 = { usual: 10000, usualSrc: 'history', low: 6000, high: 12000, histDays: 120, real: 0.4, D: 90, Q: 70, P: 50, trap: null, trend: '', rec: { since: 120, first: true }, ub: { how: 'win', n: 60 }, sold: { n: 8, med: 7000 } } as unknown as Metrics;
  it('売れた日が 5 日以上で、中央値の方が安ければ普段をそれに下げ、割引を測り直す。根拠の種類は変えない', () => {
    const m = soldUsual(m0);
    expect(m.usual).toBe(7000);
    expect(m.real).toBeCloseTo(1 - 6000 / 7000);
    expect(m.D).toBeLessThan(m0.D);
    expect(m.ub).toEqual({ how: 'win', n: 60, sold: 8 });
    expect(m.rec).toBeDefined();
  });
  it('売れた日が少ない・中央値の方が高い・相場基準・見せかけなら変えない', () => {
    const few = { ...m0, sold: { n: 4, med: 7000 } } as Metrics; expect(soldUsual(few)).toBe(few);
    const hi = { ...m0, sold: { n: 9, med: 11000 } } as Metrics; expect(soldUsual(hi)).toBe(hi);
    const mk = { ...m0, usualSrc: 'market' } as Metrics; expect(soldUsual(mk)).toBe(mk);
    const tp = { ...m0, trap: { kind: 'hike', weeks: 1 } } as Metrics; expect(soldUsual(tp)).toBe(tp);
    const none = { ...m0, sold: undefined } as Metrics; expect(soldUsual(none)).toBe(none);
  });
  it('下げた普段で割引が 5% を切れば最安の記録を外す', () => {
    const m = soldUsual({ ...m0, real: 0.35, sold: { n: 6, med: 6700 } } as Metrics);
    expect(m.real).toBeLessThan(0.05);
    expect(m.rec).toBeUndefined();
  });
  it('カードの普段・割引・根拠を下げた普段に合わせる', () => {
    const m = soldUsual(m0);
    const card = { n: 'x', usual: 10000, real: 40, rec: '過去最安', ub: { how: 'win', n: 60 }, sh: [{ k: 'a', p: 6000 }] };
    const out = JSON.parse(bt([{ id: 1, genre: 'g', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: null, ser: null, reviews: 10, votes: 0, shops: 2, su: true }], null, 1));
    const c = out.items[0].c;
    expect(c.usual).toBe(7000);
    expect(c.real).toBe(14);
    expect(c.ub).toEqual({ how: 'win', n: 60, sold: 8 });
    expect(c.rec).toBe('過去最安');
  });
});
