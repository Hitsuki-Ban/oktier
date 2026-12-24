import { describe, expect, it } from 'vitest';
import { fixFinalKinds, fixKindsIn, keepPast, pastOf, PAST_KEY } from '../src/pipeline';
import type { Env } from '../src/env';
import type { SiteState } from '../src/engine';

// KV と、sale_events を読むだけの D1 の代わり
function envOf(kv: Record<string, string>, sales: { id: number; name: string; start: number; end: number | null }[]) {
  const m = new Map(Object.entries(kv));
  let puts = 0;
  const env = {
    KV: { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { puts++; m.set(k, v); } },
    DB: {
      prepare: () => ({
        bind: (now: number) => ({
          all: async () => ({ results: sales.filter((s) => s.end != null && s.end <= now).sort((a, b) => b.end! - a.end!) })
        })
      })
    }
  } as unknown as Env;
  return { env, m, puts: () => puts };
}
const BF = { id: 1, name: 'Amazonブラックフライデー', start: 1000, end: 2000 };
const XM = { id: 4, name: 'Amazonクリスマスセール', start: 5000, end: 6000 };
const waiting = { mode: 'waiting', sale: null, finalKey: null, until: null } as unknown as SiteState;
const archiveXm = { mode: 'archive', sale: { ...XM, source: 'manual', confidence: 1, status: 'ended' }, finalKey: 'final:4', until: 9000 } as unknown as SiteState;

describe('過去のセールの一覧（sales_past）', () => {
  it('まだ無ければ、終わったセールのうち終了時点の順位が残っている物で作る', async () => {
    const { env, m } = envOf({ 'final:1': '{"final":2000}' }, [BF, { id: 2, name: '消えたセール', start: 3000, end: 3500 }, { id: 3, name: '開催中', start: 6500, end: null }]);
    expect(await keepPast(env, waiting, 7000)).toBe('seeded');
    expect(pastOf(m.get(PAST_KEY)!)).toEqual([BF]);
  });
  it('アーカイブ中のセールは、終了時点の順位を写したら足す（新しい順）', async () => {
    const { env, m } = envOf({ 'final:1': '{}', 'final:4': '{}', [PAST_KEY]: JSON.stringify({ v: 1, items: [BF] }) }, []);
    expect(await keepPast(env, archiveXm, 6100)).toBe('added');
    expect(pastOf(m.get(PAST_KEY)!).map((x) => x.id)).toEqual([4, 1]);
  });
  it('写す前・すでにある・変わらないときは書かない', async () => {
    const a = envOf({ [PAST_KEY]: JSON.stringify({ v: 1, items: [BF] }) }, []);
    expect(await keepPast(a.env, archiveXm, 6100)).toBe('same');
    const b = envOf({ 'final:4': '{}', [PAST_KEY]: JSON.stringify({ v: 1, items: [XM, BF] }) }, []);
    expect(await keepPast(b.env, archiveXm, 6100)).toBe('same');
    expect(await keepPast(b.env, waiting, 9100)).toBe('same');
    expect(a.puts() + b.puts()).toBe(0);
  });
  it('壊れた中身は空として読む', () => {
    expect(pastOf(null)).toEqual([]);
    expect(pastOf('xx')).toEqual([]);
    expect(pastOf('{"items":[{"id":"1","name":"x","end":1}]}')).toEqual([]);
  });
});

describe('種類の手直し（KIND_FIX）', () => {
  it('表の品だけ ai.kind と kc を直し、順位・値段・先頭の final は変えない', () => {
    const body = JSON.stringify({ final: 2000, items: [
      { t: 'S', c: { id: 4600, kc: 'service', usual: 5500 }, ai: { kind: 'サービス', name: 'Crocs' } },
      { t: 'A', c: { id: 1, kc: 'tv' }, ai: { kind: 'テレビ' } }
    ] });
    const out = JSON.parse(fixKindsIn(body)!);
    expect(out.items[0]).toEqual({ t: 'S', c: { id: 4600, kc: 'shoes', usual: 5500 }, ai: { kind: '靴', name: 'Crocs' } });
    expect(out.items[1]).toEqual({ t: 'A', c: { id: 1, kc: 'tv' }, ai: { kind: 'テレビ' } });
    expect(fixKindsIn(body)!.startsWith('{"final":2000,')).toBe(true);
    expect(fixKindsIn(JSON.stringify(out))).toBeNull();
  });
  it('保存した終了時点の順位には、表が変わったときだけ当てる', async () => {
    const f = JSON.stringify({ final: 2000, items: [{ t: 'S', c: { id: 3208 }, ai: { kind: 'スピーカー' } }] });
    const { env, m, puts } = envOf({ 'final:1': f }, []);
    expect(await fixFinalKinds(env, [BF], waiting)).toBe(1);
    expect(JSON.parse(m.get('final:1')!).items[0].ai.kind).toBe('靴');
    const before = puts();
    expect(await fixFinalKinds(env, [BF], waiting)).toBe(0);
    expect(puts()).toBe(before);
  });
});
