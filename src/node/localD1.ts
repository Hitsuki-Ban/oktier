// Node（GitHub Actions）で、Worker と同じパイプラインを動かすための D1 の代わり。
// 本番 D1 から読み込んだ行を node:sqlite（メモリ上）に置き、変わった行をトリガーで記録して、最後に本番へ書き戻す。
// Worker のバンドルには入らない（src/node/ は scripts/crawl.ts からだけ使う）。
import { DatabaseSync } from 'node:sqlite';
import { Y1_MIN_DAYS } from '../engine/tiers';

type Val = string | number | null;
const norm = (v: unknown): Val => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number' || typeof v === 'string') return v;
  return JSON.stringify(v);
};

class Stmt {
  constructor(private db: DatabaseSync, readonly sql: string, readonly params: Val[] = []) {}
  bind(...args: unknown[]) { return new Stmt(this.db, this.sql, args.map(norm)); }
  private prep() { return this.db.prepare(this.sql); }
  async first<T = Record<string, unknown>>(col?: string): Promise<T | null> {
    const r = this.prep().get(...this.params) as Record<string, unknown> | undefined;
    if (!r) return null;
    return (col ? r[col] : r) as T;
  }
  async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: true; meta: Record<string, unknown> }> {
    return { results: this.prep().all(...this.params) as T[], success: true, meta: {} };
  }
  async run(): Promise<{ success: true; meta: { changes: number; last_row_id: number } }> {
    const r = this.prep().run(...this.params);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async raw<T = unknown[]>(): Promise<T[]> {
    return this.prep().all(...this.params).map((r) => Object.values(r as object)) as T[];
  }
}

/** 書き戻しの対象にするテーブル（Worker だけが書く votes は対象外） */
// OpenAI の使用量は書き戻さない：枠（ai_budget）は呼ぶたびに本番 D1 へ直接予約・確定する（src/aiBudget.ts）
export const SYNC_TABLES = ['products', 'source_codes', 'rank_daily', 'offers_daily', 'sale_signals', 'sale_events', 'market_daily', 'crawl_state', 'keepa_miss', 'size_check', 'product_i18n'] as const;

export class LocalD1 {
  readonly db: DatabaseSync;
  constructor(schemaSql: string[]) {
    this.db = new DatabaseSync(':memory:');
    for (const s of schemaSql) this.db.exec(s);
  }
  prepare(sql: string) { return new Stmt(this.db, sql); }
  async batch(stmts: Stmt[]) {
    const out = [];
    this.db.exec('BEGIN');
    try {
      for (const s of stmts) out.push(await (s.sql.trim().toUpperCase().startsWith('SELECT') ? s.all() : s.run()));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return out;
  }
  async exec(sql: string) { this.db.exec(sql); return { count: 1, duration: 0 }; }

  /** 本番にある（と分かっている）行。主キー → 行の中身。同じ中身の行は書き戻さない */
  private synced = new Map<string, Record<string, unknown>>();
  private keyOf(table: string, r: Record<string, unknown>) { return `${table}|${this.pk(table).map((c) => String(r[c])).join('|')}`; }

  /** 本番から読んだ行を入れる（変更の記録を始める前に呼ぶ） */
  load(table: string, rows: Record<string, unknown>[]) {
    if (!rows.length) return;
    const cols = Object.keys(rows[0]).filter((c) => c !== '_rid');
    const st = this.db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
    this.db.exec('BEGIN');
    for (const r of rows) st.run(...cols.map((c) => norm(r[c])));
    this.db.exec('COMMIT');
    if ((SYNC_TABLES as readonly string[]).includes(table)) {
      for (const r of this.db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]) this.synced.set(this.keyOf(table, r), r);
    }
  }

  /** ここから後の INSERT・UPDATE を記録する */
  track() {
    this.db.exec('CREATE TABLE IF NOT EXISTS _changed (tbl TEXT NOT NULL, rid INTEGER NOT NULL, PRIMARY KEY (tbl, rid))');
    for (const t of SYNC_TABLES) {
      for (const ev of ['INSERT', 'UPDATE']) {
        this.db.exec(`CREATE TRIGGER IF NOT EXISTS _t_${t}_${ev} AFTER ${ev} ON ${t} BEGIN INSERT INTO _changed (tbl, rid) SELECT '${t}', NEW.rowid WHERE NOT EXISTS (SELECT 1 FROM _changed WHERE tbl = '${t}' AND rid = NEW.rowid); END`);
      }
    }
  }

