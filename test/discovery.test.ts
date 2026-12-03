import { describe, expect, it } from 'vitest';
import { GENRES, YAHOO_QUERIES, wordsFor } from '../src/domains/shopping/genres';
import { chunk } from '../src/jobs';

describe('探索の範囲', () => {
  it('総合以外の全ジャンルに検索語があり、全体で 200 語以上', () => {
    const missing = GENRES.filter((g) => !g.broad && !YAHOO_QUERIES[g.id]?.length).map((g) => g.name);
    expect(missing).toEqual([]);
    expect(Object.values(YAHOO_QUERIES).flat().length).toBeGreaterThanOrEqual(200);
  });
  it('回ごとに違う言葉を順番に使い、一巡すると戻る', () => {
    const id = '562637';
    const n = YAHOO_QUERIES[id].length;
    const seen = new Set<string>();
    for (let slot = 0; slot < n; slot++) for (const w of wordsFor(id, slot, 2)) seen.add(w);
    expect(seen.size).toBe(n);
    expect(wordsFor('0', 1, 2)).toEqual([]);
  });
});

describe('ジョブのまとめ方', () => {
  it('JOB_BATCH 件ずつに分ける', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([1, 2], 0)).toEqual([[1], [2]]);
  });
});
