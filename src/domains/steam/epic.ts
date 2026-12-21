// ゲーム版：Epic Games Store の無料配布（今無料の物と、次に無料になる物）。
// ストアの無料配布ページが読んでいる公開の JSON（キー不要・日本向け）を巡回で 1 回読み、KV の epic に置く。D1 には書かない。
// 中身が変わったときだけ KV に書く（配布は 1 日〜1 週間ごとに変わるので、1 日に数回まで）。
// 非公式の窓口なので、形が変わったら何も出さない（画面は枠ごと隠す）。
// 同じゲームが Steam にあるかは、名前を揃えて比べる（一覧にあれば一覧の appid、無ければ Steam の検索 1 回。結果は覚えておく）

export const EPIC_KEY = 'epic';
export const EPIC_URL = 'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=ja&country=JP&allowCountries=JP';
export const EPIC_PAGE = 'https://store.epicgames.com/ja/p/';
const STEAM_SEARCH = 'https://store.steampowered.com/api/storesearch/';

/**
 * 1 本分。t = 名前、p = ストアのページの名前（/p/ の後。無ければリンクしない）、s・e = 無料の期間（Unix 秒）、my = 中身が伏せられた「謎のゲーム」、sa = 同じゲームの Steam appid、
 * img = 横長のキービジュアル（Epic の画像置き場の https だけ）、d = ストアの短い紹介、dev = 販売元
 */
export interface EpicItem { t: string; p?: string; s: number; e: number; my?: 1; sa?: number; img?: string; d?: string; dev?: string; st?: SteamInfo }
/** Steam にもあるゲームの中身（Steam の appdetails から。言語ごと）：d = 短い紹介、g = ジャンル（3 つまで）、dev = 開発元 */
export interface SteamInfo { dev?: string; ja?: SteamText; en?: SteamText; zh?: SteamText }
export interface SteamText { d?: string; g?: string[] }
const ST_LANGS = { ja: 'japanese', en: 'english', zh: 'schinese' } as const;
export const steamInfoUrl = (appid: number, l: string) =>
  `https://store.steampowered.com/api/appdetails?${new URLSearchParams({ appids: String(appid), cc: 'JP', l, filters: 'basic,genres,developers' })}`;
/** now = 今無料、next = 次に無料。sm = Steam の名前合わせの覚え（揃えた名前 → appid。0 は無かった） */
export interface EpicStore { v: 1; now: EpicItem[]; next: EpicItem[]; sm?: Record<string, number> }

type Offer = { startDate?: string; endDate?: string; discountSetting?: { discountType?: string; discountPercentage?: number } };
type Promo = { promotionalOffers?: Offer[] }[];
interface Elem {
  title?: string;
  productSlug?: string | null;
  urlSlug?: string;
  offerType?: string;
  offerMappings?: { pageSlug?: string; pageType?: string }[] | null;
  catalogNs?: { mappings?: { pageSlug?: string; pageType?: string }[] | null };
  price?: { totalPrice?: { discountPrice?: number; originalPrice?: number } };
  description?: string;
  keyImages?: { type?: string; url?: string }[] | null;
  seller?: { name?: string } | null;
  promotions?: { promotionalOffers?: Promo; upcomingPromotionalOffers?: Promo } | null;
}

