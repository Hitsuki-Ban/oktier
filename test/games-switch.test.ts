import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tomlVars } from '../src/node/crawl';
import { domainFrom } from '../src/domain';
import worker, { finish, gamesRobots, gamesSitemap } from '../src/index';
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
    // 12/21 Hitsuki さんの OK で検索に載せる（'1' に戻すと隠す）
    expect(games.NOINDEX).toBe('0');
    expect(games.SITE_NAME).toBe('買いアリRANKING ゲーム版');
    expect(games.SITE_URL).toBe('https://gamesale.hitsuki.space');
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
  it('ゲーム版を載せるとき：robots.txt は全部許して sitemap を指し、sitemap.xml は言語ごとの URL を出す', async () => {
    const site = 'https://gamesale.hitsuki.space';
    expect(gamesRobots(site + '/')).toBe(`User-agent: *\nAllow: /\nSitemap: ${site}/sitemap.xml\n`);
    const xml = gamesSitemap(site);
    expect(xml).toContain(`<loc>${site}/</loc>`);
    expect(xml).toContain(`<loc>${site}/?lang=en</loc>`);
    expect(xml).toContain(`<loc>${site}/?lang=zh-Hans</loc>`);
    expect(xml).toContain('hreflang="x-default"');
    expect(xml.match(/<url>/g)).toHaveLength(3);

    const env = { ...tomlVars(toml, 'games'), ASSETS: { fetch: async () => new Response('asset') } } as unknown as Env;
    const robots = await worker.fetch(new Request(`${site}/robots.txt`), env, {} as ExecutionContext);
    expect(await robots.text()).toBe(gamesRobots(site));
    expect(robots.headers.get('X-Robots-Tag')).toBeNull();
    const map = await worker.fetch(new Request(`${site}/sitemap.xml`), env, {} as ExecutionContext);
    expect(map.headers.get('Content-Type')).toContain('application/xml');
    expect(await map.text()).toBe(xml);
    const page = await worker.fetch(new Request(`${site}/`), env, {} as ExecutionContext);
    expect(page.headers.get('X-Robots-Tag')).toBeNull();

    // 隠すとき（NOINDEX='1'）は今までどおり Disallow
    const hidden = await worker.fetch(new Request(`${site}/robots.txt`), { ...env, NOINDEX: '1' } as Env, {} as ExecutionContext);
    expect(await hidden.text()).toBe('User-agent: *\nDisallow: /\n');
    // 買いアリ（DOMAIN なし）の robots.txt・sitemap.xml は静的ファイルのまま
    const mainEnv = { ...tomlVars(toml), ASSETS: { fetch: async () => new Response('asset') } } as unknown as Env;
    for (const p of ['/robots.txt', '/sitemap.xml']) expect(await (await worker.fetch(new Request(`https://oktier.hitsuki.space${p}`), mainEnv, {} as ExecutionContext)).text()).toBe('asset');
  });
});
