import { describe, expect, it } from 'vitest';
import { packQty } from '../src/domains/shopping/pack';

describe('何個分か（まとめ売り・セット）', () => {
  it.each([
    ['サンサンスポンジ キッチンスポンジ スポンジ 4個セット 色が選べる', 4],
    ['マミーポコ おむつ パンツ L（9-15kg） ジャンボパック 1セット（62枚入×3パック）', 3],
    ['銀のスプーン 三ツ星グルメ お魚味クリーム 4本入×6袋', 6],
    ['コカ・コーラ 500ml×24本 ケース', 24],
    ['ルルルン フェイスシート ピュア 7枚入 2個セット', 2],
    ['おしりふき 大人用 70枚入 ×3個', 3],
    ['お茶 2L 6本入り まとめ買い', 6]
  ])('%s → %i', (t, n) => expect(packQty(t)).toBe(n));

  it.each([
    'NEWクレラップ ミニ 22cm×50m プラ刃 電子レンジ・冷凍可',
    '公式 ルルルン フェイス シート ピュア エブリーズ 7枚入',
    'ゆで卵メーカー 電子レンジ 4個用',
    'ソイプロテイン 900g アルプロン',
    'おしりふき 大人用 ノンアルコール 無香料 70枚入',
    'フライパン 28cm 3層 コーティング'
  ])('1 個：%s', (t) => expect(packQty(t)).toBe(1));
});

import { aggregate, dropMultiples, pickPack } from '../src/domains/shopping/match';
import type { Offer } from '../src/domains/shopping/adapters/types';

const o = (price: number, title = 'ルルルン フェイスシート ピュア 7枚入', shop: Offer['shop'] = 'y'): Offer =>
  ({ shop, title, url: `https://example.com/${price}`, price, points: 0, ship: 0, shipKnown: true }) as Offer;

describe('同じ JAN のまとめ売り', () => {
  it('2 個セットの出品が多くても、1 個の出品だけで相場を出す（1 個が「相場より極端に安い」にならない）', () => {
    const offers = [o(440), o(460), o(880, 'ルルルン ピュア 7枚入 2個セット'), o(890, 'ルルルン ピュア 7枚入 ×2'), o(900, 'ルルルン 2個セット'), o(1300, 'ルルルン 3個セット')];
    const c = aggregate(offers);
    expect(c.marketMedian).toBe(450);
    expect(c.sellers[0].price).toBe(440);
    expect(c.packQty).toBeUndefined();
  });

  it('1 個の出品が無ければ、いちばん多い個数の組で比べ、何個分かを返す', () => {
    const p = pickPack([o(2400, '6袋セット'), o(2500, '6袋セット'), o(4800, '12袋セット')]);
    expect(p.qty).toBe(6);
    expect(p.offers.map((x) => x.price)).toEqual([2400, 2500]);
    expect(aggregate([o(2400, '6袋セット'), o(2500, '6袋セット')]).packQty).toBe(6);
  });

  it('Keepa の入数（qty）があればそれを使う', () => {
    expect(pickPack([{ ...o(3000, 'お茶 2L'), shop: 'a', qty: 6 }, o(500, 'お茶 2L')]).offers.map((x) => x.price)).toEqual([500]);
  });

  it('個数が読めないまとめ売り：高い塊が安い塊のほぼ整数倍なら落とす', () => {
    const r = dropMultiples([o(380), o(383), o(390), o(1140), o(1150), o(1160)]);
    expect(r.map((x) => x.price)).toEqual([380, 383, 390]);
  });

  it('1 店だけの大きな値下げは落とさない（安い塊が 1 件）・整数倍でない塊も落とさない', () => {
    expect(dropMultiples([o(500), o(1000), o(1010), o(1020)])).toHaveLength(4);
    expect(dropMultiples([o(500), o(510), o(1300), o(1320)])).toHaveLength(4);
  });
});

describe('本番で見つかった出品（2026-12-03）', () => {
  it('まとめ買い 300 セット・120 個セットも個数として読む', () => {
    expect(packQty('協和紙工 大人用 おしりふき 70枚 03-026 【まとめ買い300セット】')).toBe(300);
    expect(packQty('ノンアルコール 大人のおしりふき 70枚入 120個セット(6c/s)(03-026)')).toBe(120);
  });
  it('5 箱パックのティッシュ：5 箱の出品が多ければ 5 箱の塊で比べ、Amazon の ×9 は外す。1 と読めた同じ値段の出品は足す', () => {
    const offers = [
      o(660, 'エリエール プラスウォーター(+Water) ティシュー（5箱パック）'), o(690, '大王製紙 エリエール＋WATER 180W 5P'),
      o(698, '大王製紙 エリエール+Waterティッシュ 180Wx5P'), o(726, '大王製紙　エリエール＋Ｗａｔｅｒ　ティッシュ　１８０組／箱'),
      o(6280, '【まとめ買い】エリエール ティッシュ プラスウォーター(+Water) 180組×5箱 パルプ100%【×9個】', 'a')
    ];
    const p = pickPack(offers);
    expect(p.qty).toBe(5);
    expect(p.offers.map((x) => x.price).sort((a, b) => a - b)).toEqual([660, 690, 698, 726]);
  });
  it('銀のスプーン：180g の出品で比べ、「18g×10袋」は同じ値段なので足し、ケース ×12 は外す', () => {
    const p = pickPack([
      o(341, '銀のスプーン　三ツ星グルメ　３種アソート　１８０ｇ（１８ｇ×１０袋）　１箱'), o(348, '銀のスプーン 三ツ星グルメ 3種のアソート 180g'),
      o(358, '銀のスプーン 三ツ星グルメ 3種のアソート 180g'), o(4580, '【ケース販売】銀のスプーン 三ツ星グルメ 3種のまぐろ味アソート 180g×12コ', 'a')
    ]);
    expect(p.qty).toBe(1);
    expect(p.offers.map((x) => x.price).sort((a, b) => a - b)).toEqual([341, 348, 358]);
  });
});