  private pks = new Map<string, string[]>();
  pk(table: string): string[] {
    let k = this.pks.get(table);
    if (!k) {
      const info = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; pk: number }[];
      k = info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
      this.pks.set(table, k);
    }
    return k;
  }

  /**
   * 記録した変更を、本番に流す SQL 文（値は埋め込み済み）にして、記録を空にする。
   * 本番と同じ中身の行は送らない（same）。商品の行で last_refresh だけが変わったもの（値段が変わらなかった取り直し）も、
   * 本番の last_refresh が markMaxAge 秒より新しければ送らず、marks（id → last_refresh）として返す（呼ぶ側がまとめて 1 行に覚える）
   */
  lastTake: { same: number; marks: Map<number, number> } = { same: 0, marks: new Map() };
  /** 本番と違った行の、違った列（JSON の列は違ったキー）の数（書き込みが増えた原因を見る） */
  diffs: Record<string, number> = {};
  takeChanges(opts: { markMaxAge?: number; keepAll?: boolean; soft?: SoftKeys } = {}): Change[] {
    const out: Change[] = [];
    const marks = new Map<number, number>();
    let same = 0;
    const rows = this.db.prepare('SELECT tbl, rid FROM _changed ORDER BY tbl, rid').all() as { tbl: string; rid: number }[];
    this.db.exec('DELETE FROM _changed');
    for (const { tbl, rid } of rows) {
      const r = this.db.prepare(`SELECT * FROM ${tbl} WHERE rowid = ?`).get(rid) as Record<string, unknown> | undefined;
      if (!r) continue; // その後 REPLACE で置き換わった行
      const key = this.keyOf(tbl, r);
      const prev = this.synced.get(key);
      if (!opts.keepAll && prev && sameRow(prev, r)) { same++; continue; }
      if (prev) diffNote(this.diffs, tbl, prev, r);
      // 取り直しの時刻だけ（と、表示に使わない長期の要約の中身だけ）が変わった行は書かず、時刻を印に残す。
      // long の中央値・near・月ごとの最安だけの変化は、値段が変わって行を書くときについでに入る
      // soft（ゲーム版だけが渡す）：JSON の列の中の、小さく揺れるキー（評価・レビュー数など）だけの変化も同じ扱い。次に行を書くとき（1 日 1 回の全書き直し）についでに入る
      if (prev && tbl === 'products' && opts.markMaxAge && sameRow(softOf(prev, opts.soft), softOf(r, opts.soft), ['last_refresh', 'long']) && longShownSame(prev.long, r.long)
          && Number(r.last_refresh) - Number(prev.last_refresh) < opts.markMaxAge) {
        marks.set(Number(r.id), Number(r.last_refresh));
        continue;
      }
      this.synced.set(key, r);
      const sql = upsertSql(tbl, r, this.pk(tbl));
      // 1 文が D1 の上限（100,000 バイト）に近い行は、値を埋め込まずに ? で渡す（ゲーム版の steam_trust が冬セールで 10 万バイトを越えた）
      out.push(Buffer.byteLength(sql) > INLINE_MAX ? { table: tbl, sql, bound: upsertBound(tbl, r, this.pk(tbl)) } : { table: tbl, sql });
    }
    this.lastTake = { same, marks };
    return out;
  }
}

/** JSON の列（列名 → 比べないキー）。例 { card: ['r', 'rc'], metrics: ['Q', 'P'] } */
export type SoftKeys = Record<string, string[]>;
/** 行の JSON の列から soft のキーを外した写し（soft が無ければそのまま） */
export function softOf(r: Record<string, unknown>, soft?: SoftKeys): Record<string, unknown> {
  if (!soft) return r;
  const out = { ...r };
  for (const [col, keys] of Object.entries(soft)) {
    const v = r[col];
    if (typeof v !== 'string' || !v.startsWith('{')) continue;
    try {
      const o = JSON.parse(v) as Record<string, unknown>;
      for (const k of keys) delete o[k];
      out[col] = JSON.stringify(o);
    } catch { /* 読めなければそのまま比べる */ }
  }
  return out;
}

/** 2 つの行の中身が同じか（skip の列は比べない） */
export function sameRow(a: Record<string, unknown>, b: Record<string, unknown>, skip?: string | string[]): boolean {
  const ks = Object.keys(b);
  if (Object.keys(a).length !== ks.length) return false;
  const sk = new Set(typeof skip === 'string' ? [skip] : skip ?? []);
  return ks.every((k) => sk.has(k) || norm(a[k]) === norm(b[k]));
}

/** 長期の要約（products.long）のうち、画面に使う値：1 年の最安・その日、価格のあった日が Y1_MIN_DAYS 日以上か、全期間の最安 */
export function longShown(v: unknown): string {
  if (typeof v !== 'string' || !v) return '';
  try {
    const l = JSON.parse(v) as { y1?: { lo?: number; d?: number; n?: number }; all?: { lo?: number } };
    return JSON.stringify([l.y1?.lo ?? null, l.y1?.d ?? null, (l.y1?.n ?? 0) >= Y1_MIN_DAYS, l.all?.lo ?? null]);
  } catch { return v; }
}
export const longShownSame = (a: unknown, b: unknown) => longShown(a) === longShown(b);

export function lit(v: unknown): string {
  const x = norm(v);
  if (x === null) return 'NULL';
  if (typeof x === 'number') return Number.isFinite(x) ? String(x) : 'NULL';
  return `'${x.replace(/'/g, "''")}'`;
}

