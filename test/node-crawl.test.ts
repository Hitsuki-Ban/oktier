import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import type { Job } from '../src/jobs';
import { LocalD1, LocalKV, LocalQueue, lit, packSql, upsertSql } from '../src/node/localD1';
import { drain, loadPlan, schema, tomlVars } from '../src/node/crawl';
import { buildAndStore, scheduleCrawl } from '../src/pipeline';
import { readFileSync } from 'node:fs';

vi.mock('../src/lib/http', async (orig) => ({ ...(await orig<typeof import('../src/lib/http')>()), sleep: async () => {} }));

afterEach(() => vi.unstubAllGlobals());

const dump = (d: LocalD1, t: string) => d.db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all();

describe('SQL の値の埋め込み', () => {
  it('文字列の引用符・NULL・数値・真偽値', () => {
    expect(lit("O'Neil")).toBe("'O''Neil'");
    expect(lit(null)).toBe('NULL');
    expect(lit(undefined)).toBe('NULL');
    expect(lit(12.5)).toBe('12.5');
    expect(lit(true)).toBe('1');
    expect(lit(NaN)).toBe('NULL');
  });
  it('主キーで衝突したら更新し、主キーだけの表は何もしない', () => {
    expect(upsertSql('rank_daily', { product_id: 1, day: 'd', genre_id: 'g', rank: 3 }, ['product_id', 'day', 'genre_id']))
      .toBe("INSERT INTO rank_daily (product_id,day,genre_id,rank) VALUES (1,'d','g',3) ON CONFLICT(product_id,day,genre_id) DO UPDATE SET rank = excluded.rank");
    expect(upsertSql('t', { a: 1 }, ['a'])).toMatch(/DO NOTHING$/);
  });
  it('1 回の送信の大きさで区切る', () => {
    const packs = packSql(Array.from({ length: 50 }, (_, i) => `SELECT '${'x'.repeat(100)}${i}'`), 1000);
    expect(packs.length).toBeGreaterThan(5);
    expect(packs.every((p) => Buffer.byteLength(p) <= 1000)).toBe(true);
    expect(packs.join('').split(';\n').filter(Boolean)).toHaveLength(50);
  });
});

