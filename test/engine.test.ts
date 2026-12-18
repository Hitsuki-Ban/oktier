// エンジンがドメインに依存していないこと、別ドメイン（ゲームセールなど）でもそのまま使えることを確かめる
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTiers, computeMetrics, detectFromPeriods, makeCard, scoringConfig, type BuildRow, type SellerBest } from '../src/engine';

describe('エンジンの独立性', () => {
  it('src/engine は domains・lib・Cloudflare 層を import しない', () => {
    const dir = join(__dirname, '../src/engine');
    for (const f of readdirSync(dir)) {
      const src = readFileSync(join(dir, f), 'utf8');
      const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      for (const i of imports) expect(i, `${f} が ${i} を import している`).toMatch(/^\.\/[a-z]+$/);
    }
  });
});

describe('別ドメインの例：ゲームセール（評価は「好評率 %」）', () => {
  // ゲームの評価は 0〜100 の好評率。品質 Q の尺度だけ変える
  const cfg = scoringConfig({ quality: { priorMean: 75, priorWeight: 500, floor: 60, span: 35 }, labels: { old: '旧版（完全版あり）', new: '最新作' } });
  const today = 3000;
  const w = { baseline: [today - 90, today - 28] as const, pre: [today - 28, today] as const };
  const hist: [number, number][] = Array.from({ length: 120 }, (_, i) => [today - 120 + i, 6980]);
  const store = (seller: string, label: string, price: number): SellerBest => ({ seller, label, price, points: 0, ship: 0, shipKnown: true, url: `https://example.com/${seller}`, offersN: 1 });

  it('同じ関数で D/Q/Tier が出る', () => {
    const sellers = [{ ...store('s1', 'ストアA', 3490), at: 1_700_000_000 }, store('s2', 'ストアB', 3980)];
    const m = computeMetrics({ hist: [...hist, [today, 3490]], today, now: 3490, nowBody: 3490, rating: 93, reviews: 20000, windows: w }, cfg);
    expect(m.real).toBeCloseTo(0.5);
    expect(m.Q).toBeGreaterThan(80);
    const card = makeCard({ id: 1, key: 'game-1', title: 'テストゲーム', rootGenre: 'RPG', firstSeen: 0, now: today * 86400, reviews: 20000, rating: 93, sellers, hist, m });
    const row: BuildRow = { id: 1, genre: 'RPG', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: null, ser: 'old', reviews: 20000, votes: 0 };
    const out = JSON.parse(buildTiers([row], null, 0, { scoring: cfg }));
    expect(out.items[0].t).toMatch(/[SAB]/);
    expect(out.items[0].why).toContain('旧版（完全版あり）');
    expect(out.items[0].c.sh.map((s: { nm: string }) => s.nm)).toEqual(['ストアA', 'ストアB']);
    expect(out.items[0].c.sh.map((s: { at?: number }) => s.at)).toEqual([1_700_000_000, undefined]);   // 価格のもとのデータの時刻
  });

  it('取り直した時刻（lr）は refreshTime のときだけ一覧に載る（ゲーム版の「○時間前に確認」用。本体の一覧は変わらない）', () => {
    const m = computeMetrics({ hist: [...hist, [today, 3490]], today, now: 3490, nowBody: 3490, rating: 93, reviews: 20000, windows: w }, cfg);
    const card = makeCard({ id: 1, key: 'game-1', title: 'テストゲーム', rootGenre: 'RPG', firstSeen: 0, now: today * 86400, reviews: 20000, rating: 93, sellers: [store('steam', 'Steam', 3490)], hist, m });
    const row: BuildRow = { id: 1, genre: 'RPG', metrics: JSON.stringify(m), card: JSON.stringify(card), ai: null, ser: 'old', reviews: 20000, votes: 0, lr: 1_800_000_123 };
    expect(JSON.parse(buildTiers([row], null, 0, { scoring: cfg, refreshTime: true })).items[0].lr).toBe(1_800_000_123);
    const plain = buildTiers([row], null, 0, { scoring: cfg });
    expect(JSON.parse(plain).items[0].lr).toBeUndefined();
    expect(plain).toBe(buildTiers([{ ...row, lr: undefined }], null, 0, { scoring: cfg }));   // 本体（refreshTime なし）は lr があっても一字も変わらない
    expect(JSON.parse(buildTiers([{ ...row, lr: 0 }], null, 0, { scoring: cfg, refreshTime: true })).items[0].lr).toBeUndefined();
  });

  it('セール名の付け方はドメインが渡す', () => {
    const now = 1_800_000_000;
    const evs = detectFromPeriods([{ origin: 'store-a', start: now - 86400, end: now + 5 * 86400, n: 40 }], now, (o) => `${o} のウィンターセール`);
    expect(evs[0].name).toBe('store-a のウィンターセール');
  });
});
