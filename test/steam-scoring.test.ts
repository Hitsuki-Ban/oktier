import { describe, expect, it } from 'vitest';
import { finalize, scoringConfig, type Metrics, type Scored } from '../src/engine/scoring';
import { GAME_TIER, gameTier, isLaunchDiscount, LAUNCH_REASON, rankGames, rankScore } from '../src/domains/steam/scoring';
import { createSteamDomain } from '../src/domains/steam';

const base = { reviews: 1000, discount: 80, atRecord: false, histDays: 0, launch: false };
const NOW = 1_800_000_000;
const m = (low: number, histDays: number, pct?: number) => ({ low, histDays, pct, real: 0, D: 0, Q: 0, P: 0, usual: 1000, usualSrc: 'history', high: 1000, trap: null, trend: '' }) as unknown as Metrics;
const item = (id: number, card: object, mm = m(1, 0)): Scored => ({ id, genre: 'ゲーム', m: mm, ser: null, reviews: 0, card: JSON.stringify(card) });

describe('ゲーム版の Tier', () => {
  it('S：好評率 80%・レビュー 500 件以上で、記録が無いうちは割引 75% 以上', () => {
    expect(gameTier({ ...base, rating: 80, reviews: 500, discount: 75 }).tier).toBe('S');
    expect(gameTier({ ...base, rating: 80, reviews: 500, discount: 74 }).tier).toBe('A');
    expect(gameTier({ ...base, rating: 79, reviews: 500, discount: 90 }).tier).toBe('A');
    expect(gameTier({ ...base, rating: 90, reviews: 499, discount: 90 }).tier).toBe('A');
  });
  it('S：記録があれば、自前の記録の最安以上の割引（割引率は問わない）', () => {
    const d = GAME_TIER.recordMinDays;
    expect(gameTier({ ...base, rating: 85, discount: 30, atRecord: true, histDays: d }).tier).toBe('S');
    expect(gameTier({ ...base, rating: 85, discount: 90, atRecord: false, histDays: d }).tier).toBe('A');
  });
  it('A：好評率 70%・レビュー 100 件・割引 50% 以上', () => {
    expect(gameTier({ ...base, rating: 70, reviews: 100, discount: 50 }).tier).toBe('A');
    expect(gameTier({ ...base, rating: 70, reviews: 100, discount: 49 }).tier).toBe('C');
  });
  it('アリ？（B）：大きな割引なのに評価が割れている・レビューが少ない', () => {
    expect(gameTier({ ...base, rating: 60, discount: 80 })).toEqual({ tier: 'B', reason: '大きな割引・評価が割れている' });
    expect(gameTier({ ...base, rating: 95, reviews: 40, discount: 80 })).toEqual({ tier: 'B', reason: '大きな割引・レビューが少ない' });
    expect(gameTier({ ...base, rating: 60, discount: 30 }).tier).toBe('C');
  });
  it('発売 30 日以内・割引 40% 以下は S・A に入れず、印を付ける', () => {
    expect(isLaunchDiscount(NOW - 10 * 86400, NOW, 40)).toBe(true);
    expect(isLaunchDiscount(NOW - 10 * 86400, NOW, 41)).toBe(false);
    expect(isLaunchDiscount(NOW - 31 * 86400, NOW, 20)).toBe(false);
    expect(isLaunchDiscount(undefined, NOW, 20)).toBe(false);
    expect(gameTier({ ...base, rating: 95, discount: 30, atRecord: true, histDays: 99, launch: true })).toEqual({ tier: 'C', reason: LAUNCH_REASON });
  });
  it('カードから読む：割引は定価と今の値段、記録は 180 日の最安', () => {
    const fin = rankGames([
      item(1, { r: 92, rc: 5000, list: 4000, sh: [{ p: 800 }] }),                       // 80% → S
      item(2, { r: 92, rc: 5000, list: 4000, sh: [{ p: 3000 }], rel: NOW - 5 * 86400 }), // 25%・発売 5 日 → 印
      item(3, { r: 88, rc: 900, list: 2000, sh: [{ p: 1400 }] }, m(1400, 40, 0)),        // 30%・過去に今より安い日が無い → S
      item(4, { r: 55, rc: 300, list: 2000, sh: [{ p: 600 }] })                          // 70%・賛否両論 → アリ？
    ], undefined, NOW);
    expect([1, 2, 3, 4].map((i) => fin.get(i)!.tier)).toEqual(['S', 'C', 'S', 'B']);
    expect(fin.get(2)!.launch).toBe(true);
    expect(fin.get(1)!.launch).toBeUndefined();
  });
  it('記録の最安は今日を除いて比べる（m.low は今日を含むので、それだけでは S にしない）', () => {
    const c = { r: 92, rc: 5000, list: 2000, sh: [{ p: 1000 }] }; // 50%
    const fin = rankGames([item(1, c, m(1000, 40, 20)), item(2, c, m(1000, 40, 0)), item(3, c, m(1000, 40))], undefined, NOW);
    expect([1, 2, 3].map((i) => fin.get(i)!.tier)).toEqual(['A', 'S', 'A']);
  });
  it('並びの点：割引・好評率が同じなら、レビューの多い作品が上（10 万件で満点）', () => {
    expect(rankScore(90, 90, 100_000)).toBeCloseTo(92);
    expect(rankScore(90, 90, 1_000)).toBeCloseTo(84);
    // 12/14 の本番の例：レビュー 720 件・98%・90% 引きより、5.4 万件・97%・90% 引きが上
    expect(rankScore(90, 97, 54_000)).toBeGreaterThan(rankScore(90, 98, 720));
    // 84% 引き・90%・5.5 万件は、95% 引き・88%・770 件より上
    expect(rankScore(84, 90, 55_000)).toBeGreaterThan(rankScore(95, 88, 770));
  });
  it('Steam ドメインの設定を通すと finalize がゲーム版の決め方になる', () => {
    const cfg = scoringConfig(createSteamDomain().scoring);
    const fin = finalize([item(1, { r: 92, rc: 5000, list: 4000, sh: [{ p: 800 }] })], cfg);
    expect(fin.get(1)!.tier).toBe('S');
  });
});

