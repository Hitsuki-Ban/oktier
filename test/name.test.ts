import { describe, expect, it } from 'vitest';
import { tidyName, variantKey } from '../src/engine/name';
import { mergeVariants } from '../src/engine/tiers';

describe('仮の名前（tidyName）', () => {
  it('型番・サイズ・寸法を外し、ブランドが無ければ前に付ける', () => {
    expect(tidyName('クロノインクス 9 U1GA210040275', 'MIZUNO')).toBe('MIZUNO クロノインクス 9');
    expect(tidyName('LCSR ランニング 厚底 履きやすい クッション性 QL1XJC04NW_F_27.0', 'le coq sportif(ルコックスポルティフ)')).toBe('le coq sportif LCSR ランニング 厚底 履きやすい クッション性');
    expect(tidyName('SANADA(サナダ) 自転車用ヘルメット JJ-1 ブラック／シルバー反射テープ／M (57-58cm)', 'サナダ')).toBe('SANADA 自転車用ヘルメット JJ-1 ブラック／シルバー反射テープ／M');
  });
  it('型番だけの名前は、ブランドと型番', () => {
    expect(tidyName('JMH03D-75-03', 'EDWIN(エドウィン)')).toBe('EDWIN JMH03D-75-03');
  });
  it('ゲームなどの短い名前は変えない', () => {
    expect(tidyName("Marvel's Spider-Man: Miles Morales")).toBe("Marvel's Spider-Man: Miles Morales");
    expect(tidyName('The Last of Us Part I')).toBe('The Last of Us Part I');
  });
});

describe('サイズ・色違いのまとめ（mergeVariants）', () => {
  const row = (id: number, n: string, parent: string | null, D: number) => ({ id, card: JSON.stringify({ n }), metrics: JSON.stringify({ D }), reviews: 10, parent });
  it('親が同じで名前がサイズ違いだけなら 1 枚に（お得の高い方を残す）', () => {
    const out = mergeVariants([row(1, 'LCSR ランニング 厚底 QL1_F_27.0', 'P', 80), row(2, 'LCSR ランニング 厚底 QL1_F_22.5', 'P', 90), row(3, '別の品', 'P', 95)]);
    expect(out.map((r) => r.id)).toEqual([2, 3]);
    expect((out[0] as { vn?: number }).vn).toBe(2);
  });
  it('親が無い・違う品はまとめない', () => {
    expect(mergeVariants([row(1, '靴 27.0', null, 1), row(2, '靴 22.5', null, 2), row(3, '靴 24.0', 'Q', 3)]).length).toBe(3);
  });
  it('鍵：数字の語とサイズを外す', () => {
    expect(variantKey('FILA COURT FEATHERY ホワイト 22.0 cm')).toBe(variantKey('FILA COURT FEATHERY ホワイト 25.0 cm'));
  });
});
