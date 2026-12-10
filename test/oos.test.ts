import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import type { Collected, Domain } from '../src/engine/types';
import { LocalD1 } from '../src/node/localD1';
import { schema } from '../src/node/crawl';
import { buildRows, refresh } from '../src/pipeline';

// 在庫切れ（値段が取れない、gone でない）の品は card に oos を付けて Tier の組み立てから外す。値段が戻れば一覧に戻る
describe('在庫切れの品を一覧から外す', () => {
  const card0 = JSON.stringify({ sh: [{ k: 'a', p: 3430 }], rc: 10 });
  const setup = () => {
    const db = new LocalD1(schema());
    const t = Math.floor(Date.now() / 1000) - 3600;
    for (const id of [1, 2]) {
      db.db.prepare(`INSERT INTO products (id, item_key, title, first_seen, last_refresh, hist, metrics, card)
        VALUES (?, ?, 't', 1, ?, '[]', '{"D":0.5}', ?)`).run(id, `490000000000${id}`, t, card0);
    }
    return db;
  };
  const dom = (col: () => Collected): Domain => ({
    id: 'test', genres: [], canDiscover: false, canCollect: true,
    discover: async () => [], resolve: async () => undefined, collect: async () => col(), saleName: () => 'セール'
  });
  const empty = (): Collected => ({ sellers: [], reviews: 0, periods: [] });
  const priced = (): Collected => ({
    sellers: [{ seller: 'a', label: 'Amazon', price: 3430, points: 0, ship: 0, shipKnown: true, url: 'https://www.amazon.co.jp/dp/B000000001', offersN: 1, at: Math.floor(Date.now() / 1000) }],
    reviews: 10, periods: [], title: 't'
  });
  const cardOf = (db: LocalD1, id: number) => JSON.parse((db.db.prepare('SELECT card FROM products WHERE id = ?').get(id) as { card: string }).card);
  const ids = async (env: Env) => (await buildRows(env, Math.floor(Date.now() / 1000))).map((r) => r.id).sort();

  it('値段が取れないと oos が付き（最初の時刻を保つ）、組み立てから外れる', async () => {
    const db = setup(); const env = { DB: db, KV: { get: async () => null } } as unknown as Env;
    expect(await ids(env)).toEqual([1, 2]);
    await refresh(env, dom(empty), 1);
    const c = cardOf(db, 1);
    expect(c.oos).toBeGreaterThan(0);
    expect(c.sh).toEqual([{ k: 'a', p: 3430 }]); // card は残す
    db.db.prepare("UPDATE products SET card = json_set(card, '$.oos', 123) WHERE id = 1").run();
    await refresh(env, dom(empty), 1);
    expect(cardOf(db, 1).oos).toBe(123);
    expect(await ids(env)).toEqual([2]);
  });
  it('値段が戻ると oos が消えて一覧に戻る', async () => {
    const db = setup(); const env = { DB: db, KV: { get: async () => null } } as unknown as Env;
    await refresh(env, dom(empty), 1);
    expect(await ids(env)).toEqual([2]);
    await refresh(env, dom(priced), 1);
    expect(cardOf(db, 1).oos).toBeUndefined();
    expect(await ids(env)).toEqual([1, 2]);
  });
  it('gone は今までどおり card を外す。ゲーム版は oos を付けない', async () => {
    const db = setup(); const env = { DB: db, KV: { get: async () => null } } as unknown as Env;
    await refresh(env, dom(() => ({ ...empty(), gone: true })), 1);
    expect(db.db.prepare('SELECT card FROM products WHERE id = 1').get()).toEqual({ card: null });
    await refresh({ ...env, DOMAIN: 'steam' } as Env, dom(empty), 2);
    expect(cardOf(db, 2).oos).toBeUndefined();
  });
});
