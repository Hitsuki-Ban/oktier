import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalD1 } from '../src/node/localD1';
import { schema } from '../src/node/crawl';
import { budgetReport, budgetStats, d1Budget, estimateTokens, makeBudget, resetBudgetStats, utcDay } from '../src/aiBudget';
import { enrich, MAX_OUT } from '../src/ai';

const T0 = Date.UTC(2026, 11, 4, 12, 0, 0);
const setup = (limits = { hard: 1000, bulk: 5000 }, now = () => T0) => {
  const db = new LocalD1(schema());
  const bdb = d1Budget(db as unknown as D1Database);
  const lines: string[] = [];
  const b = makeBudget(bdb, limits, { now, log: (s) => lines.push(s) });
  const row = (pool: string, day = utcDay(now())) => db.db.prepare('SELECT used, reserved, calls FROM ai_budget WHERE day = ? AND pool = ?').get(day, pool);
  return { db, bdb, b, lines, row };
};

afterEach(() => { resetBudgetStats(); vi.unstubAllGlobals(); });

describe('OpenAI の枠（予約して、実績で確定）', () => {
  it('上限ちょうどまでは通り、1 でも超えれば通らない', async () => {
    const { b, row, lines } = setup();
    const t1 = await b.reserve('gpt-6.1-sol', 600);
    const t2 = await b.reserve('gpt-6-luna', 400); // sol と gpt-6-luna は同じ hard 枠。合わせて 1000 ちょうど
    expect(t1 && t2).toBeTruthy();
    expect(row('hard')).toEqual({ used: 0, reserved: 1000, calls: 0 });
    expect(await b.reserve('gpt-6.1-sol', 1)).toBeNull();
    expect(budgetStats.denied.hard).toBe(1);
    expect(lines.some((l) => /hard が上限：使用 0・予約中 1000 \/ 上限 1000/.test(l))).toBe(true);
    // bulk 枠は別
    expect(await b.reserve('gpt-5.6-luna', 5000)).toBeTruthy();
    expect(await b.reserve('gpt-5.6-luna', 1)).toBeNull();
  });
  it('1 回で上限を超える見込みは、行が無くても通らない', async () => {
    const { b, row } = setup();
    expect(await b.reserve('gpt-6.1-sol', 1001)).toBeNull();
    expect(row('hard')).toBeUndefined();
  });
  it('確定で予約を戻し、実績を足す。実績が見込みより少なければ、そのぶん次に使える', async () => {
    const { b, row } = setup();
    const t = (await b.reserve('gpt-6.1-sol', 800))!;
    expect(await b.reserve('gpt-6.1-sol', 300)).toBeNull();
    await b.settle(t, 250, 50);
    expect(row('hard')).toEqual({ used: 300, reserved: 0, calls: 1 });
    expect(await b.reserve('gpt-6.1-sol', 700)).toBeTruthy();
    expect(await b.reserve('gpt-6.1-sol', 1)).toBeNull();
  });
  it('並列の 2 本（別々の接続から同じ枠）：合わせて上限を超える 2 つの予約は片方だけ通る', async () => {
    const { db, b } = setup();
    const other = makeBudget(d1Budget(db as unknown as D1Database), { hard: 1000, bulk: 5000 }, { now: () => T0, log: () => {} });
    const r = await Promise.all([b.reserve('gpt-6.1-sol', 600), other.reserve('gpt-6-luna', 600)]);
    expect(r.filter(Boolean).length).toBe(1);
    // 予約は 1 文の条件つき UPSERT（読んでから書くのではない）
    const rows = db.db.prepare("SELECT reserved FROM ai_budget WHERE pool = 'hard'").all();
    expect(rows).toEqual([{ reserved: 600 }]);
  });
  it('知らないモデルは呼ばない', async () => {
    const { b, lines } = setup();
    expect(await b.reserve('gpt-7-ultra', 1)).toBeNull();
    expect(budgetStats.unknown).toBe(1);
    expect(lines[0]).toMatch(/gpt-7-ultra はどの枠にも入らない/);
    expect(await b.open('gpt-7-ultra')).toBe(false);
  });
  it('UTC の日またぎ：予約した日の行で確定し、次の日は新しい枠', async () => {
    let now = Date.UTC(2026, 11, 4, 23, 59, 59);
    const { b, row } = setup(undefined, () => now);
    const t = (await b.reserve('gpt-6.1-sol', 900))!;
    now = Date.UTC(2026, 11, 5, 0, 0, 1);
    expect(await b.reserve('gpt-6.1-sol', 900)).toBeTruthy(); // 12/5 の枠は空
    await b.settle(t, 100, 0);
    expect(row('hard', '2026-12-04')).toEqual({ used: 100, reserved: 0, calls: 1 });
    expect(row('hard', '2026-12-05')).toEqual({ used: 0, reserved: 900, calls: 0 });
  });
  it('DB に書けなければ呼ばない（予約が無いまま呼ばない）', async () => {
    const lines: string[] = [];
    const b = makeBudget({ query: async () => { throw new Error('D1 down'); } }, { hard: 1000, bulk: 5000 }, { log: (s) => lines.push(s) });
    expect(await b.reserve('gpt-5.6-luna', 1)).toBeNull();
    expect(lines[0]).toMatch(/予約に失敗したので呼ばない/);
  });
  it('巡回ログの 1 行：枠・使用量・上限・止めた件数', async () => {
    const { b, bdb } = setup();
    await b.settle((await b.reserve('gpt-5.6-luna', 100))!, 40, 10);
    await b.reserve('gpt-6.1-sol', 5000);
    const s = await budgetReport(bdb, { hard: 1000, bulk: 5000 }, T0);
    expect(s).toContain('hard 使用 0（0 回）・予約中 0 / 上限 1000・この回に止めた 1 件');
    expect(s).toContain('bulk 使用 50（1 回）・予約中 0 / 上限 5000・この回に止めた 0 件');
  });
  it('見積もり：日本語は 1 文字 1、ASCII は 3 文字で 1（多めに）', () => {
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('日本語abcd')).toBe(5);
  });
});

