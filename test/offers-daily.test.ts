import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import type { Collected, Domain } from '../src/engine/types';
import { jstDay } from '../src/engine';
import { LocalD1 } from '../src/node/localD1';
import { schema } from '../src/node/crawl';
import { refresh } from '../src/pipeline';

// offersDaily: 'changes'（ゲーム版）：今日の行が無く、前の日の行と中身が同じなら offers_daily を書かない。既定（買いアリ）は毎日書く
describe('offers_daily を変わった日だけ書く', () => {
  const now = Math.floor(Date.now() / 1000);
  const today = jstDay(now), yday = jstDay(now - 86400);
  const URL = 'https://store.steampowered.com/app/10/';
  const setup = (price: number) => {
    const db = new LocalD1(schema());
    db.db.prepare(`INSERT INTO products (id, item_key, title, first_seen, last_refresh, hist, metrics, card)
      VALUES (1, 'steam:10', 't', 1, ?, '[]', '{"D":0.5}', '{"sh":[],"rc":0}')`).run(now - 3600);
    db.db.prepare(`INSERT INTO offers_daily (product_id, day, seller, price, points, ship, ship_known, list_price, regular_price, url, rating, reviews, offers_n, market_median)
      VALUES (1, ?, 'steam', ?, 0, 0, 1, 2000, 2000, ?, 90, 500, 1, NULL)`).run(yday, price, URL);
    return db;
  };
  const dom = (price: number, mode?: 'changes'): Domain => ({
    id: 'test', genres: [], canDiscover: false, canCollect: true, ...(mode ? { offersDaily: mode } : {}),
    discover: async () => [], resolve: async () => undefined, saleName: () => 'セール',
    collect: async (): Promise<Collected> => ({
      sellers: [{ seller: 'steam', label: 'Steam', price, points: 0, ship: 0, shipKnown: true, url: URL, listPrice: 2000, regularPrice: 2000, rating: 90, reviews: 500, offersN: 1, at: now }],
      reviews: 500, periods: [], title: 't'
    })
  });
  const days = (db: LocalD1) => (db.db.prepare('SELECT day, price FROM offers_daily ORDER BY day').all() as { day: string; price: number }[]);
  const env = (db: LocalD1) => ({ DB: db, KV: { get: async () => null } }) as unknown as Env;

  it('前の日と同じなら書かない', async () => {
    const db = setup(1000);
    await refresh(env(db), dom(1000, 'changes'), 1);
    expect(days(db)).toEqual([{ day: yday, price: 1000 }]);
  });
  it('値段が変われば今日の行を書く。今日の行があれば、そのあとは今までどおり書き直す', async () => {
    const db = setup(1000);
    await refresh(env(db), dom(800, 'changes'), 1);
    expect(days(db)).toEqual([{ day: yday, price: 1000 }, { day: today, price: 800 }]);
    await refresh(env(db), dom(1000, 'changes'), 1);
    expect(days(db)).toEqual([{ day: yday, price: 1000 }, { day: today, price: 1000 }]);
  });
  it('今日の行があっても、評価・レビュー数だけの違いなら書き直さない', async () => {
    const db = setup(1000);
    await refresh(env(db), dom(800, 'changes'), 1);
    db.db.prepare("UPDATE offers_daily SET reviews = 490 WHERE day = ?").run(today);
    await refresh(env(db), dom(800, 'changes'), 1);
    expect((db.db.prepare('SELECT reviews FROM offers_daily WHERE day = ?').get(today) as { reviews: number }).reviews).toBe(490);
  });
  it('既定（買いアリ）は同じでも毎日書く', async () => {
    const db = setup(1000);
    await refresh(env(db), dom(1000), 1);
    expect(days(db)).toEqual([{ day: yday, price: 1000 }, { day: today, price: 1000 }]);
  });
});
