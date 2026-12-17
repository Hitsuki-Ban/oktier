// Cloudflare の API（D1・KV）を GitHub Actions から呼ぶ。トークンは環境変数から読み、ログに出さない。
import { redact } from '../lib/http';

export interface CfConfig { token: string; accountId: string; d1Id: string; kvId: string }

const API = 'https://api.cloudflare.com/client/v4';

async function call(c: CfConfig, path: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}/accounts/${c.accountId}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${c.token}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(60_000)
    }).catch((e) => { throw new Error(`Cloudflare API に接続できません: ${redact(String(e))}`); });
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await res.body?.cancel(); await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
    return res;
  }
}

/** この回に D1 の API が数えた読み取り（行）。無料枠の歯止めに使う（src/node/readCache.ts） */
export const d1Reads = { n: 0 };

export interface D1Result<T> { results: T[]; meta: { rows_written?: number; rows_read?: number } }

export async function d1Query<T = Record<string, unknown>>(c: CfConfig, sql: string, params: unknown[] = []): Promise<D1Result<T>[]> {
  const res = await call(c, `/d1/database/${c.d1Id}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params.length ? { sql, params } : { sql })
  });
  const j = (await res.json().catch(() => ({}))) as { success?: boolean; errors?: { message?: string }[]; result?: { results?: T[]; meta?: D1Result<T>['meta'] }[] };
  if (!res.ok || !j.success) throw new Error(`D1 の API が ${res.status}: ${redact((j.errors ?? []).map((e) => e.message).join('; ').slice(0, 300))}`);
  for (const r of j.result ?? []) d1Reads.n += Number(r.meta?.rows_read ?? 0) || 0;
  return (j.result ?? []).map((r) => ({ results: r.results ?? [], meta: r.meta ?? {} }));
}

/**
 * テーブルを rowid 順にページで読む。from を渡すと rowid がそれより大きい行だけ（rowid で飛ぶので、D1 が数える読み取りもその行だけ）。
 * where だけで絞ると、索引の無い列では D1 は表を丸ごと数える（読み取りが減らない）
 */
export async function d1ReadAll(c: CfConfig, table: string, where = '1', pageSize = 2000, from = 0): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let last = from;
  for (;;) {
    const [{ results: rows }] = await d1Query(c, `SELECT rowid AS _rid, * FROM ${table} WHERE rowid > ? AND (${where}) ORDER BY rowid LIMIT ?`, [last, pageSize]);
    out.push(...rows);
    if (rows.length < pageSize) return out;
    last = Number(rows[rows.length - 1]._rid);
  }
}

/** D1 Time Travel の今の bookmark（戻すときの印。秘密ではない） */
export async function d1Bookmark(c: CfConfig): Promise<string> {
  const res = await call(c, `/d1/database/${c.d1Id}/time_travel/bookmark`, { method: 'GET' });
  const j = (await res.json().catch(() => ({}))) as { success?: boolean; result?: { bookmark?: string } };
  if (!res.ok || !j.success || !j.result?.bookmark) throw new Error(`HTTP ${res.status}`);
  return j.result.bookmark;
}

export async function kvGet(c: CfConfig, key: string): Promise<string | null> {
  const res = await call(c, `/storage/kv/namespaces/${c.kvId}/values/${encodeURIComponent(key)}`, { method: 'GET' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`KV の読み込みが ${res.status}`);
  return res.text();
}

/** KV の値をバイト列のまま読む（gzip の控えなど）。無ければ null */
export async function kvGetBytes(c: CfConfig, key: string): Promise<Uint8Array | null> {
  const res = await call(c, `/storage/kv/namespaces/${c.kvId}/values/${encodeURIComponent(key)}`, { method: 'GET' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`KV の読み込みが ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function kvPutBytes(c: CfConfig, key: string, value: Uint8Array): Promise<void> {
  const res = await call(c, `/storage/kv/namespaces/${c.kvId}/values/${encodeURIComponent(key)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: value
  });
  if (!res.ok) throw new Error(`KV の書き込みが ${res.status}`);
}

export async function kvPut(c: CfConfig, key: string, value: string): Promise<void> {
  const res = await call(c, `/storage/kv/namespaces/${c.kvId}/values/${encodeURIComponent(key)}`, {
    method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: value
  });
  if (!res.ok) throw new Error(`KV の書き込みが ${res.status}`);
}
