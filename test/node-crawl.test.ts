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
    // 取り直しのやり方（REFRESH_MODE）が無い組み立て（管理用の組み立てなど）でも、優先の並びを画面の Tier とそろえる
    const prio = (db.db.prepare("SELECT value FROM crawl_state WHERE key = 'priority'").get() as { value: string } | undefined)?.value;
    expect(prio).toBeTruthy();
    const tiers = JSON.parse(kv.puts.get('tiers')!) as { items: { t: string; c: { id: number } }[] };
    expect(new Set(JSON.parse(prio!).S)).toEqual(new Set(tiers.items.filter((x) => x.t === 'S').map((x) => x.c.id)));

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

describe('D1 の書き込みを減らす', () => {
  const seed = (d: LocalD1) => {
    d.load('products', [{ id: 1, item_key: '4900000000001', title: 'a', first_seen: 1, last_refresh: 1000, hist: '[[1,100]]', metrics: '{}', card: '{}' },
      { id: 2, item_key: '4900000000002', title: 'b', first_seen: 1, last_refresh: 1000, hist: '[[1,100]]' }]);
    d.load('offers_daily', [{ product_id: 1, day: '2026-12-04', seller: 'a', price: 100, points: 0, ship: 0, ship_known: 1, url: 'u', offers_n: 1 }]);
  };
  it('同じ中身の行は送らず、last_refresh だけ変わった商品は時刻だけを返す', async () => {
    const d = new LocalD1(schema());
    seed(d);
    d.track();
    // 同じ日・同じ値段の出品を書き直す（REPLACE）→ 送らない
    await d.prepare("INSERT OR REPLACE INTO offers_daily (product_id, day, seller, price, points, ship, ship_known, url, offers_n) VALUES (1, '2026-12-04', 'a', 100, 0, 0, 1, 'u', 1)").run();
    // 値段が同じ取り直し（時刻だけ）→ 送らず marks に
    await d.prepare('UPDATE products SET last_refresh = 5000 WHERE id = 1').run();
    // 値段が変わった → 送る
    await d.prepare("UPDATE products SET last_refresh = 5000, hist = '[[1,90]]' WHERE id = 2").run();
    // 新しい日の出品 → 送る
    await d.prepare("INSERT INTO offers_daily (product_id, day, seller, price, points, ship, ship_known, url, offers_n) VALUES (1, '2026-12-05', 'a', 100, 0, 0, 1, 'u', 1)").run();
    const ch = d.takeChanges({ markMaxAge: 86400 });
    expect(ch.map((c) => c.table).sort()).toEqual(['offers_daily', 'products']);
    expect(ch.find((c) => c.table === 'products')!.sql).toContain("'[[1,90]]'");
    expect(d.lastTake.same).toBe(1);
    expect([...d.lastTake.marks]).toEqual([[1, 5000]]);
    // 送った行は本番と同じ中身として覚える（同じ変更をもう一度しても送らない）
    await d.prepare("UPDATE products SET hist = '[[1,90]]' WHERE id = 2").run();
    expect(d.takeChanges({ markMaxAge: 86400 })).toEqual([]);
  });
  it('本番の last_refresh が 1 日より古ければ、時刻だけでも商品の行を書く', async () => {
    const d = new LocalD1(schema());
    seed(d);
    d.track();
    await d.prepare('UPDATE products SET last_refresh = ? WHERE id = 1').bind(1000 + 86400).run();
    expect(d.takeChanges({ markMaxAge: 86400 }).map((c) => c.table)).toEqual(['products']);
    expect(d.lastTake.marks.size).toBe(0);
  });
});

describe('OpenAI の使用量（ai_usage）の書き戻し', () => {
  const rec = (d: LocalD1, i: number, o: number) => d.prepare(
    'INSERT INTO ai_usage (day, model, calls, input, output) VALUES (?, ?, 1, ?, ?) ON CONFLICT(day, model) DO UPDATE SET calls = calls + 1, input = input + excluded.input, output = output + excluded.output'
  ).bind('2026-12-04', 'm', i, o).run();
  const row = (d: LocalD1) => d.db.prepare('SELECT calls, input, output FROM ai_usage').all();
  it('この回に増えたぶんだけを本番に足す（途中で他から書かれても数え落とさない・2 回送っても二重に数えない）', async () => {
    const remote = new LocalD1(schema());
    await rec(remote, 100, 10);
    const d = new LocalD1(schema());
    d.load('ai_usage', remote.db.prepare('SELECT * FROM ai_usage').all() as Record<string, unknown>[]);
    d.track();
    await rec(d, 50, 5);
    await rec(remote, 7, 1); // この回の途中で、他（Worker など）が本番に書いた
    for (const sql of packSql(d.takeChanges().map((c) => c.sql))) remote.db.exec(sql);
    expect(row(remote)).toEqual([{ calls: 3, input: 157, output: 16 }]);
    expect(d.takeChanges()).toEqual([]);
    await rec(d, 20, 2); // 次の書き戻し（途中の組み立てのあと）
    for (const sql of packSql(d.takeChanges().map((c) => c.sql))) remote.db.exec(sql);
    expect(row(remote)).toEqual([{ calls: 4, input: 177, output: 18 }]);
  });
  it('本番に行が無い日は、そのまま入る', async () => {
    const remote = new LocalD1(schema());
    const d = new LocalD1(schema());
    d.track();
    await rec(d, 30, 3);
    for (const sql of packSql(d.takeChanges().map((c) => c.sql))) remote.db.exec(sql);
    expect(row(remote)).toEqual([{ calls: 1, input: 30, output: 3 }]);
  });
});

