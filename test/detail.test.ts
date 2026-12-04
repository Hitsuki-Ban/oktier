import { describe, expect, it } from 'vitest';
import { keepaDetail } from '../src/domains/shopping/adapters/keepa';
import { yahooDetail } from '../src/domains/shopping/adapters/yahoo';
import { mergeDetail } from '../src/domains/shopping/match';
import type { Offer } from '../src/domains/shopping/adapters/types';

describe('商品の事実（enrich v2 の入力）', () => {
  it('Keepa：ブランド・型番・カテゴリの階層・特徴（5 つまで）', () => {
    const d = keepaDetail({
      asin: 'B0TEST', brand: 'Anker', manufacturer: 'アンカー・ジャパン', model: 'A1263', productGroup: 'Wireless',
      categoryTree: [{ name: '家電&カメラ' }, { name: 'モバイルバッテリー' }],
      features: ['1', '2', '3', '4', '5', '6'], description: '<p>小型の  モバイルバッテリー</p>'
    } as never)!;
    expect(d.brand).toEqual({ v: 'Anker', src: 'Amazon' });
    expect(d.category?.v).toBe('家電&カメラ > モバイルバッテリー');
    expect(d.features?.v).toBe('1 / 2 / 3 / 4 / 5');
    expect(d.desc?.v).toBe('小型の モバイルバッテリー');
    expect(keepaDetail({ asin: 'B0' } as never)).toBeUndefined();
  });

  it('Yahoo!：ブランド、浅い順のジャンルの階層＋末端、見出しと説明', () => {
    const d = yahooDetail({
      brand: { id: 1, name: 'アイリスオーヤマ' },
      parentGenreCategories: [{ depth: 2, name: 'キッチン家電' }, { depth: 1, name: '家電' }],
      genreCategory: { name: '電子レンジ' }, headLine: '単機能', description: 'x'.repeat(900)
    } as never)!;
    expect(d.category?.v).toBe('家電 > キッチン家電 > 電子レンジ');
    expect(d.desc?.v.startsWith('単機能 / x')).toBe(true);
    expect(d.desc?.v.length).toBe(800);
    expect(yahooDetail({ brand: { id: 0, name: 'ブランド登録なし' }, headLine: 'x' } as never)?.brand).toBeUndefined();
  });

  it('まとめるときは項目ごとに優先するショップの値を取る（型番は Amazon、カテゴリは Yahoo!）', () => {
    const o = (shop: 'a' | 'y', detail: Offer['detail']) => ({ shop, detail }) as Offer;
    const d = mergeDetail([
      o('y', { brand: { v: 'IRIS', src: 'Yahoo!' }, category: { v: '家電 > 電子レンジ', src: 'Yahoo!' } }),
      o('a', { brand: { v: 'アイリスオーヤマ', src: 'Amazon' }, model: { v: 'IMB-F1701', src: 'Amazon' }, category: { v: '家電', src: 'Amazon' } })
    ])!;
    expect(d.brand?.v).toBe('アイリスオーヤマ');
    expect(d.model?.src).toBe('Amazon');
    expect(d.category?.v).toBe('家電 > 電子レンジ');
  });
});
