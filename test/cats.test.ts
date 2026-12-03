import { describe, expect, it } from 'vitest';
import { KINDS } from '../src/ai';
// @ts-expect-error 素の JS（フロント）
import { CATS, KIND_CAT, catOf } from '../public/cats.js';

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe('表示の分類', () => {
  it('その他を除く全部の種類に分類がある', () => {
    for (const k of KINDS) if (k !== 'その他') expect(KIND_CAT[k], k).toBeTruthy();
  });
  it('分類は 12 前後（サービス・その他を除く）', () => {
    expect(Object.keys(CATS).length - 2).toBeGreaterThanOrEqual(10);
    expect(Object.keys(CATS).length - 2).toBeLessThanOrEqual(12);
  });
  it('どの分類も CATS に色がある', () => {
    for (const c of Object.values(KIND_CAT)) expect(CATS[c as string], c as string).toBeTruthy();
  });
  it('バッジの文字と地のコントラストは 4.5 以上', () => {
    for (const [n, { bg, fg }] of Object.entries(CATS) as [string, { bg: string; fg: string }][]) expect(ratio(bg, fg), n).toBeGreaterThanOrEqual(4.5);
  });
  it('種類が無い・一覧に無いときはジャンルから', () => {
    expect(catOf('イヤホン', '家電')).toBe('AV・カメラ');
    expect(catOf('', '楽器')).toBe('本・音楽');
    expect(catOf('スニーカー', 'レディース')).toBe('ファッション');
    expect(catOf(undefined, 'ペット用品')).toBe('ベビー・ペット');
    expect(catOf('', 'スポーツ・アウトドア')).toBe('スポーツ・車・DIY');
    expect(catOf('その他', 'その他')).toBe('その他');
    expect(catOf('', '')).toBe('その他');
  });
});