import { refreshPlan } from '../src/pipeline';
describe('優先度つきの取り直し', () => {
  it('優先枠（S → アリ付き → 境の B → A）を 55 分で、残りの A を 3 時間で、そのほかを 6 時間で', async () => {
    const d = new LocalD1(schema());
    const now = 100_000;
    const ago = (m: number) => now - m * 60;
    // id: 1,2 = S、3 = アリ付き、4 = 境の B、5,6 = A（枠 5 件なので 6 は「残りの A」）、7,8 = そのほか
    const rows = [[1, ago(60)], [2, ago(30)], [3, ago(70)], [4, ago(56)], [5, ago(80)], [6, ago(200)], [7, ago(400)], [8, ago(100)]];
    d.load('products', rows.map(([id, t]) => ({ id, item_key: `49000000000${id}`, title: 't', first_seen: 1, last_refresh: t, metrics: '{"real":0.1}' })));
    d.load('votes', [{ product_id: 3, voter: 'v', created_at: 1 }]);
    d.load('crawl_state', [{ key: 'priority', value: JSON.stringify({ S: [1, 2], A: [5, 6], border: [4] }) }]);
    const env = { DB: d, REFRESH_PER_RUN: '10', PRIORITY_SLOT: '5', REFRESH_MODE: 'priority' } as unknown as Env;
    const p = await refreshPlan(env, now);
    // 2 は 30 分前なので取り直さない。6 は優先枠の外の A で 200 分前（3 時間を過ぎた）。8 は 100 分前なので 6 時間に届かない
    expect(p.all).toEqual([5, 3, 1, 4, 6, 7]);
    expect([p.hot, p.warm, p.rest, p.hotPool]).toEqual([4, 1, 1, 5]);
    expect(p.hotKinds).toEqual({ S: 1, アリ: 1, 境のB: 1, A: 1 });
    // legacy（切り替えで前のやり方に戻す）：優先枠を使わず、6 時間より前の物を古い順だけ
    const old = await refreshPlan({ ...env, REFRESH_MODE: 'legacy' } as Env, now);
    expect(old.all).toEqual([7]);
    expect(old.mode).toBe('legacy');
  });
});

import { aiRoutes } from '../src/pipeline';
describe('OpenAI の 1 日の上限（sol と gpt-6-luna は 1 つの枠）', () => {
  const day = new Date().toISOString().slice(0, 10);
  const setup = (rows: [string, number][], over: Record<string, string> = {}) => {
    const db = new LocalD1(schema());
    for (const [m, n] of rows) db.db.prepare('INSERT INTO ai_usage (day, model, calls, input, output) VALUES (?, ?, 1, ?, 0)').run(day, m, n);
    const vars = tomlVars(readFileSync('wrangler.toml', 'utf8'));
    return aiRoutes({ ...vars, OPENAI_MODEL_HARD: 'gpt-6.1-sol', ...over, DB: db } as unknown as Env);
  };
  it('sol と gpt-6-luna の合計が 800,000 に達したら、どちらも止める。gpt-5.6-luna は別の枠', async () => {
    let r = setup([['gpt-6.1-sol', 500_000], ['gpt-6-luna', 299_999]]);
    expect(await r.budget.allow!('gpt-6.1-sol')).toBe(true);
    r = setup([['gpt-6.1-sol', 500_000], ['gpt-6-luna', 300_000]]);
    expect(await r.budget.allow!('gpt-6.1-sol')).toBe(false);
    expect(await r.budget.allow!('gpt-6-luna')).toBe(false);
    expect(await r.budget.allow!('gpt-5.6-luna')).toBe(true);
    expect(r.limits).toEqual({ 'gpt-5.6-luna': 9_000_000, 'gpt-6.1-sol+gpt-6-luna': 800_000 });
  });
  it('格上げのモデルが空なら hard は無い（設定の既定）', () => {
    const vars = tomlVars(readFileSync('wrangler.toml', 'utf8'));
    expect(vars.OPENAI_MODEL_HARD).toBe('');
    expect(aiRoutes({ ...vars, DB: new LocalD1(schema()) } as unknown as Env).hard).toBeUndefined();
  });
});
