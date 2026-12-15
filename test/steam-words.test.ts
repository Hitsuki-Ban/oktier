import { describe, expect, it } from 'vitest';
import { checkWord, dueWords, trimWord, inputOfW, parseReviews, refreshWords, reviewTextUrl, shownGames, WV, type Word } from '../src/domains/steam/words';
import { dayOf } from '../src/domains/steam/details';

const tiers = (rows: [string, number, string][]) => JSON.stringify({ items: rows.map(([t, id, n]) => ({ t, c: { key: `steam:${id}`, n } })) });
const rv = (text: string, up = true, min = 600) => ({ review: text, voted_up: up, author: { playtime_at_review: min } });
const LONG = 'みんなで指示を出し合いながら厨房を回すのが本当に楽しい。慣れるまでは大混乱だけど、それも含めて笑える。';

describe('カードの一言（レビューのまとめ）', () => {
  it('レビューの URL：日本語・期間で絞らない・12 件', () => {
    const u = new URL(reviewTextUrl(448510, 'japanese'));
    const j = JSON.parse(u.searchParams.get('input_json')!);
    expect(j).toMatchObject({ appid: 448510, num_per_page: 12, day_range: 0, languages: ['japanese'] });
  });
  it('レビューを読む：短い物を除き、BB コードと URL を外し、遊んだ時間を時間に', () => {
    const r = parseReviews({ response: { reviews: [rv('神'), rv(`[b]${LONG}[/b] https://example.com/x`, false, 125)] } });
    expect(r).toHaveLength(1);
    expect(r[0]).toEqual({ text: LONG, up: false, hours: 2 });
  });
  it('AI に渡す材料：名前・説明・レビュー（向きと時間）', () => {
    const s = inputOfW([{ id: 1, name: 'Overcooked', desc: '料理ゲーム', reviews: [{ text: LONG, up: true, hours: 10 }] }]);
    expect(s).toContain('# id 1：Overcooked');
    expect(s).toContain('ストアの説明：料理ゲーム');
    expect(s).toContain('👍 10時間：');
  });
  it('検査：長さ・値段や評価の言葉・括弧・ゲーム名', () => {
    const ok = { ja: '友だちと叫び合って回す大混乱の厨房', no: 'ソロだと忙しい', en: 'Shouting orders in a chaotic co-op kitchen', zh: '和朋友喊着经营混乱厨房' };
    expect(checkWord(ok, 'Overcooked')).toEqual([]);
    expect(checkWord({ ...ok, ja: '短い' }, '')).toContain('ja の長さ（2）');
    expect(checkWord({ ...ok, ja: 'セールなら買い、友だちと遊ぶ料理' }, '')).toContain('値段・評価の言葉');
    expect(checkWord({ ...ok, ja: '友だちと料理するのが楽しい' }, '')).toContain('決まり文句');
    expect(checkWord({ ...ok, ja: '長'.repeat(31) }, '')).toContain('ja の長さ（31）');
    expect(checkWord({ ...ok, ja: '「最高」と叫ぶ友だちと料理' }, '')).toContain('括弧');
    expect(checkWord({ ...ok, ja: 'Overcooked で叫ぶ協力料理' }, 'Overcooked')).toContain('ゲーム名');
  });
  it('英語・中国語・向き不向きは長すぎれば捨て、日本語は残す（句点は外す）', () => {
    expect(trimWord({ ja: 'あ。', no: 'の'.repeat(27), en: 'x'.repeat(81), zh: '中'.repeat(31) })).toEqual({ ja: 'あ', no: '', en: '', zh: '' });
    expect(trimWord({ ja: 'あ', no: '短い。', en: 'ok', zh: '好' })).toEqual({ ja: 'あ', no: '短い', en: 'ok', zh: '好' });
  });
  it('作る順：無い物・版が古い物を Tier の上から、次に古い物', () => {
    const day = 100;
    const w: Record<string, Word> = {
      2: { ja: 'x', at: day - 31, n: 5, v: WV },
      3: { ja: 'x', at: day - 1, n: 5, v: WV },
      4: { ja: 'x', at: day - 1, n: 5, v: WV - 1 },
      5: { at: day - 2, n: 0, v: WV, x: 1 }
    };
    expect(dueWords([1, 2, 3, 4, 5], w, day)).toEqual([1, 4, 2, 5]);
  });
  it('画面に出ている品：Tier の上から、名前つき', () => {
    expect(shownGames(tiers([['B', 3, 'C'], ['S', 1, 'A'], ['A', 2, 'B']]))).toEqual([{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }]);
  });

  const run = async (o: { answer: (ids: number[]) => object; reserve?: boolean; reviews?: (url: string) => unknown; current?: string }) => {
    const puts: string[] = [];
    const settled: number[][] = [];
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const ids = [...String(body.messages[1].content).matchAll(/# id (\d+)/g)].map((m) => Number(m[1]));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o.answer(ids)) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      const r = await refreshWords({
        tiersJson: tiers([['S', 1, 'Alpha'], ['A', 2, 'Beta'], ['B', 3, 'Gamma']]),
        current: o.current ?? JSON.stringify({ v: 1, items: { 1: { d: '説明', at: 1 } } }),
        fetchJson: async (url) => { calls.push(url); return o.reviews ? o.reviews(url) : { response: { reviews: [rv(LONG), rv(LONG), rv(LONG), rv(LONG)] } }; },
        put: async (v) => { puts.push(v); },
        apiKey: 'k',
        route: { model: 'gpt-5.6-luna', effort: 'low' },
        budget: { reserve: async (model, est) => (o.reserve === false ? null : { day: 'd', pool: 'bulk', est, model }), settle: async (_t, i, out) => { settled.push([i, out]); } },
        perRun: 10, gapMs: 0, deadline: Date.now() + 600_000, nowSec: 1_766_000_000, sleep: async () => {}
      });
      return { r, puts, settled, calls };
    } finally { globalThis.fetch = realFetch; }
  };

  it('作って置く：通った一言だけ、検査に通らない物は x、説明は残す', async () => {
    const { r, puts, settled } = await run({ answer: (ids) => ({ items: ids.map((id) => ({ id, ja: id === 2 ? 'セールで買い' : '友だちと叫び合って回す大混乱の厨房', no: 'ソロだと忙しい', en: 'Fun co-op chaos.', zh: '和朋友一起很有趣' })) }) });
    expect(r).toMatchObject({ shown: 3, made: 2, bad: 1, calls: 1, have: 2 });
    expect(settled).toEqual([[100, 20]]);
    const st = JSON.parse(puts[0]);
    expect(st.items[1].d).toBe('説明');
    expect(st.w[1]).toMatchObject({ ja: '友だちと叫び合って回す大混乱の厨房', no: 'ソロだと忙しい', en: 'Fun co-op chaos.', v: WV, n: 4, at: dayOf(1_766_000_000) });
    expect(st.w[2]).toMatchObject({ x: 1 });
  });
  it('日本語のレビューが少なければ英語も読む。2 件未満なら AI を呼ばずに x', async () => {
    const { r, calls, settled } = await run({
      reviews: (url) => (url.includes('english') ? { response: { reviews: [] } } : { response: { reviews: url.includes('%22appid%22%3A1%2C') ? [rv(LONG)] : [rv(LONG), rv(LONG)] } }),
      answer: (ids) => ({ items: ids.map((id) => ({ id, ja: '友だちと叫び合って回す大混乱の厨房', no: '', en: '', zh: '' })) })
    });
    expect(calls.filter((u) => u.includes('english'))).toHaveLength(3);
    expect(r).toMatchObject({ empty: 1, made: 2 });
    expect(settled).toHaveLength(1);
  });
  it('今日の枠が無ければ呼ばずに止める', async () => {
    const { r, puts } = await run({ reserve: false, answer: () => ({ items: [] }) });
    expect(r.stop).toBe('今日の枠');
    expect(r.calls).toBe(0);
    expect(puts).toHaveLength(0);
  });
});
