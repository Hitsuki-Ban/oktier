import { describe, expect, it } from 'vitest';
import { saleName } from '../src/domains/shopping/saleNames';
import { currentSale, detectFromIndex, detectFromPeriods, mergeEvent, siteMode, windows, type SaleEvent } from '../src/engine/sale';

const t = (s: string) => Math.floor(Date.parse(s) / 1000);
const now = t('2026-12-03T13:00:00+09:00');

describe('期間の手がかりからセールを検出', () => {
  it('多くの出品が同じ終了時刻を持てば、それをセールの終了とみなす', () => {
    const start = t('2026-11-27T00:00:00+09:00');
    const end = t('2026-12-07T23:59:00+09:00');
    const evs = detectFromPeriods([
      { origin: 'y', start, end, n: 40 },
      { origin: 'y', start: t('2026-12-01T00:00:00+09:00'), end: t('2026-12-05T00:00:00+09:00'), n: 6 },
      { origin: 'r', start: t('2026-12-02T10:00:00+09:00'), end: t('2026-12-03T23:59:00+09:00'), n: 3 }
    ], now, saleName);
    expect(evs).toHaveLength(1);
    const ev = evs[0];
    expect(ev?.end).toBe(end);
    expect(ev?.start).toBe(start);
    expect(ev?.name).toBe('BLACK FRIDAY');
    expect(ev?.source).toBe('period');
  });
  it('ショップごとに別のセールとして見つける（開催中の Yahoo! と明日からの楽天）', () => {
    const evs = detectFromPeriods([
      { origin: 'y', start: t('2026-11-27T00:00:00+09:00'), end: t('2026-12-07T23:59:00+09:00'), n: 32 },
      { origin: 'r', start: t('2026-12-04T20:00:00+09:00'), end: t('2026-12-11T01:59:00+09:00'), n: 32 }
    ], now, saleName);
    expect(evs.map((e) => [e.origin, e.name])).toEqual([['y', 'BLACK FRIDAY'], ['r', '楽天スーパーSALE']]);
    const s = currentSale(evs, now);
    expect([s?.origin, s?.status]).toEqual(['y', 'active']);
  });
  it('手がかりが少なすぎる・ばらばらなら検出しない', () => {
    expect(detectFromPeriods([{ origin: 'y', start: now - 3600, end: now + 86400, n: 3 }], now, saleName)).toEqual([]);
  });
  it('終わったもの・長すぎる期間は無視', () => {
    expect(detectFromPeriods([{ origin: 'y', start: now - 10 * 86400, end: now - 3600, n: 100 }], now, saleName)).toEqual([]);
    expect(detectFromPeriods([{ origin: 'y', start: now - 86400, end: now + 60 * 86400, n: 100 }], now, saleName)).toEqual([]);
  });
});

describe('値下がり指数からセール開始を推定', () => {
  it('普段の 2 倍以上に跳ねた日を開始日にする', () => {
    const days = Array.from({ length: 20 }, (_, i) => ({
      day: `2026-11-${String(i + 10).padStart(2, '0')}`,
      tracked: 400,
      discounted: i >= 17 ? 140 : 30
    }));
    const ev = detectFromIndex(days, saleName);
    expect(ev?.start).toBe(t('2026-11-27T00:00:00+09:00'));
    expect(ev?.end).toBeNull();
  });
  it('跳ねていなければ検出しない', () => {
    const days = Array.from({ length: 20 }, (_, i) => ({ day: `2026-11-${String(i + 10).padStart(2, '0')}`, tracked: 400, discounted: 30 }));
    expect(detectFromIndex(days, saleName)).toBeNull();
  });
});

describe('表示するセールの選び方', () => {
  const ev = (o: Partial<SaleEvent>): SaleEvent => ({ name: 'x', start: now - 86400, end: now + 86400, source: 'period', confidence: 0.5, ...o });
  it('開催中の中では手動登録を優先', () => {
    const s = currentSale([ev({ name: 'auto' }), ev({ name: 'manual', source: 'manual' })], now);
    expect(s?.name).toBe('manual');
    expect(s?.status).toBe('active');
  });
  it('開催中が無ければ 7 日以内に始まるものを予告', () => {
    expect(currentSale([ev({ start: now + 2 * 86400, end: now + 5 * 86400 })], now)?.status).toBe('upcoming');
    expect(currentSale([ev({ start: now + 9 * 86400, end: now + 12 * 86400 })], now)).toBeNull();
  });
  it('同じセールは更新、違うセールは追加', () => {
    const existing = [ev({ id: 1, origin: 'y', end: now + 3600 })];
    expect(mergeEvent(existing, ev({ origin: 'y', end: now + 7200 })).update?.id).toBe(1);
    expect(mergeEvent(existing, ev({ origin: 'r' })).insert).toBeTruthy();
    // 指数だけの検出で、期間つきの検出を上書きしない
    expect(mergeEvent(existing, ev({ origin: 'y', source: 'index', end: null }))).toEqual({});
  });
});

describe('名前と比較期間', () => {
  it('時期とショップから名前を付ける', () => {
    expect(saleName('r', t('2026-12-04T20:00:00+09:00'))).toBe('楽天スーパーSALE');
    expect(saleName('r', t('2026-11-21T20:00:00+09:00'))).toBe('BLACK FRIDAY');
    expect(saleName('y', t('2026-12-01T00:00:00+09:00'))).toBe('BLACK FRIDAY');
    expect(saleName('r', t('2026-12-15T20:00:00+09:00'))).toBe('楽天スーパーSALE');
    expect(saleName('r', t('2026-10-15T20:00:00+09:00'))).toBe('楽天お買い物マラソン');
  });
  it('セール中は開始日を基準に、普段価格と直前の期間を取る', () => {
    const w = windows({ name: 'x', start: 0, end: null, source: 'manual', confidence: 1, status: 'active' }, 100, 95);
    expect(w.pre).toEqual([67, 95]);
    expect(w.baseline).toEqual([5, 67]);
    expect(windows(null, 100).ref).toBe(100);
  });
});

describe('サイトのモード', () => {
  const s = { start: 1000, end: 2000 };
  it('セール前は待機中、期間中はアクティブ、終了後とセールなしはアーカイブ', () => {
    expect(siteMode(s, 999)).toBe('waiting');
    expect(siteMode(s, 1000)).toBe('active');
    expect(siteMode(s, 1999)).toBe('active');
    expect(siteMode(s, 2000)).toBe('archive');
    expect(siteMode(null, 1500)).toBe('archive');
    expect(siteMode({ start: 1000, end: null as unknown as number }, 5000)).toBe('active'); // 終了時刻が分からないセール
  });
  it('フロントの判定と同じ', async () => {
    const src = (await import('node:fs')).readFileSync('public/app.js', 'utf8');
    const body = src.slice(src.indexOf('function siteMode'), src.indexOf('// ───────── 描画'));
    const front = new Function(`${body}; return siteMode;`)() as typeof siteMode;
    for (const now of [999, 1000, 1999, 2000]) expect(front(s, now)).toBe(siteMode(s, now));
    expect(front(null, 1)).toBe('archive');
  });
});
