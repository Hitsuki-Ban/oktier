import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadOffers, packOdCache, readsAllow, readsOf, unpackOdCache } from '../src/node/readCache';

const day = (d: string, id = 1, price = 100) => ({ product_id: id, day: d, seller: 'a', price });
// 2026-12-17 12:00 JST
const now = Math.floor(Date.parse('2026-12-17T03:00:00Z') / 1000);
const start = '2026-11-17';
// 本番と同じく、日の順に rowid が振られている（行はその日に初めて入る）
const base = [day('2026-11-10'), day('2026-12-01'), day('2026-12-14'), day('2026-12-15'), day('2026-12-16'), day('2026-12-17')];
const reader = (rows = base) => {
  const db = rows.map((r, i) => ({ _rid: i + 1, ...r }));
  const calls: string[] = [];
  const read = async (where: string, from = 0) => {
    calls.push(`${where} from ${from}`);
    const m = /day >= '([\d-]+)'/.exec(where);
    return db.filter((r) => r._rid > from && (!m || r.day >= m[1]));
  };
  return { calls, read, db };
};
const days = (rows: Record<string, unknown>[]) => rows.map((x) => x.day).sort();
const all = ['2026-12-01', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'];

describe('offers_daily の控え', () => {
  it('控えが無ければ D1 から全部読み、前の日より前を、その rowid の最大と一緒に控える', async () => {
    const { calls, read } = reader();
    let put: Uint8Array | null = null;
    const r = await loadOffers({ now, start, read, getCache: async () => null, putCache: async (b) => { put = b; } });
    expect(calls).toEqual([`day >= '${start}' from 0`]);
    expect(days(r.rows)).toEqual(all);
    const c = unpackOdCache(put!)!;
    expect(c.until).toBe('2026-12-16');
    expect(c.rid).toBe(4);
    expect(c.rows.map((x) => x.day)).toEqual(['2026-12-01', '2026-12-14', '2026-12-15']);
    expect(c.rows[0]).not.toHaveProperty('_rid');
  });

  it('同じ日の控えがあれば、D1 からは控えより後の rowid だけ読み（where で絞らない）、書き直さない', async () => {
    const { calls, read, db } = reader();
    const cache = packOdCache('2026-12-16', db);
    let wrote = false;
    const r = await loadOffers({ now, start, read, getCache: async () => cache, putCache: async () => { wrote = true; } });
    expect(calls).toEqual(['1 from 4']);
    expect(wrote).toBe(false);
    // 中身は全部読んだときと同じ（start より前の行は控えにあっても入れない）
    expect(days(r.rows)).toEqual(all);
    expect(r.fromCache).toBe(3);
    expect(r.fromD1).toBe(2);
  });

  it('前の日の控えなら、そこから後を読んで控えを進める（rid も進む）', async () => {
    const { calls, read, db } = reader();
    let put: Uint8Array | null = null;
    const r = await loadOffers({ now, start, read, getCache: async () => packOdCache('2026-12-15', db), putCache: async (b) => { put = b; } });
    expect(calls).toEqual(['1 from 3']);
    expect(days(r.rows)).toEqual(all);
    const c = unpackOdCache(put!)!;
    expect(c.until).toBe('2026-12-16');
    expect(c.rid).toBe(4);
    expect(c.rows.map((x) => x.day)).toEqual(['2026-12-01', '2026-12-14', '2026-12-15']);
  });

  it('控えの後に同じ主キーの行が D1 にあれば、D1 の行が後に並ぶ。控えを作り直すときは重ねない', async () => {
    const rows = [...base, day('2026-12-15', 1, 90)];
    const { read, db } = reader(rows);
    let put: Uint8Array | null = null;
    const r = await loadOffers({ now, start, read, getCache: async () => packOdCache('2026-12-15', db.slice(0, 3)), putCache: async (b) => { put = b; } });
    const last15 = r.rows.filter((x) => x.day === '2026-12-15').at(-1)!;
    expect(last15.price).toBe(90);
    const c = unpackOdCache(put!)!;
    expect(c.rows.filter((x) => x.day === '2026-12-15')).toEqual([day('2026-12-15', 1, 90)]);
    expect(c.rid).toBe(7);
  });

  it('控えが壊れている・前の形（v1）・未来の日付なら、今までどおり全部読む。putCache が無ければ書かない', async () => {
    const v1 = gzipSync(Buffer.from(JSON.stringify({ v: 1, until: '2026-12-16', rows: [] })));
    for (const bad of [new Uint8Array([1, 2, 3]), v1, packOdCache('2026-12-20', base)]) {
      const { calls, read } = reader();
      const r = await loadOffers({ now, start, read, getCache: async () => bad });
      expect(calls).toEqual([`day >= '${start}' from 0`]);
      expect(r.wrote).toBe(false);
      expect(r.rows).toHaveLength(5);
    }
  });
});

describe('読み取りの歯止め', () => {
  it('別の日の値は 0 から。前の回の分を見込んで上限を越えるなら止める', () => {
    expect(readsOf(JSON.stringify({ day: '2026-12-16', n: 999, last: 50 }), '2026-12-17')).toEqual({ day: '2026-12-17', n: 0, last: 50 });
    const s = readsOf(JSON.stringify({ day: '2026-12-17', n: 900, last: 50 }), '2026-12-17');
    expect(readsAllow(s, 1000)).toBe(true);
    expect(readsAllow({ ...s, n: 960 }, 1000)).toBe(false);
    expect(readsAllow({ ...s, n: 10 ** 9 }, 0)).toBe(true);
    expect(readsOf('壊れた値', '2026-12-17')).toEqual({ day: '2026-12-17', n: 0, last: 0 });
    expect(readsOf(undefined, '2026-12-17').n).toBe(0);
  });
});

describe('控えが置けないとき', () => {
  it('KV への書き込みが失敗しても、読んだ行は返す', async () => {
    const { read } = reader();
    const r = await loadOffers({ now, start, read, getCache: async () => null, putCache: async () => { throw new Error('KV 503'); } });
    expect(r.rows).toHaveLength(5);
    expect(r.wrote).toBe(false);
    expect(r.note).toContain('置けなかった');
  });
});
