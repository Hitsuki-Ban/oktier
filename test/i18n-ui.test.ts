import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { UI_JA } from '../src/i18n/ui';
import { frontCatalog, i18nJs, manifest } from '../scripts/build-i18n';
import worker from '../src/index';
import type { Env } from '../src/env';
// @ts-expect-error 素の JS（フロント）
import { CATS } from '../public/cats.js';

const app = readFileSync('public/app.js', 'utf8');
const html = readFileSync('public/index.html', 'utf8');
const cat = frontCatalog();

/** app.js が t() に渡すキー（文字列のまま書いた物） */
export function keysIn(src: string): string[] {
  return [...new Set([...src.matchAll(/\bt\('([^']+)'/g)].map((m) => m[1]))];
}

describe('画面の言葉（i18n 1b）', () => {
  it('public/i18n.js と manifest は src/i18n から作った物と同じ（直したら npx tsx scripts/build-i18n.ts）', () => {
    expect(readFileSync('public/i18n.js', 'utf8')).toBe(i18nJs());
    expect(readFileSync('public/manifest.webmanifest', 'utf8')).toBe(manifest());
  });
  it('app.js が使うキーはすべてカタログにある（抜けがあれば落ちる）', () => {
    const keys = keysIn(app);
    expect(keys.length).toBeGreaterThan(100);
    expect(keys.filter((k) => !(k in cat))).toEqual([]);
    // 抜けを見つけられること（キーの読み取りが空振りしていない）
    expect(keysIn("t('no.such.key')").filter((k) => !(k in cat))).toEqual(['no.such.key']);
  });
  it('分類はすべて cat.<code> がある', () => {
    for (const [name, v] of Object.entries(CATS as Record<string, { code: string }>)) expect(cat[`cat.${v.code}`], name).toBe(name);
  });
  it('index.html の言葉はカタログと同じ（キーも全部ある）', () => {
    const text = [...html.matchAll(/<(\w+)[^>]*\sdata-i18n="([^"]+)"[^>]*>([^<]*)</g)];
    expect(text.length).toBe(5);
    for (const [, , k, v] of text) expect(UI_JA[k as keyof typeof UI_JA], k).toBe(v);
    const attrs = [...html.matchAll(/<[^>]*\sdata-i18n-attr="([^"]+)"[^>]*>/g)];
    expect(attrs.length).toBe(10);
    for (const [tag, spec] of attrs) {
      for (const pair of spec.split(';')) {
        const [a, k] = pair.split(':');
        const v = new RegExp(`\\s${a}="([^"]*)"`).exec(tag)?.[1];
        expect(UI_JA[k as keyof typeof UI_JA], `${k}（${a}）`).toBe(v);
      }
    }
    // サイトの名前（title・og・ロゴの alt）にはキーを付けない（ゲーム版は Worker の finish() が差し替える）
    expect(html).not.toMatch(/<title[^>]*data-i18n/);
    expect(html).not.toMatch(/og:(site_name|title|image:alt)"[^>]*data-i18n/);
    expect(html).not.toMatch(/<img[^>]*data-i18n/);
  });
  it('カタログの言葉に HTML の記号を入れない（app.js がそのまま埋めるため）', () => {
    expect(Object.entries(cat).filter(([, v]) => /[<>&"]/.test(v))).toEqual([]);
  });
  it('app.js に、絞り込みの値（URL の ?g=）とデータの言葉以外の日本語の文字列を残さない', () => {
    const code = app.split('\n').map((l) => l.replace(/\/\/.*$/, '').replace(/\/\*\*.*\*\//, '').replace(/\/\[[^\]]*\]\//g, '/[]/')).join('\n');
    const lits = [...code.matchAll(/'([^'\n]*[぀-ヿ一-鿿＀-￯][^'\n]*)'/g)].map((m) => m[1]);
    expect([...new Set(lits)].sort()).toEqual(['その他', 'すべて', '巣', '最安記録', '急落'].sort());
  });
});

describe('/api/tiers と /api/i18n', () => {
  const run = async (url: string, kv: Record<string, string> = {}) => {
    const keys: string[] = [];
    vi.stubGlobal('caches', { default: { match: async () => undefined, put: async (k: Request) => { keys.push(new URL(k.url).pathname + new URL(k.url).search); } } });
    const env = { KV: { get: async (k: string) => (k === 'tiers' ? '{"items":[]}' : kv[k] ?? null) } } as unknown as Env;
    const waits: Promise<unknown>[] = [];
    const res = await worker.fetch(new Request(url), env, { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext);
    await Promise.all(waits);
    vi.unstubAllGlobals();
    return { body: await res.text(), key: keys[0] };
  };
  it('一覧は言語に依らない（?lang= はキャッシュのキーに入れない）', async () => {
    expect(await run('https://x/api/tiers')).toEqual({ body: '{"items":[]}', key: '/api/tiers' });
    expect((await run('https://x/api/tiers?lang=en')).key).toBe('/api/tiers');
    expect((await run('https://x/api/tiers?live=1&lang=ja')).key).toBe('/api/tiers?live=1');
  });
  it('商品の訳は KV の i18n:<言語>。日本語・対応していない言語・まだ無いときは空', async () => {
    const kv = { 'i18n:en': '{"lang":"en","tv":1,"items":{"5":{"n":"Mask"}}}' };
    expect(await run('https://x/api/i18n?lang=en', kv)).toEqual({ body: kv['i18n:en'], key: '/api/i18n?lang=en' });
    expect(JSON.parse((await run('https://x/api/i18n?lang=zh-CN', kv)).body)).toEqual({ lang: 'zh-Hans', items: {} });
    expect(JSON.parse((await run('https://x/api/i18n?lang=fr', kv)).body)).toEqual({ lang: 'ja', items: {} });
  });
});
