import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { LocalD1 } from '../src/node/localD1';
import { schema } from '../src/node/crawl';
import { enrichNeed, reenrichIds } from '../src/pipeline';
import { PROMPT_VERSION } from '../src/ai';

describe('AI 補足を作り直す品（v2.5）', () => {
  const now = 2_000_000_000;
  const ai = (o: object) => JSON.stringify({ name: 'x', kind: '靴', model: 'm', pv: 'v2.4', ...o });
  const rows: [number, string, number][] = [
    [1, ai({}), 0],                      // v2.4 で種類も一覧の語：作り直さない
    [2, ai({ kind: 'サンダル' }), 0],     // 種類が一覧に無い：作り直す
    [3, ai({ pv: 'v2.3' }), 0],           // 前の版（PV_KEEP 以外）：作り直す
    [4, ai({ pv: PROMPT_VERSION }), 0],   // 今の版：作り直さない
    [5, ai({}), 9]                        // REENRICH_IDS：先頭で作り直す
  ];
  const db = () => {
    const d = new LocalD1(schema());
    for (const [id, a, d9] of rows) {
      d.db.prepare(`INSERT INTO products (id, item_key, title, first_seen, last_refresh, hist, metrics, card, ai, ai_at, detail)
        VALUES (?, ?, 't', 1, ?, '[]', ?, '{}', ?, ?, '{}')`).run(id, `k${id}`, now - 60, JSON.stringify({ D: id + d9 }), a, now - 3600);
    }
    return d;
  };
  const env = (x: Partial<Env> = {}) => ({ DB: db(), OPENAI_MODEL: 'm', ENRICH_PER_RUN: '20', ...x }) as unknown as Env;

  it('v2.4 は作り直さず、種類が一覧に無い物・前の版だけ', async () => {
    expect((await enrichNeed(env(), now)).map((r) => r.id).sort()).toEqual([2, 3]);
  });
  it('REENRICH_IDS の品を先頭に、件数の上限を超えても全部', async () => {
    const ids = (await enrichNeed(env({ REENRICH_IDS: '5, 1, x', ENRICH_PER_RUN: '1' }), now)).map((r) => r.id);
    expect(ids.slice(0, 2).sort()).toEqual([1, 5]);
    expect(ids).toHaveLength(2);
  });
  it('id の読み取り', () => {
    expect(reenrichIds(' 3,3, 7 ,-1,a,')).toEqual([3, 7]);
    expect(reenrichIds(undefined)).toEqual([]);
  });
});
