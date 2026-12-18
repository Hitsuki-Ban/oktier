import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import type { Job } from '../src/jobs';
import { INLINE_MAX, LocalD1, LocalKV, LocalQueue, lit, packSql, upsertBound, upsertSql } from '../src/node/localD1';
import { drain, loadPlan, schema, tomlVars, WriteCounter } from '../src/node/crawl';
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

  it('1 文が D1 の上限に近い行（冬セールの steam_trust）は値を ? で渡す形も返し、それで書いても同じ中身になる', async () => {
    const local = new LocalD1(schema());
    const remote = new LocalD1(schema());
    local.track();
    const big = JSON.stringify(Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [String(i * 10), [0, 0, 1]])));
    expect(Buffer.byteLength(big)).toBeGreaterThan(INLINE_MAX);
    await local.prepare("INSERT INTO crawl_state (key, value) VALUES ('steam_trust', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(big).run();
    await local.prepare("INSERT INTO crawl_state (key, value) VALUES ('small', 'It''s')").run();
    const ch = local.takeChanges();
    const longOne = ch.find((c) => c.sql.includes('steam_trust'));
    expect(longOne?.bound?.sql).toBe('INSERT INTO crawl_state (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    expect(longOne?.bound?.params).toEqual(['steam_trust', big]);
    expect(ch.find((c) => c.sql.includes("'small'"))?.bound).toBeUndefined();
    for (const sql of packSql(ch.filter((c) => !c.bound).map((c) => c.sql))) remote.db.exec(sql);
    for (const c of ch) if (c.bound) remote.db.prepare(c.bound.sql).run(...c.bound.params);
    expect(dump(remote, 'crawl_state')).toEqual(dump(local, 'crawl_state'));
  });

  it('? で渡す形は埋め込みの文と同じ列・同じ衝突時の扱い', () => {
    expect(upsertBound('rank_daily', { product_id: 1, day: 'd', genre_id: 'g', rank: NaN }, ['product_id', 'day', 'genre_id']))
      .toEqual({ sql: 'INSERT INTO rank_daily (product_id,day,genre_id,rank) VALUES (?,?,?,?) ON CONFLICT(product_id,day,genre_id) DO UPDATE SET rank = excluded.rank', params: [1, 'd', 'g', null] });
    expect(upsertBound('sale_events', { id: 1, name: 'x' }, ['id']).sql).toMatch(/WHERE sale_events.source != 'manual'$/);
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
  it('長期の要約（long）だけの変化は、画面に使う値（1 年の最安・その日・300 日・全期間の最安）が変わったときだけ書く', async () => {
    const d = new LocalD1(schema());
    seed(d);
    const L = (lo: number, med: number, n = 365, all = 500) => JSON.stringify({ y1: { lo, d: 20261207, n, near: 3, med }, all: { lo: all, d: 20200101, first: 20190101 }, m0: 202601, m: [lo] });
    d.db.prepare('UPDATE products SET long = ? WHERE id IN (1, 2)').run(L(900, 1500));
    d.load('products', d.db.prepare('SELECT * FROM products').all() as Record<string, unknown>[]);
    d.track();
    // 中央値だけ変わった → 書かず印に
    await d.prepare('UPDATE products SET last_refresh = 5000, long = ? WHERE id = 1').bind(L(900, 1400)).run();
    // 1 年の最安が変わった → 書く
    await d.prepare('UPDATE products SET last_refresh = 5000, long = ? WHERE id = 2').bind(L(850, 1500)).run();
    const ch = d.takeChanges({ markMaxAge: 86400 });
    expect(ch).toHaveLength(1);
    expect(ch[0].sql).toContain('"lo":850');
    expect([...d.lastTake.marks]).toEqual([[1, 5000]]);
    // 値段が変わって行を書くときは、たまっていた long の中身もいっしょに入る
    await d.prepare("UPDATE products SET hist = '[[1,95]]' WHERE id = 1").run();
    const ch2 = d.takeChanges({ markMaxAge: 86400 });
    expect(ch2).toHaveLength(1);
    expect(ch2[0].sql).toContain('"med":1400');
    // 300 日をまたいだ → 書く
    await d.prepare('UPDATE products SET long = ? WHERE id = 2').bind(L(850, 1500, 299)).run();
    expect(d.takeChanges({ markMaxAge: 86400 })).toHaveLength(1);
  });
  it('long が NULL から値ありに変わったときは、値段が同じでも必ず書く', async () => {
    const d = new LocalD1(schema());
    seed(d);
    d.track();
    const v = JSON.stringify({ y1: { lo: 900, d: 20261207, n: 365, near: 3, med: 1500 }, all: { lo: 500, d: 20200101, first: 20190101 }, m0: 202601, m: [900] });
    // 値段も時刻もそのまま、long だけ NULL → 値あり
    await d.prepare('UPDATE products SET long = ? WHERE id = 1').bind(v).run();
    // 時刻と long が変わった（取り直しで long が初めて入った）
    await d.prepare('UPDATE products SET last_refresh = 5000, long = ? WHERE id = 2').bind(JSON.stringify({ all: { lo: 500, d: 20200101, first: 20190101 } })).run();
    const ch = d.takeChanges({ markMaxAge: 86400 });
    expect(ch.map((c) => c.table)).toEqual(['products', 'products']);
    expect(d.lastTake.marks.size).toBe(0);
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


describe('毎時枠の順番（表示価格がいちばん安い店が Amazon の S/A を先に）', () => {
  it('Amazon が最安の S/A を先に、あとは古い順', async () => {
    const d = new LocalD1(schema());
    const now = 100_000;
    const ago = (m: number) => now - m * 60;
    const card = (k: string) => JSON.stringify({ sh: [{ k }, { k: k === 'a' ? 'y' : 'a' }] });
    // 1 = S・Yahoo! 最安・いちばん古い、2 = A・Amazon 最安、3 = S・Amazon 最安、4 = 境の B・Amazon 最安（S/A ではない）
    const rows: [number, number, string][] = [[1, ago(300), 'y'], [2, ago(70), 'a'], [3, ago(60), 'a'], [4, ago(400), 'a']];
    d.load('products', rows.map(([id, t, k]) => ({ id, item_key: `49000000000${id}`, title: 't', first_seen: 1, last_refresh: t, metrics: '{"real":0.1}', card: card(k) })));
    d.load('crawl_state', [{ key: 'priority', value: JSON.stringify({ S: [1, 3], A: [2], border: [4] }) }]);
    const env = { DB: d, REFRESH_PER_RUN: '10', PRIORITY_SLOT: '10', REFRESH_MODE: 'priority' } as unknown as Env;
    const p = await refreshPlan(env, now);
    expect(p.all.slice(0, 4)).toEqual([2, 3, 4, 1]);
    expect(p.amzHot).toBe(2);
  });
});

describe('D1 の書き込みの日ごとの数（12/6）', () => {
  it('日付をまたいだ回は、前の日の分を新しい日に持ち越さない', () => {
    const c = WriteCounter.fromStored(JSON.stringify({ day: '2026-12-04', n: 84000 }), '2026-12-04');
    expect(c.add('2026-12-04', 900)).toEqual({ day: '2026-12-04', n: 84900, rolled: false });
    expect(c.add('2026-12-05', 700)).toEqual({ day: '2026-12-05', n: 700, rolled: true });
    expect(c.add('2026-12-05', 300).n).toBe(1000);
  });
  it('置いてある値が別の日なら 0 から', () => {
    expect(WriteCounter.fromStored(JSON.stringify({ day: '2026-12-05', n: 88000 }), '2026-12-06').n).toBe(0);
    expect(WriteCounter.fromStored(undefined, '2026-12-06').n).toBe(0);
  });
});
