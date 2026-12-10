// フェーズ 2：英語・中国語のカタログと、商品の訳の段
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JA } from '../src/i18n/ja';
import { EN, ZH } from '../src/i18n/words';
import { UI_JA } from '../src/i18n/ui';
import { UI_EN, UI_ZH } from '../src/i18n/ui-langs';
import { frontCatalog } from '../scripts/build-i18n';
import { keysIn } from './i18n-ui.test';
import { checkTr, i18nMap, parseTr, srcHash, srcOf, translateStage, TV, type Src } from '../src/i18n/translate';
import { LocalD1 } from '../src/node/localD1';
import { schema } from '../src/node/crawl';

const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const app = readFileSync('public/app.js', 'utf8');

describe('英語・中国語のカタログ', () => {
  for (const [name, words, ui] of [['en', EN, UI_EN], ['zh-Hans', ZH, UI_ZH]] as const) {
    it(`${name}：データの言葉は日本語と同じキー・同じパラメータ`, () => {
      expect(Object.keys(words).sort()).toEqual(Object.keys(JA).sort());
      expect(Object.keys(JA).filter((k) => params(words[k]) !== params(JA[k]))).toEqual([]);
      expect(Object.entries(words).filter(([, v]) => !v)).toEqual([]);
    });
    it(`${name}：画面の言葉は日本語と同じキー・同じパラメータ`, () => {
      const ja = UI_JA as Record<string, string>;
      expect(Object.keys(ui).sort()).toEqual(Object.keys(ja).sort());
      expect(Object.keys(ja).filter((k) => params((ui as Record<string, string>)[k]) !== params(ja[k]))).toEqual([]);
    });
    it(`${name}：画面のカタログに app.js が使うキーが全部あり、HTML の記号が無い`, () => {
      const cat = frontCatalog(name);
      expect(keysIn(app).filter((k) => !(k in cat))).toEqual([]);
      expect(Object.entries(cat).filter(([, v]) => /[<>&"]/.test(v))).toEqual([]);
    });
  }
  it('英語に日本語の文字を残さない（単位・セール名のキーは除く）', () => {
    const jp = /[぀-ヿ㐀-鿿]/;
    expect(Object.entries({ ...UI_EN, ...EN }).filter(([, v]) => jp.test(v))).toEqual([]);
  });
  it('中国語にかなを残さない', () => {
    expect(Object.entries({ ...UI_ZH, ...ZH }).filter(([, v]) => /[぀-ヿ]/.test(v))).toEqual([]);
  });
});

const src = (id: number, name: string, extra: Partial<Src> = {}): Src => ({ id, name, brand: '', kind: '', tags: [], desc: '', specs: [], ...extra });

describe('商品の訳の元と検査', () => {
  it('元は AI 補足の名前。無ければショップの商品名。どちらも無ければ訳さない', () => {
    expect(srcOf({ c: { id: 1, n: '長い商品名' }, ai: { name: 'マスク', tags: ['KN95'] } })?.name).toBe('マスク');
    expect(srcOf({ c: { id: 2, n: '長い商品名' }, ai: null })?.name).toBe('長い商品名');
    expect(srcOf({ c: { id: 3 }, ai: null })).toBeNull();
  });
  it('元が変われば印も変わる', () => {
    const a = src(1, 'マスク');
    expect(srcHash(a)).toBe(srcHash(src(1, 'マスク')));
    expect(srcHash(a)).not.toBe(srcHash(src(1, 'マスク', { desc: '説明' })));
  });
  it('英語に日本語が残る・規格名が抜けると落とす', () => {
    const s = src(1, 'KN95 マスク 50枚');
    expect(checkTr(s, { n: 'KN95 Mask, 50 pcs', t: [], d: '', s: [] }, 'en')).toEqual([]);
    expect(checkTr(s, { n: 'Mask, 50 pcs', t: [], d: '', s: [] }, 'en')).toEqual(['規格名が抜けた（マスク規格）']);
    expect(checkTr(s, { n: 'KN95 マスク', t: [], d: '', s: [] }, 'en')).toEqual(['日本語が残った']);
    expect(checkTr(s, { n: 'KN95 口罩 50片', t: [], d: '', s: [] }, 'zh-Hans')).toEqual([]);
    expect(checkTr(s, { n: 'KN95 口罩 50枚入り', t: [], d: '', s: [] }, 'zh-Hans')).toEqual(['かなが残った']);
  });
  it('応答を読む（仕様は {k, v}、空は捨てる）', () => {
    expect(parseTr({ name: ' Mask ', tags: ['a', ''], desc: 'd', specs: [{ k: 'Qty', v: '50' }, { k: '', v: 'x' }] })).toEqual({ n: 'Mask', t: ['a'], d: 'd', s: [['Qty', '50']] });
    expect(parseTr({ name: '' })).toBeNull();
  });
});

describe('訳の段', () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (items: unknown[]) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  const tr = (n: string) => ({ name: n, tags: [], desc: '', specs: [] });

  it('訳の無い品だけを訳して書き、検査に通らない言語は名前なしで書く。2 回目は呼ばない', async () => {
    const db = new LocalD1(schema());
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push(body);
      const ids = (JSON.parse(body.messages[1].content) as { items: { id: number }[] }).items.map((x) => x.id);
      return reply(ids.map((id) => ({ id, en: tr(id === 2 ? 'マスク' : `Item ${id}`), zh: tr(`商品${id}`) })));
    });
    const settled: number[][] = [];
    const budget = { reserve: async () => ({ id: 1 } as never), settle: async (_t: unknown, i: number, o: number) => { settled.push([i, o]); } };
    const srcs = [src(1, '品1'), src(2, '品2'), src(1, '品1')];
    const r = await translateStage({ db: db as unknown as D1Database, apiKey: 'k', route: { model: 'm', effort: 'low' }, budget, srcs, maxItems: 100, deadline: Date.now() + 600_000, now: 1000 });
    expect(r).toMatchObject({ todo: 2, calls: 1, done: 2, failed: 0, issues: { 日本語が残った: 1 } });
    expect(settled).toEqual([[100, 50]]);
    const rows = db.db.prepare('SELECT product_id, lang, name, tv FROM product_i18n ORDER BY 1, 2').all();
    expect(rows).toEqual([
      { product_id: 1, lang: 'en', name: 'Item 1', tv: TV }, { product_id: 1, lang: 'zh-Hans', name: '商品1', tv: TV },
      { product_id: 2, lang: 'en', name: null, tv: TV }, { product_id: 2, lang: 'zh-Hans', name: '商品2', tv: TV }
    ]);
    expect(JSON.parse(await i18nMap(db as unknown as D1Database, 'en', [1, 2]))).toEqual({ lang: 'en', tv: TV, items: { 1: { n: 'Item 1' } } });
    expect(JSON.parse(await i18nMap(db as unknown as D1Database, 'zh-Hans', [2]))).toEqual({ lang: 'zh-Hans', tv: TV, items: { 2: { n: '商品2' } } });
    const again = await translateStage({ db: db as unknown as D1Database, apiKey: 'k', route: { model: 'm', effort: 'low' }, budget, srcs, maxItems: 100, deadline: Date.now() + 600_000, now: 2000 });
    expect(again).toMatchObject({ todo: 0, calls: 0 });
    // 元が変われば訳し直す
    const changed = await translateStage({ db: db as unknown as D1Database, apiKey: 'k', route: { model: 'm', effort: 'low' }, budget, srcs: [src(1, '品1 改')], maxItems: 100, deadline: Date.now() + 600_000, now: 3000 });
    expect(changed).toMatchObject({ todo: 1, calls: 1 });
    expect(calls).toHaveLength(2);
  });

  it('枠の予約が通らなければ呼ばない。件数の上限と時間切れで止める', async () => {
    const db = new LocalD1(schema());
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);
    const base = { db: db as unknown as D1Database, apiKey: 'k', route: { model: 'm', effort: 'low' as const }, now: 1 };
    const srcs = Array.from({ length: 20 }, (_, i) => src(i + 1, `品${i}`));
    const none = { reserve: async () => null, settle: async () => {} };
    expect(await translateStage({ ...base, budget: none, srcs, maxItems: 100, deadline: Date.now() + 600_000 })).toMatchObject({ todo: 20, calls: 0, skipped: 20, stop: '今日の枠' });
    const ok = { reserve: async () => ({ id: 1 } as never), settle: async () => {} };
    expect(await translateStage({ ...base, budget: ok, srcs, maxItems: 100, deadline: Date.now() + 10_000 })).toMatchObject({ calls: 0, skipped: 20, stop: '時間切れ' });
    expect(fetchFn).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', async () => reply([]));
    expect(await translateStage({ ...base, budget: ok, srcs, maxItems: 10, deadline: Date.now() + 600_000 })).toMatchObject({ todo: 20, calls: 2, failed: 10, skipped: 10 });
  });
});
