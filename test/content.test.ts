import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contentShown, fitPackName, packInName } from '../src/engine/content';
import { contentOf } from '../src/domains/shopping/unit';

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
  it('飲み物・洗剤・食品などの量・数では出す', () => {
    expect(contentShown({ n: 480, u: 'ml' }, { kind: 'ヘアケア', title: 'メリット シャンプー 480mL' })).toBe(true);
    expect(contentShown({ n: 12000, u: 'ml' }, { kind: '飲料', title: '炭酸水 500ml×24本' })).toBe(true);
    expect(contentShown({ n: 220, u: 'ml' }, { leaf: '食器用洗剤', title: 'チャーミー マジカ 220mL' })).toBe(true);
    expect(contentShown({ n: 220, u: 'ml' }, { kind: 'その他', title: '食器用洗剤 チャーミー 220mL' })).toBe(true);
    expect(contentShown({ n: 30, u: '枚' }, { kind: 'キッチン用品', title: 'ジッパー袋 30枚' })).toBe(true);
    expect(contentShown(undefined, { kind: '飲料' })).toBe(false);
  });
  it('家電・道具・ベビー用品の本体は、枚・組などの数でも出さない（12/5 の指摘）', () => {
    // ツインバードのトースター「1 枚あたり ¥1,495」、ホットプレート 3 枚、ミキサー、スプレーボトル、抱っこ紐
    expect(contentShown({ n: 4, u: '枚' }, { kind: '調理家電', leaf: 'トースター', title: 'ツインバード オーブントースター 4枚焼き' })).toBe(false);
    expect(contentShown({ n: 3, u: '枚' }, { kind: '調理家電', leaf: 'ホットプレート', title: '象印 ホットプレート プレート3枚' })).toBe(false);
    expect(contentShown({ n: 4, u: '枚' }, { leaf: 'ジューサー、ミキサー、フードプロセッサー', title: 'フードプロセッサー ブレンダー 替え刃4枚' })).toBe(false);
    expect(contentShown({ n: 500, u: 'ml' }, { kind: '日用品', title: 'スプレーボトル 500ml 霧吹き' })).toBe(false);
    expect(contentShown({ n: 20, u: '組' }, { kind: 'ベビー用品', leaf: '抱っこひも、おんぶ紐', title: '抱っこ紐 ヒップシート 20kg' })).toBe(false);
    // 消耗品の混ざる種類は言葉で：おむつ・ゴミ袋は出す
    expect(contentShown({ n: 76, u: '枚' }, { kind: 'ベビー用品', leaf: '紙おむつ', title: 'パンパース テープ M 76枚' })).toBe(true);
    expect(contentShown({ n: 50, u: '枚' }, { kind: '日用品', title: 'ゴミ袋 45L 50枚' })).toBe(true);
    // 使い捨てコンタクトは消耗品（12/5 に単価が消えていた。種類は「その他」、ジャンルは「ソフトコンタクトレンズ」）
    expect(contentShown({ n: 30, u: '枚' }, { kind: 'その他', leaf: 'ソフトコンタクトレンズ', title: 'エアレンズ ワンデー超薄型 30枚' })).toBe(true);
    expect(contentShown({ n: 1, u: '枚' }, { kind: 'その他', leaf: '拡大鏡、ルーペ', title: 'スタンドルーペ LED レンズ' })).toBe(false);
  });
  it('画面（public/app.js）は自分で決めない（組み立てで ct を外したカードを出すだけ）', () => {
    const js = readFileSync('public/app.js', 'utf8');
    expect(js).not.toContain('CONSUMABLE_KINDS');
    expect(js).not.toContain('amountOk');
  });
  it('量は本数・缶数を掛ける（「500ml 48本」は 24L）', () => {
    expect(contentOf('シリカ水 500ml 48本 高濃度シリカ水 ミネラルウォーター')).toEqual({ n: 24000, u: 'ml' });
    expect(contentOf('ビール 350ml 24缶')).toEqual({ n: 8400, u: 'ml' });
    expect(contentOf('炭酸水 500ml×24本')).toEqual({ n: 12000, u: 'ml' });   // ×N はそのまま（二重に掛けない）
    expect(contentOf('お茶 500ml 1本')).toEqual({ n: 500, u: 'ml' });
    expect(contentOf('お茶 2L 6本目半額')).toEqual({ n: 2000, u: 'ml' });
  });
  it('名前の個数が比べている個数と違えば外す（ICE NAVI 7「4本」で 1 本の値段）', () => {
    expect(packInName('グッドイヤー ICE NAVI 7 4本')).toBe(4);
    expect(fitPackName('グッドイヤー ICE NAVI 7 4本', undefined, '4本セット 2026年製 155/65R13 グッドイヤー ICE NAVI 7 スタッドレスタイヤ')).toBe('グッドイヤー ICE NAVI 7');
    expect(fitPackName('綾鷹 緑茶 525ml (48本)', 24, '綾鷹 緑茶 525ml 1セット(48本)')).toBe('綾鷹 緑茶 525ml');
    expect(fitPackName('綾鷹 緑茶 525ml 24本', 24, '綾鷹 525ml×24本')).toBe('綾鷹 緑茶 525ml 24本');           // 合っていれば残す
    expect(fitPackName('ヘパリーゼ 6本', undefined, 'ヘパリーゼW 6本')).toBe('ヘパリーゼ 6本');                       // 個数の読めない値段なら残す
    expect(fitPackName('ヱビスビール 4種飲み比べ12本', undefined, 'ヱビス 4種飲み比べ 12本セット')).toBe('ヱビスビール 4種飲み比べ12本');
    expect(fitPackName('スーパードライ ビール 350ml×48本', 24, 'スーパードライ 350ml×2ケース/48本')).toBe('スーパードライ ビール 350ml');   // × を残さない
  });
});

