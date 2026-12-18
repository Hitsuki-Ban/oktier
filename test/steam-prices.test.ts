import { describe, expect, it } from 'vitest';
import { parsePrices, pickRegion, priceUrl, refreshPrices } from '../src/domains/steam/prices';
import { regionOf } from '../src/index';

const tiers = (n: number) => JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ t: 'S', c: { key: `steam:${i + 1}` } })) });
const reply = (ids: number[], cur: string, fin = 999) =>
  Object.fromEntries(ids.map((id) => [id, { success: true, data: { price_overview: { currency: cur, initial: fin * 4, final: fin, discount_percent: 75 } } }]));
const idsOf = (url: string) => new URL(url).searchParams.get('appids')!.split(',').map(Number);
const ccOf = (url: string) => new URL(url).searchParams.get('cc');

describe('ゲーム版の米国・中国の値段', () => {
  it('値段の国の初期値：日米中はその国、ほかは米国', () => {
    expect(regionOf('JP')).toBe('JP');
    expect(regionOf('CN')).toBe('CN');
    expect(regionOf('US')).toBe('US');
    expect(regionOf('DE')).toBe('US');
    expect(regionOf(undefined)).toBe('US');
  });

  it('appdetails のまとめ取りの返事から値段・売っていない・値段なし', () => {
    const r = {
      1: { success: true, data: { price_overview: { currency: 'USD', initial: 1999, final: 499, discount_percent: 75 } } },
      2: { success: false },
      3: { success: true, data: [] },
      4: { success: true, data: { price_overview: { currency: 'USD', initial: 999, final: 999, discount_percent: 0 } } }
    };
    expect(parsePrices(r, [1, 2, 3, 4, 5])).toEqual({ cur: 'USD', items: { 1: [499, 1999, 75], 2: 0, 3: -1, 4: [999, 999, 0] } });
    expect(priceUrl([1, 2], 'CN')).toContain('cc=CN');
    expect(priceUrl([1, 2], 'CN')).toContain('filters=price_overview');
  });

  it('画面には 1 か国分だけ返す。無ければ空', () => {
    const raw = JSON.stringify({ v: 1, at: 5, r: { US: { cur: 'USD', items: { 1: [499, 1999, 75] } } } });
    expect(pickRegion(raw, 'US')).toEqual({ v: 1, cc: 'US', cur: 'USD', at: 5, items: { 1: [499, 1999, 75] } });
    expect(pickRegion(raw, 'CN')).toEqual({ v: 1, cc: 'CN', cur: null, at: null, items: {} });
    expect(pickRegion('{壊れた', 'US').items).toEqual({});
  });

  it('100 本ずつまとめて国ごとに取り、変わったときだけ 1 回書く', async () => {
    const urls: string[] = [];
    const puts: string[] = [];
    const opts = {
      tiersJson: tiers(150), gapMs: 0, deadline: Date.now() + 60_000, nowSec: 100, sleep: async () => {},
      fetchJson: async (url: string) => { urls.push(url); return reply(idsOf(url), ccOf(url) === 'US' ? 'USD' : 'CNY'); },
      put: async (v: string) => { puts.push(v); }
    };
    const r = await refreshPrices({ ...opts, current: null });
    expect(urls).toHaveLength(4);
    expect(urls.map(ccOf)).toEqual(['US', 'US', 'CN', 'CN']);
    expect(idsOf(urls[0])).toHaveLength(100);
    expect(r).toMatchObject({ shown: 150, regions: { US: 150, CN: 150 }, wrote: true });
    expect(puts).toHaveLength(1);
    const s = JSON.parse(puts[0]);
    expect(s.r.US.cur).toBe('USD');
    expect(s.r.CN.items['150']).toEqual([999, 3996, 75]);
    // 同じ値段なら書かない（取った時刻だけ違っても）
    const again = await refreshPrices({ ...opts, current: puts[0], nowSec: 200 });
    expect(again.wrote).toBe(false);
    expect(puts).toHaveLength(1);
  });

  it('途中で止まった国は前の値を残し、後の国は取りにいかない', async () => {
    const before = JSON.stringify({ v: 1, at: 1, r: { US: { cur: 'USD', items: { 1: [100, 100, 0] } }, CN: { cur: 'CNY', items: { 1: [700, 700, 0] } } } });
    const puts: string[] = [];
    let n = 0;
    const r = await refreshPrices({
      tiersJson: tiers(150), current: before, gapMs: 0, deadline: Date.now() + 60_000, nowSec: 100, sleep: async () => {},
      fetchJson: async (url: string) => { if (++n === 2) throw new Error('HTTP 429'); return reply(idsOf(url), 'USD'); },
      put: async (v: string) => { puts.push(v); }
    });
    expect(n).toBe(2);
    expect(r.failed).toContain('429');
    expect(r.wrote).toBe(false);
    expect(puts).toHaveLength(0);
  });

  it('画面に何も無ければ何もしない', async () => {
    const r = await refreshPrices({
      tiersJson: null, current: null, gapMs: 0, deadline: Date.now() + 60_000, nowSec: 1,
      fetchJson: async () => { throw new Error('呼ばない'); }, put: async () => { throw new Error('書かない'); }
    });
    expect(r).toMatchObject({ shown: 0, wrote: false });
  });
});
