import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tomlVars } from '../src/node/crawl';
import { domainFrom } from '../src/domain';
import worker, { finish } from '../src/index';
import type { Env } from '../src/env';

const toml = readFileSync('wrangler.toml', 'utf8');

describe('ゲーム版の切り替え（買いアリはそのまま）', () => {
  it('wrangler の [vars] と [env.games.vars] を別々に読む', () => {
    const main = tomlVars(toml);
    const games = tomlVars(toml, 'games');
    expect(main.DOMAIN).toBeUndefined();
    expect(main.NOINDEX).toBeUndefined();
    expect(main.SITE_URL).toBe('https://oktier.hitsuki.space');
    expect(games.DOMAIN).toBe('steam');
    expect(games.NOINDEX).toBe('1');
    expect(games.SITE_NAME).toBe('買いアリRANKING ゲーム版');
    expect(games.SITE_URL).toBe('https://oktier-games.houtei-ban.workers.dev');
  });
  it('DOMAIN が無ければ通販、steam ならゲーム版', () => {
    const v = tomlVars(toml);
    expect(domainFrom({ ...v } as unknown as Env).id).toBe('shopping');
    expect(domainFrom({ ...tomlVars(toml, 'games') } as unknown as Env).id).toBe('steam');
  });
  it('NOINDEX が無ければ応答はそのまま。あれば X-Robots-Tag と robots.txt', async () => {
    const r = new Response('x', { headers: { 'Content-Type': 'text/html' } });
    expect(finish(r, {})).toBe(r);
    expect(finish(new Response('x'), { NOINDEX: '1' }).headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    const env = { NOINDEX: '1', ASSETS: { fetch: async () => new Response('asset') } } as unknown as Env;
    const robots = await worker.fetch(new Request('https://x/robots.txt'), env, {} as ExecutionContext);
    expect(await robots.text()).toBe('User-agent: *\nDisallow: /\n');
    expect(robots.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    const page = await worker.fetch(new Request('https://x/'), env, {} as ExecutionContext);
    expect(page.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    // 買いアリ（NOINDEX なし）の robots.txt は静的ファイルのまま
    const main = await worker.fetch(new Request('https://x/robots.txt'), { ASSETS: { fetch: async () => new Response('asset') } } as unknown as Env, {} as ExecutionContext);
    expect(await main.text()).toBe('asset');
    expect(main.headers.get('X-Robots-Tag')).toBeNull();
  });
});
