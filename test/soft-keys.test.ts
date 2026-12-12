import { describe, expect, it } from 'vitest';
import { LocalD1 } from '../src/node/localD1';
import { schema } from '../src/node/crawl';
import { sameOffer } from '../src/pipeline';

// ゲーム版：評価・レビュー数（と Q・P）の日中の揺れだけでは商品の行を書かず、印に回す。買いアリ（soft なし）は今までどおり書く
describe('評価の小さな揺れ（soft）', () => {
  const SOFT = { card: ['r', 'rc'], metrics: ['Q', 'P'] };
  const t0 = 1_800_000_000;
  const setup = () => {
    const db = new LocalD1(schema());
    db.load('products', [{ id: 1, item_key: 'steam:10', title: 't', first_seen: 1, last_refresh: t0, hist: '[]',
      metrics: JSON.stringify({ D: 50, Q: 70.1, P: 40.2 }), card: JSON.stringify({ r: 90, rc: 840, sh: [{ p: 1000 }] }) }]);
    db.track();
    return db;
  };
  const upd = (db: LocalD1, card: object, metrics: object, at = t0 + 3600) =>
    db.db.prepare('UPDATE products SET last_refresh = ?, card = ?, metrics = ? WHERE id = 1').run(at, JSON.stringify(card), JSON.stringify(metrics));

  it('r・rc・Q・P だけの変化は書かずに印にする', () => {
    const db = setup();
    upd(db, { r: 91, rc: 830, sh: [{ p: 1000 }] }, { D: 50, Q: 70.4, P: 40.0 });
    expect(db.takeChanges({ markMaxAge: 86400, soft: SOFT })).toEqual([]);
    expect([...db.lastTake.marks.keys()]).toEqual([1]);
  });
  it('値段が変われば書く（揺れた評価も一緒に入る）', () => {
    const db = setup();
    upd(db, { r: 91, rc: 830, sh: [{ p: 800 }] }, { D: 60, Q: 70.4, P: 40.0 });
    const ch = db.takeChanges({ markMaxAge: 86400, soft: SOFT });
    expect(ch.length).toBe(1);
    expect(ch[0].sql).toContain('"r":91');
  });
  it('印は 1 日（markMaxAge）を過ぎたら書く', () => {
    const db = setup();
    upd(db, { r: 91, rc: 830, sh: [{ p: 1000 }] }, { D: 50, Q: 70.4, P: 40.0 }, t0 + 86400);
    expect(db.takeChanges({ markMaxAge: 86400, soft: SOFT }).length).toBe(1);
  });
  it('soft を渡さなければ（買いアリ）今までどおり書く', () => {
    const db = setup();
    upd(db, { r: 91, rc: 830, sh: [{ p: 1000 }] }, { D: 50, Q: 70.4, P: 40.0 });
    expect(db.takeChanges({ markMaxAge: 86400 }).length).toBe(1);
  });
  it('offers_daily（変わった日だけ書くとき）は評価・レビュー数の違いでは書かない', () => {
    const s = { seller: 'steam', label: 'Steam', price: 1000, points: 0, ship: 0, shipKnown: true, url: 'u', listPrice: 2000, regularPrice: 2000, rating: 91, reviews: 830, offersN: 1 };
    const r = { price: 1000, points: 0, ship: 0, ship_known: 1, list_price: 2000, regular_price: 2000, url: 'u', rating: 90, reviews: 840, offers_n: 1, market_median: null };
    expect(sameOffer(r, s, undefined)).toBe(true);
    expect(sameOffer({ ...r, price: 900 }, s, undefined)).toBe(false);
  });
});
