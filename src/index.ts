import { DISPATCH_CRON, dispatchCrawl } from './dispatch';
import { redact } from './lib/http';
import { nowSec } from './engine/time';
import { siteMode, type SaleState, type SiteState } from './engine/sale';
import demo from './demo.json';
import { crawlInWorker, type Env } from './env';
import type { Job } from './jobs';
import { buildAndStore, detect, detectSale, MODE_KEY, MODE_OVERRIDE_KEY, PAST_KEY, pastOf, recapKeyOf, runJob, scheduleCrawl, servedFinal, siteInfoOf, withSite } from './pipeline';
import { resolve as resolveLocale, DEFAULT_LOCALE } from './i18n/locale';
import { UI_JA } from './i18n/ui';
import { i18nKey } from './i18n/translate';
import { GD_KEY } from './domains/steam/details';
import { GLOC_KEY, isLocalLang, pickLang } from './domains/steam/local';
import { GPRICE_KEY, isPriceRegion, pickRegion } from './domains/steam/prices';
import { EPIC_KEY, type EpicStore } from './domains/steam/epic';

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof data === 'string' ? data : JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }
  });

/** 管理 API のトークン確認（長さが違っても時間が変わらないよう、ハッシュ同士を比べる） */
async function isAdmin(req: Request, env: Env): Promise<boolean> {
  if (!env.ADMIN_TOKEN) return false;
  const given = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, env.ADMIN_TOKEN].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function voterId(req: Request, env: Env): Promise<string> {
  const ip = req.headers.get('CF-Connecting-IP') ?? '';
  const ua = req.headers.get('User-Agent') ?? '';
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.VOTE_SALT ?? 'oktier'}|${ip}|${ua}`));
  return [...new Uint8Array(d).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function tiers(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const cache = caches.default;
  // アーカイブ中（登録したセールが終わってから ARCHIVE_DAYS 日）は、終了時点の順位を返す。?live=1 なら今の一覧。
  // どちらを返すかは KV のモードで決まる。キャッシュ（2 分）は同じ URL で持つので、切り替わりは最大 2 分遅れる
  const q = new URL(req.url).searchParams;
  if (q.has('sale')) return pastTiers(req, env, ctx, q.get('sale'));
  const live = q.get('live') === '1';
  // 中身は言語に依らない（日本語の欄と、言語に依らないコード）。画面が /api/i18n と合わせて訳す。?lang= は見ない
  const key = new Request(new URL(`/api/tiers${live ? '?live=1' : ''}`, req.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const fk = live ? null : await servedFinal(env, nowSec());
  const body = (fk ? await env.KV.get(fk) : null) ?? await env.KV.get('tiers');
  // 画面がモード（待機・アクティブ・アーカイブ）と、モードを決めたセールを知れるよう、先頭に site を足す
  const site = siteInfoOf(await env.KV.get(MODE_KEY));
  const res = json(withSite(body ?? JSON.stringify(demo), site), 200, { 'Cache-Control': 'public, max-age=120' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

/** 過去のセール（KV sales_past）から、?sale= の値に当たる物。無ければ null */
async function pastSaleOf(env: Env, v: string | null) {
  const id = Number(v);
  if (!v || !Number.isInteger(id) || id <= 0) return null;
  return pastOf(await env.KV.get(PAST_KEY)).find((x) => x.id === id) ?? null;
}

/** 過去のセールの終了時点の順位（?sale=<セールID>）。中身は変わらないので 1 時間持つ。site の past で画面が「過去のセール」と分かる */
async function pastTiers(req: Request, env: Env, ctx: ExecutionContext, v: string | null): Promise<Response> {
  const cache = caches.default;
  const key = new Request(new URL(`/api/tiers?sale=${encodeURIComponent(v ?? '')}`, req.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const s = await pastSaleOf(env, v);
  const body = s ? await env.KV.get(`final:${s.id}`) : null;
  if (!s || !body) return json({ error: 'not found' }, 404, { 'Cache-Control': 'public, max-age=300' });
  const site = { mode: 'archive' as const, sale: { id: s.id, name: s.name, start: s.start, end: s.end }, until: null, past: true };
  const res = json(withSite(body, site), 200, { 'Cache-Control': 'public, max-age=3600' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

/** ゲーム版：ゲームの中身（一言説明・日本語対応・遊ぶ人数・画面写真）。巡回が KV gdetail に置く。無ければ空 */
async function gdetail(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const cache = caches.default;
  const key = new Request(new URL('/api/gdetail', req.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const body = await env.KV.get(GD_KEY);
  const res = json(body ?? '{"v":1,"items":{}}', 200, { 'Cache-Control': 'public, max-age=300' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

/** ゲーム版：英語・中国語の作品名・短い説明・その言語の対応（?lang=en / zh-Hans の 1 言語分だけ）。巡回が KV gloc に置く */
async function gloc(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const lang = new URL(req.url).searchParams.get('lang');
  if (env.DOMAIN !== 'steam' || !isLocalLang(lang)) return json({ v: 1, items: {} }, 200, { 'Cache-Control': 'public, max-age=3600' });
  const cache = caches.default;
  const key = new Request(new URL(`/api/gloc?lang=${lang}`, req.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = json(JSON.stringify(pickLang(await env.KV.get(GLOC_KEY), lang)), 200, { 'Cache-Control': 'public, max-age=300' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

/** ゲーム版：米国・中国の Steam の値段（?cc=US / CN の 1 か国分だけ）。巡回が KV gprice に置く。日本は一覧の値段を使う */
async function gprice(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const cc = new URL(req.url).searchParams.get('cc');
  if (env.DOMAIN !== 'steam' || !isPriceRegion(cc)) return json({ v: 1, cc, cur: null, at: null, items: {} }, 200, { 'Cache-Control': 'public, max-age=3600' });
  const cache = caches.default;
  const key = new Request(new URL(`/api/gprice?cc=${cc}`, req.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = json(JSON.stringify(pickRegion(await env.KV.get(GPRICE_KEY), cc)), 200, { 'Cache-Control': 'public, max-age=300' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

/** ゲーム版：Epic の無料配布（今無料・次に無料）。巡回が KV epic に置く。本体のサイトや、まだ無いときは空（画面は枠を出さない） */
async function epic(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (env.DOMAIN !== 'steam') return json({ v: 1, now: [], next: [] }, 200, { 'Cache-Control': 'public, max-age=3600' });
  const cache = caches.default;
  const key = new Request(new URL('/api/epic', req.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const raw = await env.KV.get(EPIC_KEY);
  // 名前合わせの覚え（sm）は画面に要らないので外す
  let body = '{"v":1,"now":[],"next":[]}';
  try { if (raw) { const p = JSON.parse(raw) as EpicStore; body = JSON.stringify({ v: 1, now: p.now ?? [], next: p.next ?? [] }); } } catch { /* 空のまま */ }
  const res = json(body, 200, { 'Cache-Control': 'public, max-age=300' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// 商品の訳（名前・タグ・説明・仕様）。KV の i18n:<言語> をそのまま返す（クロールが訳したときだけ書き換える）。
// 日本語・対応していない言語・まだ訳が無いときは空（画面は日本語のまま出す）
async function i18n(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const lang = resolveLocale(new URL(req.url).searchParams.get('lang'), null);
  if (lang === DEFAULT_LOCALE) return json({ lang, items: {} }, 200, { 'Cache-Control': 'public, max-age=3600' });
  const cache = caches.default;
  const key = new Request(new URL(`/api/i18n?lang=${lang}`, req.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const body = await env.KV.get(i18nKey(lang));
  const res = json(body ?? JSON.stringify({ lang, items: {} }), 200, { 'Cache-Control': 'public, max-age=300' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function vote(req: Request, env: Env): Promise<Response> {
  let body: { id?: unknown; on?: unknown };
  try { body = await req.json(); } catch { return json({ error: 'bad request' }, 400); }
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return json({ error: 'bad request' }, 400);
  const voter = await voterId(req, env);
  if (body.on === false) {
    await env.DB.prepare('DELETE FROM votes WHERE product_id = ? AND voter = ?').bind(id, voter).run();
  } else {
    const exists = await env.DB.prepare('SELECT 1 FROM products WHERE id = ?').bind(id).first();
    if (!exists) return json({ error: 'not found' }, 404);
    await env.DB.prepare('INSERT OR IGNORE INTO votes (product_id, voter, created_at) VALUES (?, ?, ?)').bind(id, voter, nowSec()).run();
  }
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM votes WHERE product_id = ?').bind(id).first<{ n: number }>();
  return json({ id, votes: r?.n ?? 0 });
}

async function admin(req: Request, env: Env, path: string): Promise<Response> {
  if (!(await isAdmin(req, env))) return json({ error: 'forbidden' }, 403);
  if (path === '/api/admin/crawl') {
    if (!crawlInWorker(env)) return json({ error: '巡回は GitHub Actions（crawl.yml）で動かしています' }, 409);
    return json(await scheduleCrawl(env));
  }
  // Worker で組み立てるときは、AI 補足のジョブを Queue に積まない（巡回が Actions のとき）
  if (path === '/api/admin/build') return json(await buildAndStore(crawlInWorker(env) ? env : { ...env, OPENAI_API_KEY: undefined }));
  if (path === '/api/admin/sale') {
    // 手動でセールを登録・修正する：{ "name": "BLACK FRIDAY", "start": "2026-11-27T00:00:00+09:00", "end": "2026-12-07T23:59:00+09:00" }
    const b = (await req.json()) as { name?: string; start?: string; end?: string; origin?: string; delete?: number };
    if (b.delete) {
      await env.DB.prepare('DELETE FROM sale_events WHERE id = ?').bind(b.delete).run();
    } else {
      const start = Date.parse(b.start ?? '');
      const end = b.end ? Date.parse(b.end) : NaN;
      if (!b.name || !Number.isFinite(start)) return json({ error: 'name と start が必要です' }, 400);
      await env.DB.prepare('INSERT INTO sale_events (name, origin, start_at, end_at, source, confidence, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
        .bind(b.name, b.origin ?? null, Math.floor(start / 1000), Number.isFinite(end) ? Math.floor(end / 1000) : null, 'manual', nowSec()).run();
    }
    return json({ sale: await detectSale(env) });
  }
  if (path === '/api/admin/mode') {
    // モードの上書き（緊急用）：{ "mode": "active" | "waiting" | "archive" } で固定、{ "mode": "auto" } で登録したセールに戻す
    const b = (await req.json()) as { mode?: string };
    if (b.mode === 'auto') await env.KV.delete(MODE_OVERRIDE_KEY);
    else if (b.mode === 'active' || b.mode === 'waiting' || b.mode === 'archive') await env.KV.put(MODE_OVERRIDE_KEY, b.mode);
    else return json({ error: 'mode は active / waiting / archive / auto のどれか' }, 400);
    return json({ state: (await detect(env)).state });
  }
  return json({ error: 'not found' }, 404);
}

/** 画面の名前の元（public/index.html に書いてある名前）。SITE_NAME があれば HTML の中のこの名前を差し替える */
const BRAND = '買いアリRANKING';

/**
 * ゲーム版などの姉妹サイト向けの仕上げ（SITE_NAME・NOINDEX が無ければ何もしない＝買いアリはそのまま）
 *  - NOINDEX='1'：全応答に X-Robots-Tag: noindex
 *  - SITE_NAME：HTML の <title>・og:site_name・og:title・ロゴの alt を差し替える
 */
/** ゲーム版のフッター（Valve・Steam との関係を思わせる書き方をしない） */
const GAMES_FOOT = '<p data-i18n="game.foot1">Steam のデータを使った非公式のまとめです。</p><p data-i18n="game.foot2">価格・割引・評価は更新時点のもの。買う前に Steam のストアで確かめてください。</p>'
  // Epic のファンコンテンツ方針（1.10）が求める表記。英語の部分は原文のまま（訳さない）
  + '<p><span data-i18n="game.foot_epic">Epic の無料配布は Epic Games Store の情報から。</span> Portions of the materials used are trademarks and/or copyrighted works of Epic Games, Inc. All rights reserved by Epic. This material is not official and is not endorsed by Epic.</p>';

/** ゲーム版の値段の国の初期値：訪問者の国（Cloudflare の判定）が日本・米国・中国ならその国、それ以外は米国 */
export const regionOf = (country: string | null | undefined): 'JP' | 'US' | 'CN' => (country === 'JP' || country === 'CN' ? country : 'US');

/** ゲーム版の robots.txt（検索に載せるとき）：全部を許し、sitemap の場所を書く */
export const gamesRobots = (site: string) => `User-agent: *\nAllow: /\nSitemap: ${site.replace(/\/$/, '')}/sitemap.xml\n`;

/** ゲーム版の sitemap.xml：ページは 1 枚（言語は ?lang= で切り替え）。言語ごとの URL を hreflang で並べる */
export function gamesSitemap(site: string): string {
  const base = site.replace(/\/$/, '');
  const langs: [string, string][] = [['ja', `${base}/`], ['en', `${base}/?lang=en`], ['zh-Hans', `${base}/?lang=zh-Hans`], ['x-default', `${base}/`]];
  const alt = langs.map(([l, u]) => `<xhtml:link rel="alternate" hreflang="${l}" href="${u.replace(/&/g, '&amp;')}"/>`).join('');
  const urls = langs.filter(([l]) => l !== 'x-default').map(([, u]) => `<url><loc>${u.replace(/&/g, '&amp;')}</loc><changefreq>hourly</changefreq>${alt}</url>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>\n`;
}

/** ゲーム版の説明（検索結果・SNS）。言語の切り替えは app.js が data-i18n-attr の game.desc で行う */
const GAMES_DESC = UI_JA['game.desc'];

export function finish(res: Response, env: Pick<Env, 'SITE_NAME' | 'NOINDEX' | 'DOMAIN'> & { SITE_URL?: string }, country?: string | null): Response {
  if (env.NOINDEX !== '1' && !env.SITE_NAME && env.DOMAIN !== 'steam') return res;
  let out = new Response(res.body, res);
  if (env.NOINDEX === '1') out.headers.set('X-Robots-Tag', 'noindex, nofollow');
  const name = env.SITE_NAME;
  const games = env.DOMAIN === 'steam';
  if (((name && name !== BRAND) || games) && (out.headers.get('Content-Type') ?? '').includes('text/html') && typeof HTMLRewriter !== 'undefined') {
    let rw = new HTMLRewriter();
    // ゲーム版：画面の印（app.js が見る）・切り替え（ポイント込み・サービス類）を外す（言語は残す）・フッター
    if (games) rw = rw.on('html', { element: (e) => { e.setAttribute('data-site', 'games'); e.setAttribute('data-cc', regionOf(country)); } })
      // ゲーム版は暗い地（style.css）なので、ロゴは暗い地用・ブラウザの帯の色も合わせる
      .on('h1.logo img', { element: (e) => { e.setAttribute('src', '/brand/header-dark.svg'); } })
      .on('meta[name="theme-color"]', { element: (e) => { e.setAttribute('content', '#0F1118'); } })
      .on('#pts, #virt', { element: (e) => { e.remove(); } })
      .on('footer.foot', { element: (e) => { e.setInnerContent(GAMES_FOOT, { html: true }); } })
      // 説明（検索結果・SNS）は本体の買い物向けの文なので、ゲーム版の文に替える
      .on('meta[name="description"], meta[property="og:description"]', { element: (e) => { e.setAttribute('content', GAMES_DESC); e.setAttribute('data-i18n-attr', 'content:game.desc'); } });
    if (games && env.SITE_URL) {
      const site = env.SITE_URL.replace(/\/$/, '');
      rw = rw.on('meta[property="og:url"]', { element: (e) => { e.setAttribute('content', `${site}/`); } });
    }
    if (name && name !== BRAND) rw = rw
      .on('title', { element: (e) => { e.setInnerContent(name); } })
      .on('meta[property="og:site_name"], meta[property="og:title"], meta[property="og:image:alt"]', { element: (e) => { e.setAttribute('content', name); } })
      .on(`img[alt="${BRAND}"]`, { element: (e) => { e.setAttribute('alt', name); } });
    out = rw.transform(out);
  }
  return out;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return finish(await route(req, env, ctx), env, (req as Request & { cf?: { country?: string } }).cf?.country);
  },

  async scheduled(ev: ScheduledController, env: Env, ctx: ExecutionContext) {
    return scheduled(ev, env, ctx);
  },

  async queue(batch: MessageBatch<Job>, env: Env) {
    return queue(batch, env);
  }
} satisfies ExportedHandler<Env, Job>;

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  try {
    // 検索エンジンに載せない姉妹サイト（ゲーム版のプレビューなど）
    if (path === '/robots.txt' && env.NOINDEX === '1') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    // ゲーム版を検索に載せるとき（NOINDEX が '1' でない）：robots.txt と sitemap.xml を Worker が出す（静的ファイルに無いので）
    if (env.DOMAIN === 'steam' && env.NOINDEX !== '1' && env.SITE_URL) {
      if (path === '/robots.txt') return new Response(gamesRobots(env.SITE_URL), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
      if (path === '/sitemap.xml') return new Response(gamesSitemap(env.SITE_URL), { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
    }
    if (path === '/api/tiers' && req.method === 'GET') return await tiers(req, env, ctx);
    if (path === '/api/i18n' && req.method === 'GET') return await i18n(req, env, ctx);
    if (path === '/api/gdetail' && req.method === 'GET') return await gdetail(req, env, ctx);
    if (path === '/api/gloc' && req.method === 'GET') return await gloc(req, env, ctx);
    if (path === '/api/gprice' && req.method === 'GET') return await gprice(req, env, ctx);
    if (path === '/api/epic' && req.method === 'GET') return await epic(req, env, ctx);
    if (path === '/api/vote' && req.method === 'POST') return await vote(req, env);
    if (path === '/api/sales' && req.method === 'GET') {
      // 過去のセール（終了時点の順位が残っている物）の一覧。新しい順
      return json(JSON.stringify({ v: 1, items: pastOf(await env.KV.get(PAST_KEY)) }), 200, { 'Cache-Control': 'public, max-age=600' });
    }
    if (path === '/api/recap' && req.method === 'GET') {
      // ?sale=<セールID>：過去のセールの答え合わせ（アーカイブが終わった後は、最後に集計した物のまま）
      const sv = url.searchParams.get('sale');
      if (sv !== null) {
        const ps = await pastSaleOf(env, sv);
        const pb = ps ? await env.KV.get(recapKeyOf(ps.id)) : null;
        return pb ? json(pb, 200, { 'Cache-Control': 'public, max-age=600' }) : json({ error: 'not found' }, 404);
      }
      // 答え合わせ（アーカイブ中のセールの、終了時点の S・A・TRAP のその後の値段）。アーカイブでなければ 404
      const st = (await env.KV.get(MODE_KEY, 'json')) as SiteState | null;
      const body = st?.mode === 'archive' && st.sale?.id != null ? await env.KV.get(recapKeyOf(st.sale.id)) : null;
      return body ? json(body, 200, { 'Cache-Control': 'public, max-age=300' }) : json({ error: 'not found' }, 404);
    }
    if (path === '/api/health') {
      // mode：active（セール開催中）/ waiting（セール前）/ archive（セール終了・結果表示中）
      // モード（KV の mode）が無いうち（入れた直後）は、前のやり方（KV の sale から）で出す
      const st = (await env.KV.get(MODE_KEY, 'json')) as SiteState | null;
      if (st) return json({ ok: true, mode: st.mode, sale: st.sale?.name ?? null, until: st.until, override: !!st.override }, 200, { 'Cache-Control': 'no-store' });
      const sale = (await env.KV.get('sale', 'json')) as SaleState | null;
      return json({ ok: true, mode: siteMode(sale, nowSec()), sale: sale?.name ?? null }, 200, { 'Cache-Control': 'no-store' });
    }
    if (path.startsWith('/api/admin/') && req.method === 'POST') return await admin(req, env, path);
    if (path.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(req);
  } catch (e) {
    console.error(redact(String(e)));
    return json({ error: 'internal error' }, 500);
  }
}

async function scheduled(ev: ScheduledController, env: Env, ctx: ExecutionContext) {
  // GitHub の定期実行の代わりに、crawl.yml を起動する（wrangler.toml の DISPATCH_CRON）
  if (ev.cron === DISPATCH_CRON) {
    ctx.waitUntil(dispatchCrawl(env).then((m) => console.log(`cron ${ev.cron}: ${m}`)).catch((e) => console.error(`cron ${ev.cron}: ${redact(String(e))}`)));
    return;
  }
  // 巡回は GitHub Actions（CRAWL_IN_WORKER="true" と crons を戻すと Worker で巡回する）
  if (!crawlInWorker(env)) return;
  // wrangler.toml の 1 本目 = 取得、2 本目 = 組み立て
  const task = ev.cron.startsWith('10 ') ? scheduleCrawl(env) : buildAndStore(env);
  ctx.waitUntil(task.catch((e) => console.error(`cron ${ev.cron}: ${redact(String(e))}`)));
}

async function queue(batch: MessageBatch<Job>, env: Env) {
  for (const msg of batch.messages) {
    if (!crawlInWorker(env)) { msg.ack(); continue; } // 巡回を Actions に移す前に積まれた分は捨てる
    try {
      await runJob(env, msg.body);
      msg.ack();
    } catch (e) {
      console.warn(`job ${msg.body.type}: ${redact(String(e))}`);
      msg.retry({ delaySeconds: 60 });
    }
  }
}
