import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { LocalD1 } from '../src/node/localD1';
import { schema } from '../src/node/crawl';
import { d1Budget, makeBudget } from '../src/aiBudget';
import { reconcile, reconcileOnce, type Official } from '../src/aiReconcile';

const mk = () => { const db = new LocalD1(schema()); return { db, bdb: d1Budget(db as unknown as D1Database) }; };
const get = (db: LocalD1, sql: string) => db.db.prepare(sql).all();
afterEach(() => vi.unstubAllGlobals());

describe('OpenAI の公式の使用量との照合', () => {
  it('確定のたびに、本番 ai_usage にモデル別の実績を足す', async () => {
    const { db, bdb } = mk();
    const b = makeBudget(bdb, { hard: 900_000, bulk: 9_000_000 }, { now: () => Date.UTC(2026, 10, 1), log: () => {} });
    await b.settle((await b.reserve('gpt-5.6-luna', 100))!, 70, 30);
    await b.settle((await b.reserve('gpt-5.6-luna', 100))!, 0, 0); // 失敗した呼び出しは数えない
    expect(get(db, 'SELECT day, model, calls, input, output FROM ai_usage')).toEqual([{ day: '2026-11-01', model: 'gpt-5.6-luna', calls: 1, input: 70, output: 30 }]);
  });
  it('モデル別に比べて ai_reconcile に残し、公式が多ければ枠の使用量を公式の合計まで上げる', async () => {
    const { db, bdb } = mk();
    db.db.exec("INSERT INTO ai_usage VALUES ('2026-11-01', 'gpt-6.1-sol', 3, 500, 100), ('2026-11-01', 'gpt-5.6-luna', 9, 9000, 1000)");
    db.db.exec("INSERT INTO ai_budget VALUES ('2026-11-01', 'hard', 600, 0, 3), ('2026-11-01', 'bulk', 10000, 0, 9)");
    const off: Official = new Map([['2026-11-01', new Map([
      ['gpt-6.1-sol', { input: 500, output: 100, calls: 3 }],
      ['gpt-6-luna', { input: 300, output: 50, calls: 2 }],       // 記録漏れ（評価など）
      ['gpt-5.6-luna', { input: 8000, output: 1000, calls: 8 }],  // 公式の方が少ない
      ['gpt-9-other', { input: 10, output: 0, calls: 1 }]         // 枠の外
    ])]]);
    const rows = await reconcile(bdb, off, 1000);
    expect(rows.find((r) => r.model === 'gpt-6-luna')).toMatchObject({ off: 350, ours: 0, diff: 350, pool: 'hard' });
    expect(rows.find((r) => r.model === 'gpt-5.6-luna')).toMatchObject({ diff: -1000 });
    expect(rows.find((r) => r.model === 'gpt-9-other')).toMatchObject({ pool: null });
    expect(get(db, "SELECT pool, used FROM ai_budget ORDER BY pool")).toEqual([{ pool: 'bulk', used: 10000 }, { pool: 'hard', used: 950 }]);
    expect(get(db, "SELECT model, off_input, off_output, off_calls, our_input, our_output, our_calls, diff, pool, checked_at FROM ai_reconcile WHERE model = 'gpt-6.1-sol'"))
      .toEqual([{ model: 'gpt-6.1-sol', off_input: 500, off_output: 100, off_calls: 3, our_input: 500, our_output: 100, our_calls: 3, diff: 0, pool: 'hard', checked_at: 1000 }]);
    // 2 回目は上書き（1 日 1 行）
    await reconcile(bdb, off, 2000);
    expect(get(db, 'SELECT COUNT(*) AS n FROM ai_reconcile')).toEqual([{ n: 4 }]);
  });
  it('Admin key が無ければ何もしない。公式の API は日・モデル別に読み、キーはログに出さない', async () => {
    const { bdb } = mk();
    expect(await reconcileOnce(undefined, bdb)).toBeNull();
    const key = 'sk-admin-THISISNOTAREALKEY0123456789abcdef';
    const f = vi.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify({ data: [{ start_time: Date.UTC(2026, 10, 1) / 1000, results: [{ model: 'gpt-5.6-luna', input_tokens: 10, output_tokens: 5, num_model_requests: 1 }] }], has_more: false }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    const line = await reconcileOnce(key, bdb, Date.UTC(2026, 10, 1, 12));
    const [url, init] = f.mock.calls[0];
    expect(url).toContain('/v1/organization/usage/completions?');
    expect(url).toContain('bucket_width=1d');
    expect(url).toContain('group_by=model');
    expect(url).not.toContain(key);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${key}`);
    expect(line).toContain('gpt-5.6-luna[bulk] 15 / 0 / +15');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`invalid key ${key}`, { status: 401 })));
    const bad = await reconcileOnce(key, bdb, Date.UTC(2026, 10, 1, 12));
    expect(bad).toMatch(/照合に失敗/);
    expect(bad).not.toContain(key);
    expect(bad).not.toContain('THISISNOTAREALKEY');
  });
  it('12/4 の下限を入れるマイグレーション：本番に当てると、予約制の行に足される', () => {
    const db = new LocalD1(schema());
    db.db.exec("INSERT INTO ai_budget VALUES ('2026-12-04', 'bulk', 250000, 0, 60)");
    db.db.exec(readFileSync('migrations/0008_ai_seed_20261204.sql', 'utf8'));
    expect(get(db, "SELECT pool, used FROM ai_budget ORDER BY pool")).toEqual([{ pool: 'bulk', used: 4612024 }, { pool: 'hard', used: 1583112 }]);
    expect(schema().some((s) => s.includes('1081439') || s.includes('195496'))).toBe(false); // 手元の D1 には入れない
  });
});
