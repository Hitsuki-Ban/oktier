import { describe, expect, it } from 'vitest';
import { buildRecap, dayIndex, moveOf } from '../src/engine';
import { recapKeyOf, storeRecap } from '../src/pipeline';
import { siteState, type SaleEvent } from '../src/engine/sale';
import type { Env } from '../src/env';

const D = 86400;
const END = 1796655540; // 2026-12-07 23:59 JST
const d0 = dayIndex(END - 1);
const BF: SaleEvent = { id: 1, name: 'BF', origin: null, start: END - 8 * D, end: END, source: 'manual', confidence: 1 };

describe('buildRecap（答え合わせ）', () => {
  const hists = new Map<number, [number, number][]>([
    [10, [[d0 - 1, 1000], [d0, 800], [d0 + 1, 1000], [d0 + 2, 1000]]], // S：値上がり
    [11, [[d0, 800], [d0 + 1, 810], [d0 + 2, 700]]],                     // S：1 日後は同じ、2 日後に下がった
    [12, [[d0, 500]]],                                                    // A：終わった後の記録なし（未確認）
    [13, [[d0 - 3, 900], [d0, 900], [d0 + 2, 900]]]                      // TRAP：同じ
  ]);
  const picks = [{ id: 10, t: 'S' as const }, { id: 11, t: 'S' as const }, { id: 12, t: 'A' as const }, { id: 13, t: 'T' as const }];
  const r = buildRecap({ id: 1, end: END }, picks, hists, END + 2 * D);

  it('いまの集計', () => {
    expect(r.day).toBe(2);
    expect(r.now.S).toMatchObject({ n: 2, up: 1, same: 0, down: 1 });
    expect(r.now.A).toMatchObject({ n: 0 });
    expect(r.now.T).toMatchObject({ n: 1, same: 1 });
    expect(r.items[10]).toEqual(['S', 800, 1000, 2]);
    expect(r.items[12]).toEqual(['A', 500, null, null]);
  });
  it('時点ごと：来た時点だけ', () => {
    expect(Object.keys(r.days)).toEqual(['1']);
    expect(r.days[1]!.S).toMatchObject({ n: 2, up: 1, same: 1, down: 0, med: 13 });
  });
  it('5% 未満は同じ', () => {
    expect(moveOf(1000, 1049)).toBe('same');
    expect(moveOf(1000, 1050)).toBe('up');
    expect(moveOf(1000, 950)).toBe('down');
  });
});

describe('storeRecap', () => {
  it('終了時点の一覧の S・A・TRAP を読み、変わったときだけ書く', async () => {
    const m = new Map<string, string>([['final:1', JSON.stringify({ final: END, items: [{ t: 'S', c: { id: 10 } }, { t: 'B', c: { id: 99 } }] })]]);
    const KV = { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } };
    let asked: unknown[] = [];
    const DB = { prepare: () => ({ bind: (...a: unknown[]) => { asked = a; return { all: async () => ({ results: [{ id: 10, hist: JSON.stringify([[d0, 800], [d0 + 1, 1000]]) }] }) }; } }) };
    const env = { KV, DB } as unknown as Env;
    const st = siteState([BF], END + D + 60);
    const msg = await storeRecap(env, st, END + D + 60);
    expect(asked).toEqual([10]);
    expect(msg).toContain('S 1↑');
    const first = m.get(recapKeyOf(1))!;
    expect(JSON.parse(first).items[10]).toEqual(['S', 800, 1000, 1]);
    expect(await storeRecap(env, st, END + D + 120)).toContain('変わらず');
    expect(m.get(recapKeyOf(1))).toBe(first);
  });
});
