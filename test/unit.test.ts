import { describe, expect, it } from 'vitest';
import { contentOf, pickSize, unitPrice } from '../src/domains/shopping/unit';
import { aggregate } from '../src/domains/shopping/match';
import type { Offer } from '../src/domains/shopping/adapters/types';

describe('中身の量', () => {
  it.each([
    ['サントリー 天然水 2L×6本', { n: 12000, u: 'ml' }],
    ['アサヒ スーパードライ 350ml×24本 合計8.4L', { n: 8400, u: 'ml' }],
    ['お茶 2L 6本セット', { n: 12000, u: 'ml' }],
    ['銀のスプーン 三ツ星グルメ ３種アソート １８０ｇ（１８ｇ×１０袋）', { n: 180, u: 'g' }],
    ['プロテイン 1kg ココア味', { n: 1000, u: 'g' }],
    ['ルルルン フェイスシート ピュア 7枚入', { n: 7, u: '枚' }],
    ['ルルルン 7枚入り×5セット', { n: 35, u: '枚' }],
    ['エリエール ティッシュ 180組（5箱入）', { n: 900, u: '組' }],
    ['ビタミンC 120粒 60日分', { n: 120, u: '粒' }],
    ['シャンプー 詰め替え 1.5リットル', { n: 1500, u: 'ml' }]
  ])('%s', (t, c) => expect(contentOf(t)).toEqual(c));
  it('5G・128GB・Lサイズ・サイズの寸法は量として読まない', () => {
    expect(contentOf('スマホ 5G 128GB')).toBeUndefined();
    expect(contentOf('パンツおむつ Lサイズ 44枚')).toEqual({ n: 44, u: '枚' });
    expect(contentOf('クレラップ ミニ 22cm×50m')).toBeUndefined();
  });
});

describe('量あたりの価格', () => {
  it('ml・g は 100 あたり、枚などは 1 あたり（1 円未満なら 10 あたり）', () => {
    expect(unitPrice(1000, { n: 12000, u: 'ml' })).toEqual({ per: '100ml', yen: 8.3 });
    expect(unitPrice(440, { n: 7, u: '枚' })).toEqual({ per: '1枚', yen: 63 });
    expect(unitPrice(700, { n: 900, u: '組' })).toEqual({ per: '10組', yen: 7.8 });
    expect(unitPrice(500, { n: 5, u: 'ml' })).toBeUndefined();
  });
});

const o = (price: number, title: string): Offer => ({ shop: 'y', title, url: `https://example.com/${price}`, price, points: 0, ship: 0, shipKnown: true }) as Offer;
describe('同じ JAN に別の容量', () => {
  it('いちばん多い容量だけで比べる（30 枚入りを 7 枚入りの相場に混ぜない）', () => {
    const r = pickSize([o(440, 'ルルルン 7枚入'), o(460, 'ルルルン 7枚入'), o(1650, 'ルルルン 30枚入'), o(470, 'ルルルン（量の記載なし）')]);
    expect(r.offers.map((x) => x.price)).toEqual([440, 460, 470]);
    expect(r.content).toEqual({ n: 7, u: '枚' });
  });
  it('量が 1 件しか読めないときは落とさない', () => {
    expect(pickSize([o(440, 'ルルルン 7枚入'), o(1650, 'ルルルン')]).offers).toHaveLength(2);
  });
  it('aggregate の結果に中身の量を付ける', () => {
    const c = aggregate([o(1000, '天然水 2L×6本'), o(1050, '天然水 2L×6本'), o(1100, '天然水 2L 6本セット')]);
    expect(c.content).toEqual({ n: 12000, u: 'ml' });
  });
});
