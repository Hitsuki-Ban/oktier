import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONSUMABLE_KINDS, CONSUMABLE_WORDS, contentShown } from '../src/engine/content';

describe('量あたりの価格を出すか（ml・g が中身の量のときだけ）', () => {
  it('スーツケース・かばん・家電・本体の重さでは出さない', () => {
    // レジェンドウォーカー b-5509-57 / b-5509-70（「100mlあたり ¥25」「¥17」と出ていた。今の本番の種類は古い「スーツケース」）
    expect(contentShown({ n: 57000, u: 'ml' }, { kind: 'スーツケース', leaf: 'カジュアルスーツケース（タウンユース）', title: 'レジェンドウォーカー スーツケース b-5509-57' })).toBe(false);
    expect(contentShown({ n: 70000, u: 'ml' }, { leaf: 'カジュアルスーツケース（タウンユース）', title: 'LEGEND WALKER b-5509-70 70L' })).toBe(false);
    expect(contentShown({ n: 25000, u: 'ml' }, { kind: 'バッグ', title: 'コールマン リュック 25L' })).toBe(false);
    expect(contentShown({ n: 1000, u: 'ml' }, { leaf: '電気ケトル', title: 'コーヒーケトル 電気ケトル 1L' })).toBe(false);
    expect(contentShown({ n: 85, u: 'g' }, { leaf: 'マウス、トラックボール本体', title: 'ゲーミングマウス 軽量 85g' })).toBe(false);
    expect(contentShown({ n: 17000, u: 'ml' }, { kind: '電子レンジ', title: '単機能電子レンジ 17L' })).toBe(false);
  });
  it('飲み物・洗剤・食品などの量では出す。枚・組などの数はいつも出す', () => {
    expect(contentShown({ n: 480, u: 'ml' }, { kind: 'ヘアケア', title: 'メリット シャンプー 480mL' })).toBe(true);
    expect(contentShown({ n: 12000, u: 'ml' }, { kind: '飲料', title: '炭酸水 500ml×24本' })).toBe(true);
    expect(contentShown({ n: 220, u: 'ml' }, { leaf: '食器用洗剤', title: 'チャーミー マジカ 220mL' })).toBe(true);
    expect(contentShown({ n: 220, u: 'ml' }, { kind: 'その他', title: '食器用洗剤 チャーミー 220mL' })).toBe(true);
    expect(contentShown({ n: 30, u: '枚' }, { kind: 'キッチン用品', title: 'ジッパー袋 30枚' })).toBe(true);
    expect(contentShown(undefined, { kind: '飲料' })).toBe(false);
  });
  it('画面（public/app.js）の一覧と同じ', () => {
    const js = readFileSync('public/app.js', 'utf8');
    const kinds = [...js.match(/const CONSUMABLE_KINDS = new Set\(\[([\s\S]*?)\]\);/)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(new Set(kinds)).toEqual(CONSUMABLE_KINDS);
    expect(js).toContain(`const CONSUMABLE_WORDS = ${CONSUMABLE_WORDS.toString()};`);
  });
});
