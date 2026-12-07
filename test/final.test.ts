import { describe, expect, it } from 'vitest';
import { FINAL_KEY, keepFinal } from '../src/pipeline';
import type { Env } from '../src/env';

const kvOf = (init: Record<string, string>) => {
  const m = new Map(Object.entries(init));
  return { m, KV: { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } } };
};
const AT = 1796655540;

describe('keepFinal（セール終了時点の順位）', () => {
  it('FINAL_AT の前・未設定なら何もしない', async () => {
    const { m, KV } = kvOf({ tiers: `{"updatedAt":${AT - 600},"items":[]}` });
    expect(await keepFinal({ KV, FINAL_AT: String(AT) } as unknown as Env, AT - 1)).toBe('off');
    expect(await keepFinal({ KV } as unknown as Env, AT + 1)).toBe('off');
    expect(m.has(FINAL_KEY)).toBe(false);
  });
  it('過ぎて初めての組み立てで、その前の一覧を final 付きで写す', async () => {
    const { m, KV } = kvOf({ tiers: `{"updatedAt":${AT - 600},"items":[{"t":"S"}]}` });
    expect(await keepFinal({ KV, FINAL_AT: String(AT) } as unknown as Env, AT + 60)).toBe('kept');
    const f = JSON.parse(m.get(FINAL_KEY)!);
    expect(f.final).toBe(AT);
    expect(f.updatedAt).toBe(AT - 600);
    expect(f.items).toEqual([{ t: 'S' }]);
  });
  it('すでにあれば上書きしない・終了後の一覧は写さない', async () => {
    const a = kvOf({ tiers: `{"updatedAt":${AT - 600}}`, [FINAL_KEY]: '{"final":1}' });
    expect(await keepFinal({ KV: a.KV, FINAL_AT: String(AT) } as unknown as Env, AT + 60)).toBe('exists');
    expect(a.m.get(FINAL_KEY)).toBe('{"final":1}');
    const b = kvOf({ tiers: `{"updatedAt":${AT + 10}}` });
    expect(await keepFinal({ KV: b.KV, FINAL_AT: String(AT) } as unknown as Env, AT + 60)).toBe('none');
    expect(b.m.has(FINAL_KEY)).toBe(false);
  });
});
