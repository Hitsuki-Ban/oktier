// D1 の読み取りを減らす（無料枠は 1 日 500 万行。アカウントの 2 つの D1 で分け合う）。
// 毎時の巡回は始めに offers_daily の直近 30 日を丸ごと読み直していて、これが読み取りの大半だった。
// offers_daily は「その日（日本時間）」の行しか書かない（src/pipeline.ts の INSERT OR REPLACE）ので、前の日より前の行はもう変わらない。
// その行を KV に gzip で 1 日 1 回置き、ほかの回は KV から戻して、D1 からは前の日から後だけを読む。
// KV が読めない・形が違う・古すぎるときは、今までどおり D1 から全部読む（中身は変わらない。読み取りが減るだけ）
import { gunzipSync, gzipSync } from 'node:zlib';
import { jstDay } from '../engine';

export const OD_CACHE_KEY = 'od_cache';
/** KV の値は 25 MiB まで。越えそうなら控えを置かない（今までどおり D1 から読むだけ） */
export const OD_CACHE_MAX = 24 * 1024 * 1024;

type Row = Record<string, unknown>;
interface OdCache { v: 1; until: string; rows: Row[] }

/** until（YYYY-MM-DD）より前の日の行だけを、_rid を外して gzip にする */
export function packOdCache(until: string, rows: Row[]): Uint8Array {
  const keep = rows.filter((r) => String(r.day) < until).map((r) => { const { _rid, ...x } = r; void _rid; return x; });
  return gzipSync(Buffer.from(JSON.stringify({ v: 1, until, rows: keep } satisfies OdCache)));
}

export function unpackOdCache(bytes: Uint8Array): OdCache | null {
  const j = JSON.parse(gunzipSync(bytes).toString('utf8')) as Partial<OdCache>;
  if (j.v !== 1 || typeof j.until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j.until) || !Array.isArray(j.rows)) return null;
  return j as OdCache;
}

/** 控えを置く。失敗しても巡回は続ける（次の回がまた D1 から読む） */
async function tryPut(put: (b: Uint8Array) => Promise<void>, b: Uint8Array): Promise<string> {
  if (b.byteLength > OD_CACHE_MAX) return `控えが大きすぎる（${b.byteLength} バイト）ので置かない`;
  try { await put(b); return ''; } catch (err) { return `控えを置けなかった（${String(err).slice(0, 80)}）`; }
}

export interface OdLoad { rows: Row[]; fromCache: number; fromD1: number; wrote: boolean; note: string }

/**
 * offers_daily の day >= start の行を返す。
 * read(where)：D1 から where に合う行を読む。getCache・putCache：KV の読み書き（putCache が無ければ KV に書かない：dry や確かめる用のモード）
 */
export async function loadOffers(o: {
  now: number;
  start: string;
  read: (where: string) => Promise<Row[]>;
  getCache: () => Promise<Uint8Array | null>;
  putCache?: (bytes: Uint8Array) => Promise<void>;
}): Promise<OdLoad> {
  // 日本時間の前の日。この日より前の行は書き換わらない（日付をまたいで走っている回が、前の日の行を書き終えるまでの余裕も見て 1 日あける）
  const until = jstDay(o.now - 86400);
  let cache: OdCache | null = null;
  let note = '';
  try {
    const b = await o.getCache();
    cache = b ? unpackOdCache(b) : null;
    if (!b) note = 'KV に控えが無い';
    else if (!cache) note = 'KV の控えの形が違う';
  } catch (err) {
    note = `KV の控えが読めない（${String(err).slice(0, 80)}）`;
  }
  // 使える控え：start より後まであり、今の until を越えていない（越えていたら時計がずれている）
  if (cache && cache.until > o.start && cache.until <= until) {
    const old = cache.rows.filter((r) => String(r.day) >= o.start && String(r.day) < cache!.until);
    const fresh = await o.read(`day >= '${cache.until}'`);
    const rows = [...old, ...fresh];
    let wrote = false;
    let n2 = '';
    if (cache.until < until && o.putCache) {
      n2 = await tryPut(o.putCache, packOdCache(until, rows));
      wrote = !n2;
    }
    return { rows, fromCache: old.length, fromD1: fresh.length, wrote, note: `KV の控え（${cache.until} より前）を使った${n2 ? `。${n2}` : ''}` };
  }
  if (cache) note = `KV の控え（${cache.until} より前）が使えない`;
  const rows = await o.read(`day >= '${o.start}'`);
  let wrote = false;
  if (o.putCache) {
    const n2 = await tryPut(o.putCache, packOdCache(until, rows));
    wrote = !n2;
    if (n2) note = note ? `${note}。${n2}` : n2;
  }
  return { rows, fromCache: 0, fromD1: rows.length, wrote, note };
}

/** D1 の読み取り（行）の日ごとの数（UTC の日。D1 の無料枠は UTC の 0 時に戻る）。crawl_state の 1 行に置く */
export const READS_KEY = 'd1_reads';
export interface ReadsState { day: string; n: number; last: number }

/** 本番に置いた値から、今日（UTC）の数と、前の回の読み取り（次の回の見込みに使う）を読む。別の日の値なら今日は 0 */
export function readsOf(raw: unknown, today: string): ReadsState {
  try {
    const v = typeof raw === 'string' ? (JSON.parse(raw) as Partial<ReadsState>) : null;
    const last = Number(v?.last ?? 0) || 0;
    return { day: today, n: v && v.day === today ? Number(v.n) || 0 : 0, last };
  } catch {
    return { day: today, n: 0, last: 0 };
  }
}

/** この回を始めてよいか。cap が 0 以下なら止めない。前の回と同じだけ読むとして、上限を越えるなら止める */
export function readsAllow(s: ReadsState, cap: number): boolean {
  if (!(cap > 0)) return true;
  return s.n + s.last < cap;
}