describe('enrich は枠を通して呼ぶ', () => {
  const facts = { title: 'TP-Link ルーター Archer AX55', rootGenre: 'PC', leafGenre: 'ルーター', shops: [], specs: {} } as never;
  const ok = { name: 'TP-Link Archer AX55 Wi-Fi 6 ルーター', kind: 'ルーター', brand: 'TP-Link', confidence: 'high', virtual: false, accessory: false, desc: '', tags: [], specs: [], ser: null };
  const reply = (o: unknown, usage = { prompt_tokens: 1200, completion_tokens: 80 }) =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o) } }], usage }), { status: 200, headers: { 'content-type': 'application/json' } });
  it('呼ぶ前に「入力の見積もり＋出力の上限」を予約し、呼んだ後に実績で確定する。max_completion_tokens を必ず付ける', async () => {
    const f = vi.fn(async () => reply(ok));
    vi.stubGlobal('fetch', f);
    const { b, row } = setup({ hard: 1000, bulk: 100_000 });
    const spy = vi.spyOn(b, 'reserve');
    await enrich('k', { model: 'gpt-5.6-luna', effort: 'low' }, facts, { budget: b });
    const est = spy.mock.calls[0][1];
    expect(est).toBeGreaterThan(MAX_OUT);
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body)).max_completion_tokens).toBe(MAX_OUT);
    expect(row('bulk')).toEqual({ used: 1280, reserved: 0, calls: 1 });
  });
  it('呼び出しが失敗しても予約は戻す', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 400 })));
    const { b, row } = setup({ hard: 1000, bulk: 100_000 });
    await expect(enrich('k', { model: 'gpt-5.6-luna', effort: 'low' }, facts, { budget: b })).rejects.toThrow();
    expect(row('bulk')).toEqual({ used: 0, reserved: 0, calls: 0 });
  });
  it('枠が無ければ OpenAI を呼ばない', async () => {
    const f = vi.fn(async () => reply(ok));
    vi.stubGlobal('fetch', f);
    const { b } = setup({ hard: 1000, bulk: 10 });
    expect(await enrich('k', { model: 'gpt-5.6-luna', effort: 'low' }, facts, { budget: b })).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});
