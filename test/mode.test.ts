import { describe, expect, it, vi } from 'vitest';
import { siteState, type SaleEvent } from '../src/engine/sale';
import { FINAL_KEY, keepFinal, MODE_KEY, servedFinal, siteInfoOf, withSite } from '../src/pipeline';
import worker from '../src/index';
import type { Env } from '../src/env';

const D = 86400;
const kvOf = (init: Record<string, string>) => {
  const m = new Map(Object.entries(init));
  const KV = {
    get: async (k: string, t?: string) => { const v = m.get(k) ?? null; return v !== null && t === 'json' ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { m.set(k, v); },
    delete: async (k: string) => { m.delete(k); }
  };
  return { m, KV };
};
const BF: SaleEvent = { id: 1, name: 'Amazonブラックフライデー', origin: null, start: 1795964400, end: 1796655540, source: 'manual', confidence: 1 };
const END = BF.end!;

describe('siteState（待機・アクティブ・アーカイブ）', () => {
  it('開催中はアクティブ、終わって 14 日はアーカイブ、その後は待機', () => {
    expect(siteState([BF], END - 60).mode).toBe('active');
    const a = siteState([BF], END + 60);
    expect(a).toMatchObject({ mode: 'archive', finalKey: 'final:1', until: END + 14 * D });
    expect(a.sale?.status).toBe('ended');
    expect(siteState([BF], END + 14 * D - 1).mode).toBe('archive');
    expect(siteState([BF], END + 14 * D)).toMatchObject({ mode: 'waiting', sale: null, finalKey: null });
    expect(siteState([], 0)).toMatchObject({ mode: 'waiting', sale: null });
  });
  it('自動検出のセールではモードを変えない', () => {
    const auto: SaleEvent = { ...BF, id: 2, source: 'period', start: END + 2 * D, end: END + 5 * D };
    expect(siteState([BF, auto], END + 3 * D).mode).toBe('archive');
    expect(siteState([auto], END + 3 * D).mode).toBe('waiting');
  });
  it('待機中は 7 日以内に始まる登録セールを sale に持つ', () => {
    const next: SaleEvent = { ...BF, id: 3, name: '初売り', start: END + 20 * D, end: END + 25 * D };
    expect(siteState([BF, next], END + 15 * D).sale?.name).toBe('初売り');
    expect(siteState([BF, next], END + 10 * D).mode).toBe('archive');
    expect(siteState([BF, next], END + 21 * D).mode).toBe('active');
  });
  it('上書き', () => {
    expect(siteState([BF], END + 60, 14, 'waiting')).toMatchObject({ mode: 'waiting', override: true });
    expect(siteState([BF], END + 30 * D, 14, 'archive')).toMatchObject({ mode: 'archive', finalKey: 'final:1', override: true });
  });
});

describe('keepFinal（セールごとの終了時点の順位）', () => {
  const state = siteState([BF], END + 60);
  it('FINAL_AT で写した tiers_final が同じセールなら final:<id> に写す', async () => {
    const { m, KV } = kvOf({ [FINAL_KEY]: `{"final":${END},"v":1}`, tiers: `{"updatedAt":${END + 30}}` });
    expect(await keepFinal({ KV } as unknown as Env, END + 60, state)).toBe('migrated');
    expect(m.get('final:1')).toBe(`{"final":${END},"v":1}`);
    expect(await keepFinal({ KV } as unknown as Env, END + 120, state)).toBe('exists');
  });
  it('無ければ、終わる前に組み立てた一覧を写す', async () => {
    const { m, KV } = kvOf({ tiers: `{"v":1,"updatedAt":${END - 600}}` });
    expect(await keepFinal({ KV } as unknown as Env, END + 60, state)).toBe('kept');
    expect(JSON.parse(m.get('final:1')!)).toMatchObject({ final: END, updatedAt: END - 600 });
  });
  it('アーカイブでなければ何もしない', async () => {
    const { m, KV } = kvOf({ tiers: `{"updatedAt":${END - 600}}` });
    expect(await keepFinal({ KV } as unknown as Env, END - 60, siteState([BF], END - 60))).toBe('off');
    expect(m.has('final:1')).toBe(false);
  });
});

describe('servedFinal（/api/tiers が返す一覧）', () => {
  const env = (init: Record<string, string>, extra: Record<string, string> = {}) => ({ KV: kvOf(init).KV, ...extra }) as unknown as Env;
  const arch = JSON.stringify(siteState([BF], END + 60));
  it('アーカイブ中は final:<id>、まだ無ければ同じセールの tiers_final', async () => {
    expect(await servedFinal(env({ [MODE_KEY]: arch, 'final:1': '{"final":1}' }), END + 60)).toBe('final:1');
    expect(await servedFinal(env({ [MODE_KEY]: arch, [FINAL_KEY]: `{"final":${END}}` }), END + 60)).toBe(FINAL_KEY);
    expect(await servedFinal(env({ [MODE_KEY]: arch, [FINAL_KEY]: '{"final":123}' }), END + 60)).toBe(null);
  });
  it('待機・アクティブはいまの一覧', async () => {
    expect(await servedFinal(env({ [MODE_KEY]: JSON.stringify(siteState([BF], END + 20 * D)), 'final:1': '{}' }), END + 20 * D)).toBe(null);
  });
  it('モードがまだ無いうちは、終わって 14 日以内の tiers_final', async () => {
    expect(await servedFinal(env({ [FINAL_KEY]: `{"final":${END}}` }), END + 60)).toBe(FINAL_KEY);
    expect(await servedFinal(env({ [FINAL_KEY]: `{"final":${END}}` }), END + 15 * D)).toBe(null);
  });
  it('FINAL_AT が入っていれば前のやり方', async () => {
    expect(await servedFinal(env({}, { FINAL_AT: String(END) }), END + 60)).toBe(FINAL_KEY);
    expect(await servedFinal(env({}, { FINAL_AT: String(END) }), END - 60)).toBe(null);
  });
});

describe('/api/tiers の site（画面に渡すモード）', () => {
  const arch = JSON.stringify(siteState([BF], END + 60));
  it('モードと、モードを決めたセールだけを渡す', () => {
    expect(siteInfoOf(arch)).toEqual({ mode: 'archive', sale: { id: 1, name: BF.name, start: BF.start, end: END }, until: END + 14 * D });
    expect(siteInfoOf(JSON.stringify(siteState([BF], END + 20 * D)))).toEqual({ mode: 'waiting', sale: null, until: null });
    expect(siteInfoOf(null)).toBe(null);
    expect(siteInfoOf('not json')).toBe(null);
  });
  it('一覧の先頭に足す（中身はそのまま）', () => {
    const site = siteInfoOf(arch);
    const out = withSite('{"final":1,"items":[]}', site);
    expect(JSON.parse(out)).toEqual({ site, final: 1, items: [] });
    expect(JSON.parse(withSite('{}', site))).toEqual({ site });
    expect(withSite('{"items":[]}', null)).toBe('{"items":[]}');
    expect(withSite('[]', site)).toBe('[]');
  });
  it('アーカイブ中は終了時点の順位に site を付けて返す', async () => {
    vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
    const { KV } = kvOf({ [MODE_KEY]: arch, 'final:1': `{"final":${END},"items":[]}`, tiers: '{"items":[1]}' });
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext;
    const body = await (await worker.fetch(new Request('https://x/api/tiers'), { KV } as unknown as Env, ctx)).json();
    const live = await (await worker.fetch(new Request('https://x/api/tiers?live=1'), { KV } as unknown as Env, ctx)).json();
    await Promise.all(waits);
    vi.unstubAllGlobals();
    expect(body).toMatchObject({ site: { mode: 'archive' }, final: END, items: [] });
    expect(live).toMatchObject({ site: { mode: 'archive' }, items: [1] });
  });
});
