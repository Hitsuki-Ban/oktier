// OpenAI の公式の使用量（組織の completions usage API）と、こちらの記録（本番 ai_usage）を UTC の日・モデル別に比べる。
// 読み取りだけ。Admin key（OPENAI_ADMIN_KEY）が無ければ何もしない。キーはログ・エラー文に出さない（getJson の失敗文は redact 済み）。
// 公式の数字がこちらより多ければ、その日の枠（ai_budget.used）を公式の合計まで上げる（記録漏れがあっても上限が効くように）。
import { getJson, redact } from './lib/http';
import { POOL_OF, utcDay, type BudgetDb } from './aiBudget';

type UsageResult = { model?: string | null; input_tokens?: number; output_tokens?: number; num_model_requests?: number };
type UsagePage = { data?: { start_time: number; results?: UsageResult[] }[]; has_more?: boolean; next_page?: string | null };
export type Official = Map<string, Map<string, { input: number; output: number; calls: number }>>; // 日 → モデル → 数

/** 公式の使用量を日（UTC）・モデル別に読む。start・end は UNIX 秒 */
export async function fetchOfficial(adminKey: string, start: number, end: number): Promise<Official> {
  const out: Official = new Map();
  let page: string | undefined;
  for (let i = 0; i < 10; i++) {
    const q = new URLSearchParams({ start_time: String(start), end_time: String(end), bucket_width: '1d', limit: '31' });
    q.append('group_by', 'model');
    if (page) q.set('page', page);
    const j = await getJson<UsagePage>('OpenAI usage', `https://api.openai.com/v1/organization/usage/completions?${q}`,
      { headers: { Authorization: `Bearer ${adminKey}` } }, { timeoutMs: 20000 });
    for (const b of j.data ?? []) {
      const day = utcDay(b.start_time * 1000);
      const m = out.get(day) ?? new Map();
      for (const r of b.results ?? []) {
        const k = r.model ?? '(不明)';
        const x = m.get(k) ?? { input: 0, output: 0, calls: 0 };
        x.input += r.input_tokens ?? 0; x.output += r.output_tokens ?? 0; x.calls += r.num_model_requests ?? 0;
        m.set(k, x);
      }
      out.set(day, m);
    }
    if (!j.has_more || !j.next_page) break;
    page = j.next_page;
  }
  return out;
}

export interface ReconcileRow { day: string; model: string; off: number; ours: number; diff: number; pool: string | null }

/** 照合して ai_reconcile に書き、枠の使用量を公式まで上げる。結果の行を返す（ログ用） */
export async function reconcile(db: BudgetDb, official: Official, nowSec = Math.floor(Date.now() / 1000)): Promise<ReconcileRow[]> {
  const rows: ReconcileRow[] = [];
  for (const [day, models] of official) {
    const ours = new Map((await db.query('SELECT model, calls, input, output FROM ai_usage WHERE day = ?', [day]))
      .map((r) => [String(r.model), { input: Number(r.input), output: Number(r.output), calls: Number(r.calls) }]));
    const names = new Set([...models.keys(), ...ours.keys()]);
    const poolOff: Record<string, number> = {};
    for (const model of names) {
      const o = models.get(model) ?? { input: 0, output: 0, calls: 0 };
      const u = ours.get(model) ?? { input: 0, output: 0, calls: 0 };
      const pool = POOL_OF[model] ?? null;
      const diff = o.input + o.output - (u.input + u.output);
      if (pool) poolOff[pool] = (poolOff[pool] ?? 0) + o.input + o.output;
      await db.query(
        `INSERT INTO ai_reconcile (day, model, off_input, off_output, off_calls, our_input, our_output, our_calls, diff, pool, checked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, model) DO UPDATE SET off_input = excluded.off_input, off_output = excluded.off_output, off_calls = excluded.off_calls,
           our_input = excluded.our_input, our_output = excluded.our_output, our_calls = excluded.our_calls, diff = excluded.diff, pool = excluded.pool, checked_at = excluded.checked_at`,
        [day, model, o.input, o.output, o.calls, u.input, u.output, u.calls, diff, pool, nowSec]);
      rows.push({ day, model, off: o.input + o.output, ours: u.input + u.output, diff, pool });
    }
    // 公式の合計がこちらの枠の使用量より多ければ、そちらを使う（行が無ければ作る）
    for (const [pool, n] of Object.entries(poolOff)) {
      await db.query(
        `INSERT INTO ai_budget (day, pool, used, reserved, calls) VALUES (?, ?, ?, 0, 0)
         ON CONFLICT(day, pool) DO UPDATE SET used = MAX(ai_budget.used, excluded.used)`, [day, pool, n]);
    }
  }
  return rows;
}

/** 巡回の始めに 1 度：今日と昨日（UTC）を照合して、ログの 1 行を返す。キーが無ければ null。失敗しても巡回は止めない */
export async function reconcileOnce(adminKey: string | undefined, db: BudgetDb, nowMs = Date.now()): Promise<string | null> {
  if (!adminKey) return null;
  try {
    const today0 = Math.floor(Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate()) / 1000);
    const official = await fetchOfficial(adminKey, today0 - 86400, Math.floor(nowMs / 1000));
    const rows = await reconcile(db, official, Math.floor(nowMs / 1000));
    const today = utcDay(nowMs);
    const t = rows.filter((r) => r.day === today);
    return `OpenAI の照合（${today} UTC、公式 / こちら / 差）：${t.map((r) => `${r.model}${r.pool ? `[${r.pool}]` : '[枠外]'} ${r.off} / ${r.ours} / ${r.diff >= 0 ? '+' : ''}${r.diff}`).join('、') || '使用なし'}（ai_reconcile に ${rows.length} 行）`;
  } catch (err) {
    return `OpenAI の照合に失敗（巡回は続ける）：${redact(String(err).split(adminKey).join('…')).slice(0, 160)}`;
  }
}