describe('D1 の代わり（node:sqlite）', () => {
  it('prepare/bind/first/all/run/batch と RETURNING が D1 と同じ形で返る', async () => {
    const d = new LocalD1(schema());
    await d.prepare('INSERT INTO crawl_state (key, value) VALUES (?, ?)').bind('a', '1').run();
    expect(await d.prepare('SELECT value FROM crawl_state WHERE key = ?').bind('a').first<{ value: string }>()).toEqual({ value: '1' });
    expect(await d.prepare('SELECT value FROM crawl_state WHERE key = ?').bind('a').first('value')).toBe('1');
    expect(await d.prepare('SELECT value FROM crawl_state WHERE key = ?').bind('zz').first()).toBeNull();
    const r = await d.prepare("INSERT INTO sale_events (name, start_at, source, confidence, updated_at) VALUES ('x', 1, 'period', 0.5, 1) RETURNING id").first<{ id: number }>();
    expect(r?.id).toBe(1);
    await d.batch([d.prepare('INSERT INTO crawl_state (key, value) VALUES (?, ?)').bind('b', '2'), d.prepare('INSERT INTO crawl_state (key, value) VALUES (?, ?)').bind('c', '3')]);
    expect((await d.prepare('SELECT * FROM crawl_state').all()).results).toHaveLength(3);
    await expect(d.batch([d.prepare("INSERT INTO crawl_state (key, value) VALUES ('d', '4')"), d.prepare('INSERT INTO nope VALUES (1)')])).rejects.toThrow();
    expect(await d.prepare("SELECT 1 FROM crawl_state WHERE key = 'd'").first()).toBeNull(); // まとめて取り消し
  });

  it('変わった行だけを書き戻し、本番と同じ中身になる。手動のセールは上書きしない', async () => {
    const seed = (d: LocalD1) => {
      d.load('products', [{ _rid: 1, id: 1, item_key: '4900000000001', title: '既存', first_seen: 1, last_refresh: 0, hist: '[]' },
        { id: 2, item_key: '4900000000002', title: '触らない', first_seen: 1, last_refresh: 0, hist: '[]' }]);
      d.load('sale_events', [{ id: 1, name: '手動', start_at: 10, end_at: 20, source: 'manual', confidence: 1, updated_at: 1 }]);
    };
    const local = new LocalD1(schema());
    const remote = new LocalD1(schema());
    seed(local); seed(remote);
    local.track();
    await local.prepare("UPDATE products SET title = 'It''s 更新', last_refresh = 5 WHERE id = 1").run();
    await local.prepare("INSERT INTO products (item_key, title, first_seen) VALUES ('4900000000003', '新規', 2)").run();
    await local.prepare("INSERT INTO crawl_state (key, value) VALUES ('keepa_tokens', '{\"left\":1}')").run();
    await local.prepare("INSERT INTO crawl_state (key, value) VALUES ('keepa_tokens', '{\"left\":2}') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    await local.prepare("UPDATE sale_events SET name = '自動で上書き' WHERE id = 1").run();
    await local.prepare("INSERT INTO sale_events (name, start_at, source, confidence, updated_at) VALUES ('自動', 30, 'period', 0.6, 1)").run();

    const ch = local.takeChanges();
    expect(ch.map((c) => c.table).sort()).toEqual(['crawl_state', 'products', 'products', 'sale_events', 'sale_events']);
    expect(local.takeChanges()).toEqual([]); // 送った分は記録から消える
    for (const sql of packSql(ch.map((c) => c.sql))) remote.db.exec(sql);

    expect(dump(remote, 'products')).toEqual(dump(local, 'products'));
    expect(dump(remote, 'crawl_state')).toEqual(dump(local, 'crawl_state'));
    const ev = dump(remote, 'sale_events') as { name: string }[];
    expect(ev.map((e) => e.name)).toEqual(['手動', '自動']);
  });
});

describe('Node での巡回（Worker と同じパイプライン）', () => {
  it('探索 → 解決 → 価格更新 → 組み立てを通し、書き戻すと本番に同じ行ができる', async () => {
    const hit = (jan: string, price: number, w: string) => ({
      name: `テスト ${w} ${jan}`, url: `https://store.shopping.yahoo.co.jp/x/${jan}-${price}.html`, price, condition: 'new', janCode: jan,
      priceLabel: { defaultPrice: 10000, discountedPrice: price, fixedPrice: 12000 }, shipping: { code: 2 }, review: { rate: 4.4, count: 300 },
      image: { medium: 'https://i.example/a.jpg' }
    });
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const q = new URL(String(u)).searchParams;
      const w = q.get('query') ?? '';
      const jan = q.get('jan_code');
      if (jan) return new Response(JSON.stringify({ hits: [hit(jan, 7000, ''), hit(jan, 7500, '')] }));
      return new Response(JSON.stringify({ hits: [hit('4901234567894', 7000, w), hit('4900000000001', 5000, w)] }));
    }));
    const db = new LocalD1(schema());
    const remote = new LocalD1(schema());
    for (const d of [db, remote]) d.load('crawl_state', [{ key: 'genre_cursor', value: '1' }]); // 0 番は総合（楽天ランキング専用）
    db.track();
    const kvStore = new Map<string, string>();
    const kv = new LocalKV(async (k) => kvStore.get(k) ?? null);
    const q = new LocalQueue<Job>();
    const env = {
      ...tomlVars(readFileSync('wrangler.toml', 'utf8')),
      DISCOVER_GENRES_PER_RUN: '1', DISCOVER_WORDS_PER_GENRE: '1', YAHOO_SEARCH_URL: 'https://y.example/search',
      YAHOO_CLIENT_ID: 'test', DB: db, KV: kv, JOBS: q
    } as unknown as Env;

    const queued = await scheduleCrawl(env);
    expect(queued.queued).toBe(1);
    const r = await drain(env, q, Date.now() + 60_000);
    expect(r).toEqual({ done: 2, failed: 0, left: 0 }); // 探索 1・解決 1（2 件まとめて、その場で価格も更新）
    const built = await buildAndStore(env);
    expect(built.items).toBeGreaterThan(0);
    expect(kv.puts.has('tiers')).toBe(true);

    for (const sql of packSql(db.takeChanges().map((c) => c.sql))) remote.db.exec(sql);
    for (const t of ['products', 'source_codes', 'offers_daily', 'crawl_state', 'market_daily']) expect(dump(remote, t)).toEqual(dump(db, t));
    expect((dump(remote, 'products') as unknown[]).length).toBe(2);
  });

  it('設定ファイルの値を読み、巡回は Worker では止めてある', () => {
    const v = tomlVars(readFileSync('wrangler.toml', 'utf8'));
    expect(v.CRAWL_IN_WORKER).toBe('false');
    expect(v.SITE_URL).toBe('https://oktier.hitsuki.space');
    // Worker の cron は crawl.yml の起動（src/dispatch.ts）だけ。巡回そのものはしない
    expect(readFileSync('wrangler.toml', 'utf8')).toMatch(/^crons = \["47 \* \* \* \*"\]$/m);
    // offers_daily は出品者 1 人の日を見分けるのに直近 30 日だけ読む（読み込み行数を抑える）
    expect(loadPlan(1_800_000_000).find(([t]) => t === 'offers_daily')?.[1]).toMatch(/^day >= '\d{4}-\d{2}-\d{2}'$/);
  });
});
