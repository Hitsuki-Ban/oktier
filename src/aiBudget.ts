// OpenAI の 1 日（UTC）の枠。呼ぶ前に見込み（入力の見積もり＋出力の上限）を本番 D1 に予約し、呼んだ後に実績で確定する。
// 予約は 1 文の条件つき UPSERT（used＋reserved＋見込み ≤ 上限 のときだけ足す）なので、並列の巡回・Worker と同時でも二重に通らない。
// 知らないモデルは、どの枠にも入らないので呼ばない（無料枠の外に出ないように）。
import { redact } from './lib/http';

/** モデル → 枠。ここに無いモデルは呼ばない */
export const POOL_OF: Record<string, 'hard' | 'bulk'> = {
  'gpt-6.1-sol': 'hard',
  'gpt-6-luna': 'hard',
  'gpt-5.6-luna': 'bulk'
};
export type Pool = 'hard' | 'bulk';

/** 予約・確定に使う DB（Worker の D1、Actions では本番 D1 の HTTP API、テストでは LocalD1） */
export interface BudgetDb { query(sql: string, params: unknown[]): Promise<Record<string, unknown>[]> }
/** D1Database（と LocalD1）を BudgetDb に */
export const d1Budget = (db: D1Database): BudgetDb => ({
  query: async (sql, params) => (await db.prepare(sql).bind(...params).all<Record<string, unknown>>()).results ?? []
});

export interface Ticket { day: string; pool: Pool; est: number; model?: string }
export interface AiBudget {
  /** 呼ぶ前に予約する。上限・知らないモデル・DB の失敗なら null（呼ばない） */
  reserve(model: string, est: number): Promise<Ticket | null>;
  /** 呼んだ後（失敗でも必ず）：予約を戻し、実績を足す。失敗なら input・output は 0 */
  settle(t: Ticket, input: number, output: number): Promise<void>;
  /** 今その枠にまだ余りがあるか（読むだけ。ジョブを積むかの見当） */
  open(model: string): Promise<boolean>;
  limits: Record<Pool, number>;
}

/** この実行で止めた呼び出しの数（枠ごと）。巡回ログ用 */
export const budgetStats = { denied: {} as Record<string, number>, unknown: 0, errors: 0 };
export function resetBudgetStats() { Object.assign(budgetStats, { denied: {}, unknown: 0, errors: 0 }); }

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** 送る文のトークン数の見積もり（多めに）：ASCII は 3 文字で 1、それ以外は 1 文字で 1 */
export function estimateTokens(text: string): number {
  let ascii = 0, other = 0;
  for (const ch of text) (ch.charCodeAt(0) < 128 ? ascii++ : other++);
  return Math.ceil(ascii / 3) + other;
}

// 引数は番号なしの ?（D1 の HTTP API でも同じに通るように）
const RESERVE = `INSERT INTO ai_budget (day, pool, used, reserved, calls) SELECT ?, ?, 0, ?, 0 WHERE ? <= ?
  ON CONFLICT(day, pool) DO UPDATE SET reserved = ai_budget.reserved + excluded.reserved
  WHERE ai_budget.used + ai_budget.reserved + excluded.reserved <= ?
  RETURNING used, reserved`;
const SETTLE = `UPDATE ai_budget SET reserved = MAX(0, reserved - ?), used = used + ?, calls = calls + ? WHERE day = ? AND pool = ?`;
const USAGE = `INSERT INTO ai_usage (day, model, calls, input, output) VALUES (?, ?, 1, ?, ?)
  ON CONFLICT(day, model) DO UPDATE SET calls = ai_usage.calls + 1, input = ai_usage.input + excluded.input, output = ai_usage.output + excluded.output`;

export function makeBudget(db: BudgetDb, limits: Record<Pool, number>, opts: { now?: () => number; log?: (s: string) => void } = {}): AiBudget {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((s: string) => console.log(s));
  const told = new Set<string>();
  return {
    limits,
    async reserve(model, est) {
      const pool = POOL_OF[model];
      if (!pool) {
        budgetStats.unknown++;
        if (!told.has(`?${model}`)) { told.add(`?${model}`); log(`OpenAI の枠：${model} はどの枠にも入らないので呼ばない`); }
        return null;
      }
      const day = utcDay(now());
      const n = Math.max(1, Math.ceil(est));
      try {
        const rows = await db.query(RESERVE, [day, pool, n, n, limits[pool], limits[pool]]);
        if (rows.length) return { day, pool, est: n, model };
      } catch (err) {
        budgetStats.errors++;
        log(`OpenAI の枠：予約に失敗したので呼ばない（${redact(String(err)).slice(0, 120)}）`);
        return null;
      }
      budgetStats.denied[pool] = (budgetStats.denied[pool] ?? 0) + 1;
      if (!told.has(`${day}|${pool}`)) {
        told.add(`${day}|${pool}`);
        const r = (await db.query('SELECT used, reserved FROM ai_budget WHERE day = ? AND pool = ?', [day, pool]).catch(() => []))[0];
        log(`OpenAI の枠 ${pool} が上限：使用 ${Number(r?.used ?? 0)}・予約中 ${Number(r?.reserved ?? 0)} / 上限 ${limits[pool]}（${day} UTC）。この枠の呼び出しを止める`);
      }
      return null;
    },
    async settle(t, input, output) {
      const used = Math.max(0, Math.round(input + output));
      try {
        await db.query(SETTLE, [t.est, used, used > 0 ? 1 : 0, t.day, t.pool]);
        // モデル別の記録（OpenAI の公式の使用量との照合に使う。src/aiReconcile.ts）
        if (used > 0 && t.model) await db.query(USAGE, [t.day, t.model, Math.max(0, Math.round(input)), Math.max(0, Math.round(output))]);
      } catch (err) {
        budgetStats.errors++;
        log(`OpenAI の枠：確定に失敗（${t.pool}、実績 ${used}、予約 ${t.est}）：${redact(String(err)).slice(0, 120)}`);
      }
    },
    async open(model) {
      const pool = POOL_OF[model];
      if (!pool) return false;
      const r = (await db.query('SELECT used + reserved AS n FROM ai_budget WHERE day = ? AND pool = ?', [utcDay(now()), pool]).catch(() => null));
      if (!r) return false;
      return Number(r[0]?.n ?? 0) < limits[pool];
    }
  };
}

/** 巡回ログの 1 行：枠ごとの使用量・予約中・上限・この回に止めた件数 */
export async function budgetReport(db: BudgetDb, limits: Record<Pool, number>, now = Date.now()): Promise<string> {
  const day = utcDay(now);
  const rows = await db.query('SELECT pool, used, reserved, calls FROM ai_budget WHERE day = ?', [day]).catch(() => [] as Record<string, unknown>[]);
  const by = new Map(rows.map((r) => [String(r.pool), r]));
  const part = (p: Pool) => { const r = by.get(p); return `${p} 使用 ${Number(r?.used ?? 0)}（${Number(r?.calls ?? 0)} 回）・予約中 ${Number(r?.reserved ?? 0)} / 上限 ${limits[p]}・この回に止めた ${budgetStats.denied[p] ?? 0} 件`; };
  return `OpenAI の枠（${day} UTC、本番 D1）：${part('hard')}、${part('bulk')}${budgetStats.unknown ? `、知らないモデルで止めた ${budgetStats.unknown} 件` : ''}${budgetStats.errors ? `、D1 の失敗 ${budgetStats.errors} 回` : ''}`;
}