const sec = (iso: string | undefined) => { const n = iso ? Date.parse(iso) : NaN; return Number.isFinite(n) ? Math.floor(n / 1000) : 0; };
/** ページの名前は英数字・ハイフン・スラッシュだけ（それ以外はリンクにしない） */
const okSlug = (s: string | null | undefined) => (s && /^[a-z0-9][a-z0-9-]*(\/[a-z0-9-]+)?$/i.test(s) && s !== '[]' ? s : undefined);
function slugOf(x: Elem): string | undefined {
  const maps = [...(x.offerMappings ?? []), ...(x.catalogNs?.mappings ?? [])];
  const home = maps.find((m) => m.pageType === 'productHome' && okSlug(m.pageSlug));
  return okSlug(home?.pageSlug) ?? okSlug(x.productSlug?.replace(/\/home$/, '')) ?? okSlug(maps.find((m) => okSlug(m.pageSlug))?.pageSlug);
}
/** キービジュアルは横長の物から（帯に使う）。Epic の画像置き場（*.epicgames.com・*.unrealengine.com）の https だけ。大きすぎるので縮めて読む */
const WIDE = ['OfferImageWide', 'DieselStoreFrontWide', 'featuredMedia', 'DieselGameBoxWide'];
export function wideImageOf(imgs: Elem['keyImages']): string | undefined {
  for (const type of WIDE) {
    const u = (imgs ?? []).find((k) => k.type === type)?.url;
    if (!u) continue;
    let url: URL;
    try { url = new URL(u); } catch { continue; }
    if (url.protocol !== 'https:' || !/(^|\.)(epicgames|unrealengine)\.com$/.test(url.hostname) || /["'<>\s]/.test(u)) continue;
    url.search = '';
    url.searchParams.set('h', '360'); url.searchParams.set('w', '640'); url.searchParams.set('resize', '1'); url.searchParams.set('quality', 'medium');
    return url.toString();
  }
  return undefined;
}
/** 紹介・販売元は 1 行の文字だけにして短く切る（タグや改行は外す） */
const line = (s: string | undefined, max: number) => {
  const t = String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return [...t].length > max ? [...t].slice(0, max - 1).join('') + '…' : t;
};

/** 「謎のゲーム」（ホリデーセールの日替わりなど、始まるまで名前が伏せられている物） */
export const mysteryOf = (title: string, slug: string | undefined) => /mystery game/i.test(title) || (!slug && /^(?:\?|？)+$/.test(title.trim()));

/** 無料（100% 引き）の期間だけ。割引率 0 が「0 円」の印（Epic の形） */
function freeSpans(p: Promo | undefined): { s: number; e: number }[] {
  const out: { s: number; e: number }[] = [];
  for (const g of p ?? []) for (const o of g.promotionalOffers ?? []) {
    if (o.discountSetting?.discountPercentage !== 0) continue;
    const s = sec(o.startDate), e = sec(o.endDate);
    if (s && e > s) out.push({ s, e });
  }
  return out;
}

/** Epic の返事から、今無料（期間中）と次に無料（まだ始まっていない）を取り出す。形が違えば投げる */
export function parseEpic(json: unknown, nowSec: number): { now: EpicItem[]; next: EpicItem[] } {
  const els = (json as { data?: { Catalog?: { searchStore?: { elements?: Elem[] } } } })?.data?.Catalog?.searchStore?.elements;
  if (!Array.isArray(els)) throw new Error('Epic の返事の形が違う');
  const now: EpicItem[] = [], next: EpicItem[] = [];
  const seen = new Set<string>();
  for (const x of els) {
    const t = String(x.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!t) continue;
    const p = slugOf(x);
    const my = mysteryOf(t, p);
    // 謎のゲームは、名前・画像・紹介も伏せてある（出さない）
    const img = my ? undefined : wideImageOf(x.keyImages);
    const d = my ? '' : line(x.description, 120);
    // 販売元が Epic の仮の名前（ホリデーセールの日替わりなど）のときは出さない
    const dev = my || /epic dev test|test account/i.test(x.seller?.name ?? '') ? '' : line(x.seller?.name, 60);
    const base = { t, ...(p && !my ? { p } : {}), ...(my ? { my: 1 as const } : {}), ...(img ? { img } : {}), ...(d && d !== t ? { d } : {}), ...(dev ? { dev } : {}) };
    for (const sp of freeSpans(x.promotions?.promotionalOffers ?? undefined)) {
      // 期間中でも、今の値段が 0 円でない物（地域で売っていないなど）は出さない
      if (sp.s <= nowSec && nowSec < sp.e && (x.price?.totalPrice?.discountPrice ?? 0) === 0 && !seen.has(`n${t}`)) { seen.add(`n${t}`); now.push({ ...base, ...sp }); }
    }
    for (const sp of freeSpans(x.promotions?.upcomingPromotionalOffers ?? undefined)) {
      if (sp.s > nowSec && !seen.has(`x${t}${sp.s}`)) { seen.add(`x${t}${sp.s}`); next.push({ ...base, ...sp }); }
    }
  }
  const byTime = (a: EpicItem, b: EpicItem) => a.s - b.s || a.t.localeCompare(b.t);
  return { now: now.sort(byTime), next: next.sort(byTime).slice(0, 6) };
}

/** 名前合わせ用に揃える（大小・全角半角・記号・™® を無視） */
export function normTitle(s: string): string {
  return s.replace(/[™®©]/g, '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 一覧（KV tiers）の名前 → appid */
export function tiersTitles(tiersJson: string | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const its = (JSON.parse(tiersJson ?? '{}') as { items?: { c: { key?: string; n?: string; on?: string } }[] }).items ?? [];
    for (const it of its) {
      const m = /^steam:(\d+)$/.exec(it.c.key ?? '');
      if (!m) continue;
      for (const n of [it.c.n, it.c.on]) if (n) out.set(normTitle(n), Number(m[1]));
    }
  } catch { /* 読めなければ合わせない */ }
  return out;
}

export const steamSearchUrl = (term: string) => `${STEAM_SEARCH}?${new URLSearchParams({ term, l: 'english', cc: 'JP' })}`;

/** Steam の検索の返事から、名前がぴったり同じゲームの appid（無ければ 0） */
export function steamMatch(json: unknown, title: string): number {
  const want = normTitle(title);
  const its = (json as { items?: { id?: number; type?: string; name?: string }[] })?.items ?? [];
  const hit = its.find((x) => (x.type ?? 'app') === 'app' && Number.isInteger(x.id) && normTitle(String(x.name ?? '')) === want);
  return hit?.id ?? 0;
}

/** appdetails の返事から 1 言語分（紹介とジャンル）と開発元 */
export function parseSteamInfo(reply: unknown, appid: number): { text?: SteamText; dev?: string } {
  const e = (reply as Record<string, { success?: boolean; data?: { short_description?: string; genres?: { description?: string }[]; developers?: string[] } | [] }> | undefined)?.[String(appid)];
  const d = e?.success && e.data && !Array.isArray(e.data) ? e.data : undefined;
  if (!d) return {};
  const desc = line(d.short_description, 120);
  const g = (d.genres ?? []).map((x) => line(x.description, 24)).filter(Boolean).slice(0, 3);
  const dev = line(d.developers?.[0], 60);
  return { text: { ...(desc ? { d: desc } : {}), ...(g.length ? { g } : {}) }, ...(dev ? { dev } : {}) };
}

export interface EpicOpts {
  current: string | null | undefined;
  tiersJson: string | null | undefined;
  /** Epic と Steam の検索を呼ぶ（失敗は投げる） */
  fetchJson: (url: string) => Promise<unknown>;
  put: (value: string) => Promise<void>;
  nowSec: number;
  /** 1 回で Steam を検索する上限 */
  searchPerRun?: number;
  /** 1 回で Steam の中身を読む本数の上限（1 本で 3 言語＝3 回呼ぶ） */
  infoPerRun?: number;
}

/** Epic を 1 回読み、Steam と名前を合わせて、変わっていれば KV に置く */
export async function refreshEpic(o: EpicOpts): Promise<{ now: number; next: number; steam: number; searched: number; infos: number; wrote: boolean; bytes: number }> {
  let old: EpicStore | null = null;
  try { const p = o.current ? JSON.parse(o.current) as EpicStore : null; if (p && p.v === 1) old = p; } catch { /* 作り直す */ }
  const { now, next } = parseEpic(await o.fetchJson(EPIC_URL), o.nowSec);
  const titles = tiersTitles(o.tiersJson);
  const sm: Record<string, number> = {};
  let searched = 0;
  const limit = o.searchPerRun ?? 6;
  for (const it of [...now, ...next]) {
    if (it.my) continue;
    const k = normTitle(it.t);
    if (!k) continue;
    let id: number | undefined = titles.get(k) ?? sm[k] ?? old?.sm?.[k];
    if (id === undefined && searched < limit) {
      searched++;
      try { id = steamMatch(await o.fetchJson(steamSearchUrl(it.t)), it.t); } catch { id = undefined; }
    }
    if (id !== undefined) sm[k] = id;
    if (id) it.sa = id;
  }
  // Steam にもあるゲームは、Steam の紹介・ジャンル・開発元を付ける（前と同じゲームなら前の物を使い回す。今無料の物だけ）
  const oldInfo = new Map<number, SteamInfo>();
  for (const x of [...(old?.now ?? []), ...(old?.next ?? [])]) if (x.sa && x.st) oldInfo.set(x.sa, x.st);
  let infos = 0;
  for (const it of now) {
    if (!it.sa) continue;
    const kept = oldInfo.get(it.sa);
    if (kept) { it.st = kept; continue; }
    if (infos >= (o.infoPerRun ?? 2)) continue;
    infos++;
    const st: SteamInfo = {};
    let ok = false;
    for (const [k, l] of Object.entries(ST_LANGS) as [keyof typeof ST_LANGS, string][]) {
      try {
        const r = parseSteamInfo(await o.fetchJson(steamInfoUrl(it.sa, l)), it.sa);
        ok = true;
        if (r.text && (r.text.d || r.text.g)) st[k] = r.text;
        if (r.dev && !st.dev) st.dev = r.dev;
      } catch { /* その言語は無し */ }
    }
    // 読めたのに何も無い物も、空のまま覚える（毎回読み直さない）
    if (ok) it.st = st;
  }
  const store: EpicStore = { v: 1, now, next, sm };
  const v = JSON.stringify(store);
  const wrote = v !== o.current;
  if (wrote) await o.put(v);
  return { now: now.length, next: next.length, steam: [...now, ...next].filter((x) => x.sa).length, searched, infos, wrote, bytes: v.length };
}
