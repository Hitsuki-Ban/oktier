import { describe, expect, it } from 'vitest';
import { loadOffers, packOdCache, readsAllow, readsOf, unpackOdCache } from '../src/node/readCache';

const day = (d: string, id = 1) => ({ product_id: id, day: d, seller: 'a', price: 100 });
// 2026-12-17 12:00 JST
const now = Math.floor(Date.parse('2026-12-17T03:00:00Z') / 1000);
const start = '2026-11-17';
const db = [day('2026-11-10'), day('2026-12-01'), day('2026-12-14'), day('2026-12-15'), day('2026-12-16'), day('2026-12-17')];
const reader = () => {
  const calls: string[] = [];
  const read = async (where: string) => {
    calls.push(where);
    const from = /day >= '([\d-]+)'/.exec(where)![1];
    return db.filter((r) => r.day >= from).map((r, i) => ({ _rid: i + 1, ...r }));
  };
  return { calls, read };
};

describe('offers_daily の控え', () => {
  it('控えが無ければ D1 から全部読み、前の日より前を控える', async () => {
    const { calls, read } = reader();
    let put: Uint8Array | null = null;
    const r = await loadOffers({ now, start, read, getCache: async () => null, putCache: async (b) => { put = b; } });
    expect(calls).toEqual([`day >= '${start}'`]);
    expect(r.rows.map((x) => x.day)).toEqual(['2026-12-01', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']);
    const c = unpackOdCache(put!)!;
    expect(c.until).toBe('2026-12-16');
    expect(c.rows.map((x) => x.day)).toEqual(['2026-12-01', '2026-12-14', '2026-12-15']);
    expect(c.rows[0]).not.toHaveProperty('_rid');
  });

  it('同じ日の控えがあれば、D1 からは前の日から後だけ読み、書き直さない', async () => {
    const { calls, read } = reader();
    const cache = packOdCache('2026-12-16', db);
    let wrote = false;
    const r = await loadOffers({ now, start, read, getCache: async () => cache, putCache: async () => { wrote = true; } });
    expect(calls).toEqual([`day >= '2026-12-16'`]);
    expect(wrote).toBe(false);
    // 中身は全部読んだときと同じ（start より前の行は控えにあっても入れない）
    expect(r.rows.map((x) => x.day).sort()).toEqual(['2026-12-01', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']);
    expect(r.fromCache).toBe(3);
  });

  it('前の日の控えなら、そこから後を読んで控えを進める', async () => {
    const { calls, read } = reader();
    let put: Uint8Array | null = null;
    const r = await loadOffers({ now, start, read, getCache: async () => packOdCache('2026-12-15', db), putCache: async (b) => { put = b; } });
    expect(calls).toEqual([`day >= '2026-12-15'`]);
    expect(r.rows.map((x) => x.day).sort()).toEqual(['2026-12-01', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']);
    expect(unpackOdCache(put!)!.until).toBe('2026-12-16');
  });

  it('控えが壊れている・未来の日付なら、今までどおり全部読む。putCache が無ければ書かない', async () => {
    for (const bad of [new Uint8Array([1, 2, 3]), packOdCache('2026-12-20', db)]) {
      const { calls, read } = reader();
      const r = await loadOffers({ now, start, read, getCache: async () => bad });
      expect(calls).toEqual([`day >= '${start}'`]);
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
