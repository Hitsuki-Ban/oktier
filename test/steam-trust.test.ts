import { describe, expect, it } from 'vitest';
import { parseSearchHtml } from '../src/domains/steam/api';
import { keyGapSignals, trustTarget } from '../src/domains/steam/trust';
import { GAME_TIER, gameTier, rankGames, TRUST_REASON } from '../src/domains/steam/scoring';
import type { Metrics, Scored } from '../src/engine/scoring';

const q = (pos: number, n: number) => ({ total_positive: pos, total_reviews: n });

describe('レビューの付き方（キー経由との差）', () => {
  it('キー経由が少なければ比べない', () => {
    expect(keyGapSignals(q(700, 1000), q(29, 29))).toBe(0);
  });
  it('割合 15% 以上・差 12 ポイント以上で 1 つ', () => {
    expect(keyGapSignals(q(700, 1000), q(170, 200))).toBe(1);   // 割合 17%・70% と 85%（差 15）
    expect(keyGapSignals(q(700, 1000), q(160, 200))).toBe(0);   // 差 10
  });
  it('差が小さい・キー経由の方が低いなら 0', () => {
    expect(keyGapSignals(q(800, 1000), q(170, 200))).toBe(0);
    expect(keyGapSignals(q(900, 1000), q(100, 200))).toBe(0);
  });
  it('割合 30% 以上・差 20 ポイント以上で 2 つ', () => {
    expect(keyGapSignals(q(600, 1000), q(490, 500))).toBe(2);
    expect(keyGapSignals(q(600, 1000), q(190, 200))).toBe(1);   // 割合 17% なので 1 つ止まり
  });
  it('確かめる対象は S・A になりうる品だけ', () => {
    expect(trustTarget({ rating: 85, reviews: 600, discount: 10 })).toBe(true);
    expect(trustTarget({ rating: 72, reviews: 150, discount: 50 })).toBe(true);
    expect(trustTarget({ rating: 72, reviews: 150, discount: 40 })).toBe(false);
    expect(trustTarget({ rating: 60, reviews: 9000, discount: 90 })).toBe(false);
  });
});

describe('Tier への反映', () => {
  const base = { rating: 92, reviews: 5000, discount: 80, atRecord: false, histDays: 0, launch: false };
  it('1 つ：S に置かない（A）', () => {
    expect(gameTier({ ...base, trust: 1 }).tier).toBe('A');
    expect(gameTier({ ...base, trust: 0 }).tier).toBe('S');
  });
  it('2 つ以上：大きな割引ならアリ？、そうでなければ C。理由は一言', () => {
    expect(gameTier({ ...base, trust: 2 })).toEqual({ tier: 'B', reason: TRUST_REASON });
    expect(gameTier({ ...base, discount: 30, trust: 2 })).toEqual({ tier: 'C', reason: TRUST_REASON });
  });
  it('S は sMax 本まで。超えた分は A', () => {
    const m = { low: 1, histDays: 0, pct: 0, real: 0, D: 0, Q: 0, P: 0, usual: 1000, usualSrc: 'history', high: 1000, trap: null, trend: '' } as unknown as Metrics;
    const items: Scored[] = Array.from({ length: GAME_TIER.sMax + 5 }, (_, i) => ({ id: i + 1, genre: 'ゲーム', m, ser: null, reviews: 1000, card: JSON.stringify({ r: 80 + (i % 15), rc: 1000, list: 1000, sh: [{ p: 200 }] }) }));
    const fin = rankGames(items, undefined, 1_800_000_000);
    const tiers = [...fin.values()].map((f) => f.tier);
    expect(tiers.filter((t) => t === 'S').length).toBe(GAME_TIER.sMax);
    expect(tiers.filter((t) => t === 'A').length).toBe(5);
    // 残るのは好評率の高い方
    const lowestS = Math.min(...[...fin.entries()].filter(([, f]) => f.tier === 'S').map(([id]) => 80 + ((id - 1) % 15)));
    const highestA = Math.max(...[...fin.entries()].filter(([, f]) => f.tier === 'A').map(([id]) => 80 + ((id - 1) % 15)));
    expect(lowestS).toBeGreaterThanOrEqual(highestA);
  });
});

describe('検索の行のタグ', () => {
  it('data-ds-tagids を読む（&quot; のままでも）', () => {
    const html = `<a href="https://store.steampowered.com/app/10/x/" data-ds-appid="10" data-ds-tagids="[1743,4736,19,1775,3878,4085,3859]" class="search_result_row"><span class="title">A</span></a>`
      + `<a href="https://store.steampowered.com/app/11/y/" data-ds-appid="11" data-ds-tagids="&quot;[122,4182]&quot;"><span class="title">B</span></a>`
      + `<a href="https://store.steampowered.com/app/12/z/" data-ds-appid="12"><span class="title">C</span></a>`;
    const r = parseSearchHtml(html);
    expect(r[0].tags).toEqual([1743, 4736, 19, 1775, 3878, 4085, 3859]);
    expect(r[1].tags).toEqual([122, 4182]);
    expect(r[2].tags).toBeUndefined();
  });
});