import { jstDayStart } from '../src/domains/steam';
describe('Steam の見た時刻の丸め', () => {
  it('日本時間の 0 時に丸める（UTC 15 時で変わり、UTC 0 時では変わらない）', () => {
    const jst0 = Date.UTC(2026, 11, 10, 15) / 1000; // 12/11 0:00 JST
    expect(jstDayStart(jst0)).toBe(jst0);
    expect(jstDayStart(jst0 + 9 * 3600 - 1)).toBe(jst0);   // 12/11 8:59 JST（UTC 23:59）
    expect(jstDayStart(jst0 + 9 * 3600 + 60)).toBe(jst0);  // UTC 0 時を過ぎても同じ
    expect(jstDayStart(jst0 - 1)).toBe(jst0 - 86400);
  });
});

import { d1BudgetOf } from '../src/node/crawl';
describe('D1 書き込みの上限（日付で切り替え）', () => {
  it('書いた日だけその値、ほかの日は普段の値', () => {
    const by = '2026-12-17=50000';
    expect(d1BudgetOf('66000', by, '2026-12-16')).toBe(66000);
    expect(d1BudgetOf('66000', by, '2026-12-17')).toBe(50000);
    expect(d1BudgetOf('70000', by, '2026-12-18')).toBe(70000);
    expect(d1BudgetOf('15000', '2026-12-17=35000, 2026-12-24 = 20000', '2026-12-24')).toBe(20000);
    expect(d1BudgetOf('15000', '', '2026-12-17')).toBe(15000);
    expect(d1BudgetOf('15000', '2026-12-17=abc', '2026-12-17')).toBe(15000);
    expect(d1BudgetOf(undefined, undefined, '2026-12-17')).toBe(85000);
  });
});