import { packTooCheap, PACK_FLOOR } from '../src/engine/content';
describe('まとめ売り飲料の 1 本あたりの下限（名前の本数で量を出したとき）', () => {
  it('下限は定数にまとめてある', () => {
    expect(PACK_FLOOR).toEqual({ alcohol: 50, soft: 30, tea: 30 });
  });
  it('「48本」と書いて 24 本の値段：1 本あたりが下限を下回れば当たる', () => {
    // 缶ビール 350ml 48 本で ¥2,000（1 本 ¥42）→ 当たる。¥4,258（1 本 ¥89）は当たらない
    expect(packTooCheap({ n: 16800, u: 'ml' }, 2000, 'アサヒ スーパードライ 350ml 48本', 'お酒')).toBe(true);
    expect(packTooCheap({ n: 16800, u: 'ml' }, 4258, 'アサヒ スーパードライ 350ml 48本')).toBe(false);
    // 水 500ml 48 本で ¥1,200（1 本 ¥25）→ 当たる。¥2,480（¥52）は当たらない
    expect(packTooCheap({ n: 24000, u: 'ml' }, 1200, '天然水 500ml 48本')).toBe(true);
    expect(packTooCheap({ n: 24000, u: 'ml' }, 2480, '天然水 500ml 48本')).toBe(false);
    // 炭酸 500ml 48 本で ¥1,300（¥27）→ 当たる
    expect(packTooCheap({ n: 24000, u: 'ml' }, 1300, '強炭酸水 500ml 48本')).toBe(true);
  });
  it('名前に本数が無い・ml でない・飲み物でないものは見ない', () => {
    expect(packTooCheap({ n: 500, u: 'ml' }, 10, '天然水 500ml')).toBe(false);
    expect(packTooCheap({ n: 30, u: '枚' }, 10, 'マスク 30枚 2箱')).toBe(false);
    expect(packTooCheap({ n: 4000, u: 'ml' }, 100, 'シャンプー 1000ml 4本セット')).toBe(false);
  });
});
