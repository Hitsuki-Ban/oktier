import { describe, expect, it } from 'vitest';
import { parseKeepaHistory } from '../src/domains/shopping/adapters/keepa';
import { parseRakutenItem } from '../src/domains/shopping/adapters/rakuten';
import { parseYahooHit, yahooPoints } from '../src/domains/shopping/adapters/yahoo';
import { aggregate, cleanTitle, pickJan, similarity } from '../src/domains/shopping/match';
import { buildTiers } from '../src/engine/tiers';
import { redact, toUnix } from '../src/lib/http';

describe('楽天の商品を読む', () => {
  it('ポイント倍率・送料・期間', () => {
    const o = parseRakutenItem({
      itemName: '【P10倍】テスト イヤホン', itemCode: 'shop:1', itemPrice: 12980, itemUrl: 'https://item.rakuten.co.jp/x/1/',
      pointRate: 10, pointRateStartTime: '2026-12-04 20:00', pointRateEndTime: '2026-12-11 01:59', postageFlag: 0,
      reviewAverage: '4.4', reviewCount: 320, genreId: 560029
    }, 660)!;
    expect(o.points).toBe(1298);
    expect(o.ship).toBe(0);
    expect(o.period).toEqual({ start: toUnix('2026-12-04 20:00'), end: toUnix('2026-12-11 01:59') });
    expect(o.genreId).toBe('560029');
  });
  it('送料別なら見込み送料を足す', () => {
    const o = parseRakutenItem({ itemName: 'a', itemPrice: 1000, itemUrl: 'https://x', postageFlag: 1 }, 660)!;
    expect(o.ship).toBe(660);
    expect(o.shipKnown).toBe(false);
  });
});

describe('Yahoo! の商品を読む', () => {
  it('新しい期間限定ポイントのフィールドを優先し、プレミアム分は数えない', () => {
    expect(yahooPoints({ amount: 0, bonusAmount: 0, lyLimitedAmount: 120, lyLimitedBonusAmount: 80, premiumAmount: 500 })).toBe(200);
    expect(yahooPoints({ amount: 30, bonusAmount: 10 })).toBe(40);
  });
  it('セール価格の期間・参考価格・JAN', () => {
    const o = parseYahooHit({
      name: 'テスト', url: 'https://store.shopping.yahoo.co.jp/x/1.html', price: 9800, janCode: '4901234567894', condition: 'new',
      priceLabel: { defaultPrice: 12800, discountedPrice: 9800, fixedPrice: 15000, periodStart: 1795705200, periodEnd: 1796655540 },
      shipping: { code: 2 }, review: { rate: 4.2, count: 10 }, genreCategory: { id: 1, name: 'イヤホン', depth: 3 },
      parentGenreCategories: [{ id: 2, name: 'テレビ、オーディオ、カメラ', depth: 1 }]
    }, 660)!;
    expect(o.listPrice).toBe(15000);
    expect(o.regularPrice).toBe(12800);
    expect(o.period).toEqual({ start: 1795705200, end: 1796655540 });
    expect(o.ship).toBe(0);
    expect(o.rootGenreName).toBe('テレビ');
  });
  it('中古・在庫なしは捨てる', () => {
    expect(parseYahooHit({ name: 'a', url: 'https://x', price: 1, condition: 'used' }, 0)).toBeNull();
    expect(parseYahooHit({ name: 'a', url: 'https://x', price: 1, inStock: false }, 0)).toBeNull();
  });
});

describe('Keepa の履歴', () => {
  it('Keepa 時刻を UNIX 秒に、-1（在庫なし）を除く', () => {
    const h = parseKeepaHistory({ csv: [[0, 1000, 60, -1, 120, 900]] });
    expect(h).toEqual([{ t: 21564000 * 60, price: 1000 }, { t: (120 + 21564000) * 60, price: 900 }]);
  });
});