/** 書き戻す 1 行。bound があれば、その行は値を ? で渡して 1 文ずつ送る（sql は dry の見積もりと記録用） */
export type Change = { table: string; sql: string; bound?: { sql: string; params: Val[] } };
/** これより長い 1 文は埋め込みで送らない（D1 の 1 文の上限は 100,000 バイト。packSql の 1 回分と同じ 90,000 で切る） */
export const INLINE_MAX = 90_000;

/** upsertSql と同じ文を、値を ? にして返す（値は params） */
export function upsertBound(table: string, r: Record<string, unknown>, pk: string[]): { sql: string; params: Val[] } {
  const cols = Object.keys(r);
  const sql = upsertSql(table, Object.fromEntries(cols.map((c) => [c, null])), pk).replace(/VALUES \([^)]*\)/, `VALUES (${cols.map(() => '?').join(',')})`);
  return { sql, params: cols.map((c) => { const x = norm(r[c]); return typeof x === 'number' && !Number.isFinite(x) ? null : x; }) };
}

export function upsertSql(table: string, r: Record<string, unknown>, pk: string[]): string {
  const cols = Object.keys(r);
  const values = cols.map((c) => lit(r[c])).join(',');
  const rest = cols.filter((c) => !pk.includes(c));
  const head = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${values}) ON CONFLICT(${pk.join(',')})`;
  if (!rest.length) return `${head} DO NOTHING`;
  // 行を消さずに更新する（REPLACE は削除＋挿入になり、索引の書き込みも増える）
  const set = `DO UPDATE SET ${rest.map((c) => `${c} = excluded.${c}`).join(', ')}`;
  // 手動で登録したセールは上書きしない（Worker の管理 API と同時に書いても壊さない）
  return table === 'sale_events' ? `${head} ${set} WHERE sale_events.source != 'manual'` : `${head} ${set}`;
}

/** 文を、1 回の送信が maxBytes 以下になるようにまとめる */
export function packSql(stmts: string[], maxBytes = 90_000): string[] {
  const out: string[] = [];
  let cur = '';
  for (const s of stmts) {
    const add = s + ';\n';
    if (cur && Buffer.byteLength(cur) + Buffer.byteLength(add) > maxBytes) { out.push(cur); cur = ''; }
    cur += add;
  }
  if (cur) out.push(cur);
  return out;
}

/** Queue の代わり：積まれたジョブを配列にためる */
export class LocalQueue<T> {
  readonly items: T[] = [];
  async send(body: T) { this.items.push(body); }
  async sendBatch(msgs: { body: T }[]) { for (const m of msgs) this.items.push(m.body); }
}

/** KV の代わり：読みは本番から、書きはためて最後に本番へ */
export class LocalKV {
  readonly puts = new Map<string, string>();
  private read = new Map<string, string | null>();
  constructor(private remoteGet: (key: string) => Promise<string | null>) {}
  async get(key: string, type?: 'json' | 'text') {
    if (!this.puts.has(key) && !this.read.has(key)) this.read.set(key, await this.remoteGet(key));
    const v = this.puts.has(key) ? this.puts.get(key)! : this.read.get(key)!;
    return v !== null && type === 'json' ? JSON.parse(v) : v;
  }
  async put(key: string, value: string) { this.puts.set(key, value); }
}

/** 違った列を数える。card・metrics などの JSON は 1 段目のキー、card.sh は売り手ごとのキーまで */
function diffNote(acc: Record<string, number>, tbl: string, a: Record<string, unknown>, b: Record<string, unknown>) {
  for (const k of Object.keys(b)) {
    if (norm(a[k]) === norm(b[k])) continue;
    let sub: string[] = [];
    try {
      const x = JSON.parse(String(a[k])), y = JSON.parse(String(b[k]));
      if (x && y && typeof x === 'object' && !Array.isArray(x)) {
        for (const kk of new Set([...Object.keys(x), ...Object.keys(y)])) {
          if (JSON.stringify(x[kk]) === JSON.stringify(y[kk])) continue;
          if (kk === 'sh' && Array.isArray(x.sh) && Array.isArray(y.sh)) {
            for (let i = 0; i < Math.max(x.sh.length, y.sh.length); i++) for (const q of new Set([...Object.keys(x.sh[i] ?? {}), ...Object.keys(y.sh[i] ?? {})])) if (JSON.stringify(x.sh[i]?.[q]) !== JSON.stringify(y.sh[i]?.[q])) sub.push(`sh.${q}`);
          } else if (kk === 'ev' && x.ev && y.ev) {
            for (const q of new Set([...Object.keys(x.ev), ...Object.keys(y.ev)])) if (JSON.stringify(x.ev[q]) !== JSON.stringify(y.ev[q])) sub.push(`ev.${q}`);
          } else sub.push(kk);
        }
      }
    } catch { /* JSON でない列 */ }
    sub = [...new Set(sub)];
    if (!sub.length) acc[`${tbl}.${k}`] = (acc[`${tbl}.${k}`] ?? 0) + 1;
    for (const q of sub) acc[`${tbl}.${k}.${q}`] = (acc[`${tbl}.${k}.${q}`] ?? 0) + 1;
  }
  acc[`${tbl}#rows`] = (acc[`${tbl}#rows`] ?? 0) + 1;
}