describe('突き合わせ', () => {
  it('宣伝文句を落として名前を比べる', () => {
    expect(cleanTitle('【送料無料】★ポイント10倍★ ソニー WH-1000XM6 [ブラック]')).toBe('ソニー WH-1000XM6');
    expect(similarity('ソニー WH-1000XM6', 'SONY ソニー WH-1000XM6 ワイヤレス')).toBeGreaterThan(0.3);
  });
  it('名前が近く価格が外れていない出品の JAN を選ぶ', () => {
    const hit = (title: string, price: number, jan: string) => ({ shop: 'y' as const, title, url: 'u', price, points: 0, ship: 0, shipKnown: true, jan });
    const jan = pickJan('ソニー WH-1000XM6 ブラック', 50000, [
      hit('ソニー WH-1000XM6 ブラック', 49800, '111'),
      hit('ソニー WH-1000XM6 ブラック 国内正規品', 51000, '111'),
      hit('WH-1000XM6 用 イヤーパッド', 2980, '222'),
      hit('全然違う商品', 50000, '333')
    ]);
    expect(jan).toBe('111');
  });
  it('部品などの外れ値を除いて、ショップ別の最安と相場を出す', () => {
    const o = (shop: 'r' | 'y', price: number, points = 0) => ({ shop, title: 't', url: 'u', price, points, ship: 0, shipKnown: true });
    const a = aggregate([o('r', 10000, 1000), o('r', 9800), o('y', 9500, 100), o('y', 1200), o('y', 10200)]);
    expect(a.sellers.map((s) => [s.seller, s.label, s.price])).toEqual([['r', '楽天', 10000], ['y', 'Yahoo!', 9500]]);
    expect(a.marketMedian).toBe(9900);
  });
});

describe('安全', () => {
  it('エラー文から URL のクエリとキーらしき文字列を消す', () => {
    const s = redact('fetch failed https://api.example.com/x?key=abcd&appid=zzz: token ABCDEFGHIJKLMNOPQRSTUVWXYZ012345');
    expect(s).not.toContain('key=');
    expect(s).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ012345');
  });
  it('tiers.json は商品名に記号が入っても正しい JSON になる', () => {
    const m = { usual: 100, usualSrc: 'market', low: 90, high: 100, histDays: 0, real: 0.1, D: 50, Q: 50, P: 50, trap: null, trend: '横ばい' };
    const out = buildTiers([{ id: 1, genre: 'g', metrics: JSON.stringify(m), card: JSON.stringify({ n: '"</script><img>' }), ai: null, ser: null, reviews: 0, votes: 0 }], null, 1);
    expect(JSON.parse(out).items[0].c.n).toBe('"</script><img>');
  });
});

describe('Keepa の履歴の縮め方', () => {
  it('Amazon が他店より高ければ、過去の価格を今日の価格差の分だけ縮める', async () => {
    const { scalePast } = await import('../src/domains/shopping/match');
    const o = (shop: 'a' | 'y', price: number, past?: [number, number][]) => ({ shop, title: 't', url: 'u', price, points: 0, ship: 0, shipKnown: true, past });
    const offers = [o('a', 10000, [[1, 10000], [2, 12000]]), o('y', 8000)];
    const a = aggregate(offers);
    expect(scalePast(offers, a.sellers)).toEqual([[1, 8000], [2, 9600]]);
    expect(a.past).toEqual([[1, 8000], [2, 9600]]);
    // Amazon が最安なら縮めない
    const b = [o('a', 7000, [[1, 10000]]), o('y', 8000)];
    expect(aggregate(b).past).toEqual([[1, 10000]]);
  });
  it('宣伝文句を名前から落とす', () => {
    expect(cleanTitle('12/6までP最大11倍 国産 もち麦 900g ポイント消化 ギフトにも。 ポイント利用')).toBe('国産 もち麦 900g');
  });
});

describe('Keepa の履歴の縮め方（Amazon が今だけ値上げ中）', () => {
  it('今日の Amazon が普段より高いときは、普段の値段を基準にする', () => {
    const o = (shop: 'a' | 'y', price: number, past?: [number, number][]) => ({ shop, title: 't', url: 'u', price, points: 0, ship: 0, shipKnown: true, past });
    const past: [number, number][] = Array.from({ length: 60 }, (_, i) => [i, 11500]);
    const a = aggregate([o('a', 17956, past), o('y', 12800)]);
    expect(a.past?.[0][1]).toBe(11500); // Yahoo! は Amazon の普段より高い → 縮めない
  });
});
