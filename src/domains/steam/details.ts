// ゲーム版：ゲームの中身（一言説明・日本語対応・遊ぶ人数・画面写真・予告編の有無・開発元）。
// Steam の appdetails（キー不要・cc=JP・l=japanese）から、画面に出ている品だけ取り、KV の gdetail に置く。
// D1 には書かない（無料枠の書き込みを使わない）。説明などはめったに変わらないので、REFRESH_DAYS 日ごとに取り直す。
// 日本語の無いゲームは、説明も英語で返る（それ自体が「日本語なし」の判断材料になる）。

export const GD_KEY = 'gdetail';
const STORE = 'https://store.steampowered.com';
const API = 'https://api.steampowered.com';

/**
 * 1 本分。d = 一言説明、ja = 日本語（0 なし・1 字幕や画面・2 音声も）、m = 遊び方のコード、
 * ss = 画面写真のファイル名（.600x338.jpg の前まで）、mv = 予告編あり、dev = 開発元、at = 取った日（日本時間の日番号）、
 * pad = コントローラー（0 なし・1 一部対応・2 完全対応。Steam のカテゴリ 18・28）、
 * pt = レビューした人の遊んだ時間の中央値（時間。-1 は人数が足りず出さない）、ptn = その人数、
 * x = Steam がデータを返さなかった（無料化・地域で売っていないなど。表示はしない）
 */
export interface GameDetail { d?: string; ja?: 0 | 1 | 2; m?: string[]; ss?: string[]; mv?: 1; dev?: string; h?: string; pad?: 0 | 1 | 2; pt?: number; ptn?: number; at: number; x?: 1 }
export interface DetailStore { v: 1; items: Record<string, GameDetail> }

/** 取り直す間（日）。返らなかった品（x）は早めに取り直す */
export const REFRESH_DAYS = 14;
const MISS_DAYS = 3;
/** 一覧から外れてこれだけたった品は消す（KV の値を小さく保つ） */
const KEEP_DAYS = 21;

export const detailUrl = (appid: number) =>
  `${STORE}/api/appdetails?${new URLSearchParams({ appids: String(appid), cc: 'JP', l: 'japanese', filters: 'basic,developers,categories,screenshots,movies' })}`;

/** Steam のカテゴリ ID → 遊び方。s 1人用・c 協力・v 対戦・m マルチ（協力か対戦か分からない）・l 同じ画面で */
const MODE_OF: Record<number, string> = { 2: 's', 9: 'c', 38: 'c', 39: 'c', 48: 'c', 36: 'v', 37: 'v', 47: 'v', 49: 'v', 1: 'm', 20: 'm', 27: 'm', 24: 'l' };
const LOCAL = new Set([24, 37, 39, 44]);
export const MODE_ORDER = ['s', 'c', 'v', 'm', 'l'];

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** HTML のタグを外し、文字参照を戻して、空白をまとめる */
export function plain(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, k: string) => {
      if (k[0] === '#') { const n = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1)); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
      return ENT[k.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** 長すぎる説明は文の切れ目（なければ字数）で切る */
export function clip(s: string, max = 160): string {
  if ([...s].length <= max) return s;
  const head = [...s].slice(0, max).join('');
  const cut = Math.max(head.lastIndexOf('。'), head.lastIndexOf('. '));
  return cut > max * 0.5 ? head.slice(0, cut + 1) : head.replace(/\s+\S*$/, '') + '…';
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** supported_languages の中の 1 言語の対応（0 なし・1 字幕や画面・2 音声も）。「<strong>*</strong>」が音声つき */
export function levelOf(langs: string | undefined, word: string): 0 | 1 | 2 {
  if (!langs) return 0;
  const m = langs.match(new RegExp(`(?:^|[,，、>\\s])${esc(word)}\\s*(<strong>\\s*\\*\\s*<\\/strong>|\\*)?`));
  return !m ? 0 : m[1] ? 2 : 1;
}
/** supported_languages（日本語のページでは「日本語<strong>*</strong>」が音声つき）から日本語の対応 */
export const japaneseOf = (langs: string | undefined) => levelOf(langs, '日本語');

/**
 * レビューした人の遊んだ時間（Steam 公式 IUserReviewsService/GetAppReviews、キー不要）。
 * 新しい順に 100 件（Steam で買った人・全言語）。author.playtime_forever（分）の中央値を時間で。
 * 「参考になった」順は長く遊んだ人に寄るので、新しい順を使う
 */
export const playtimeUrl = (appid: number) =>
  `${API}/IUserReviewsService/GetAppReviews/v1/?${new URLSearchParams({
    input_json: JSON.stringify({ appid, filter: 1, purchase_type: 0, num_per_page: 100, day_range: 0, languages: ['all'], display_language: 'japanese' })
  })}`;
/** 中央値を出す最少の人数（少ないと 1 人の極端な値で大きく動く） */
export const PT_MIN = 20;
/** 返事から、遊んだ時間の中央値（時間）と人数。0 分（返金・すぐやめた）は数えない。人数が足りなければ pt = -1 */
export function parsePlaytime(reply: unknown): { pt: number; ptn: number } {
  const r = reply as { response?: { reviews?: { author?: { playtime_forever?: unknown } }[] } } | null;
  const mins = (r?.response?.reviews ?? []).map((x) => Number(x.author?.playtime_forever)).filter((m) => Number.isFinite(m) && m > 0).sort((a, b) => a - b);
  if (mins.length < PT_MIN) return { pt: -1, ptn: mins.length };
  const mid = mins.length / 2;
  const med = mins.length % 2 ? mins[Math.floor(mid)] : (mins[mid - 1] + mins[mid]) / 2;
  const h = med / 60;
  return { pt: h < 10 ? Math.round(h * 10) / 10 : Math.round(h), ptn: mins.length };
}

/** Steam のカテゴリからコントローラーの対応（28 完全対応 → 2、18 一部対応 → 1、無ければ 0） */
export function padOf(cats: { id: number }[] | undefined): 0 | 1 | 2 {
  const ids = new Set((cats ?? []).map((c) => c.id));
  return ids.has(28) ? 2 : ids.has(18) ? 1 : 0;
}

export function modesOf(cats: { id: number }[] | undefined): string[] {
  const set = new Set<string>();
  for (const { id } of cats ?? []) {
    const k = MODE_OF[id];
    if (k) set.add(k);
    if (LOCAL.has(id)) set.add('l');
  }
  // 協力・対戦が分かっていれば、ただの「マルチ」は出さない
  if (set.has('c') || set.has('v')) set.delete('m');
  return MODE_ORDER.filter((k) => set.has(k));
}

/** 画面写真の URL からファイル名（.600x338.jpg の前）。形が違う物は使わない */
export function shotOf(path: string | undefined, appid: number): string | undefined {
  const m = path?.match(/^https:\/\/[a-z0-9.-]+\.steamstatic\.com\/store_item_assets\/steam\/apps\/(\d+)\/([A-Za-z0-9_]+)\.600x338\.jpg(\?|$)/);
  return m && Number(m[1]) === appid ? m[2] : undefined;
}

/** ヘッダー画像（header_image）の、apps/{appid}/ より後ろ（クエリを除く）。Steam は画像ごとに置き場所のハッシュが違うので、検索のカプセルからは作れない */
export function headerPathOf(url: string | undefined, appid: number): string | undefined {
  const m = url?.match(/^https:\/\/[a-z0-9.-]+\.steamstatic\.com\/store_item_assets\/steam\/apps\/(\d+)\/((?:[0-9a-f]{20,64}\/)?header(?:_[a-z]+)?\.jpg)(\?|$)/);
  return m && Number(m[1]) === appid ? m[2] : undefined;
}

interface AppData {
  header_image?: string;
  short_description?: string; supported_languages?: string; developers?: string[];
  categories?: { id: number; description?: string }[]; screenshots?: { path_thumbnail?: string }[]; movies?: unknown[];
}

/** appdetails の返事から 1 本分 */
export function parseDetail(reply: unknown, appid: number, day: number): GameDetail {
  const e = (reply as Record<string, { success?: boolean; data?: AppData | [] }> | undefined)?.[String(appid)];
  const d = e?.success && e.data && !Array.isArray(e.data) ? e.data : undefined;
  if (!d) return { at: day, x: 1 };
  const out: GameDetail = { at: day };
  const desc = clip(plain(d.short_description ?? ''));
  if (desc) out.d = desc;
  out.ja = japaneseOf(d.supported_languages);
  const m = modesOf(d.categories);
  if (m.length) out.m = m;
  out.pad = padOf(d.categories);
  const ss = (d.screenshots ?? []).map((s) => shotOf(s.path_thumbnail, appid)).filter((x): x is string => !!x).slice(0, 4);
  if (ss.length) out.ss = ss;
  if (d.movies?.length) out.mv = 1;
  const dev = plain(d.developers?.[0] ?? '').slice(0, 60);
  if (dev) out.dev = dev;
  // 読めない形のときは '-'（取り直しを繰り返さない印。画面では使わない）
  out.h = headerPathOf(d.header_image, appid) ?? '-';
  return out;
}

/** 一覧（KV tiers）から、画面に出ている品の appid を Tier の上から */
export function shownAppids(tiersJson: string | null | undefined): number[] {
  if (!tiersJson) return [];
  const order: Record<string, number> = { S: 0, A: 1, B: 2, T: 3, C: 4 };
  const its = (JSON.parse(tiersJson) as { items?: { t: string; c: { key?: string } }[] }).items ?? [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const it of [...its].sort((a, b) => (order[a.t] ?? 9) - (order[b.t] ?? 9))) {
    const m = it.c.key?.match(/^steam:(\d+)$/);
    const id = m ? Number(m[1]) : 0;
    if (id && !seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

/** 取り直す順：まだ無い物（Tier の上から）→ 古い物（古い順） */
export function dueAppids(shown: number[], store: { items: Record<string, { at: number; x?: 1 }> }, day: number): number[] {
  const missing = shown.filter((id) => !store.items[id]);
  const stale = shown
    .filter((id) => { const g = store.items[id]; return g && day - g.at >= (g.x ? MISS_DAYS : REFRESH_DAYS); })
    .sort((a, b) => store.items[a].at - store.items[b].at);
  return [...missing, ...stale];
}

/** 一覧に無く、KEEP_DAYS 日より前に取った物を消す */
export function prune(store: { items: Record<string, { at: number }> }, shown: number[], day: number): number {
  const keep = new Set(shown.map(String));
  let n = 0;
  for (const [k, g] of Object.entries(store.items)) if (!keep.has(k) && day - g.at > KEEP_DAYS) { delete store.items[k]; n++; }
  return n;
}

export const dayOf = (sec: number) => Math.floor((sec + 9 * 3600) / 86400);

export interface RefreshOpts {
  tiersJson: string | null | undefined;
  /** KV gdetail の今の値 */
  current: string | null | undefined;
  /** appdetails を呼ぶ（429・JSON でない返事は投げる） */
  fetchJson: (url: string) => Promise<unknown>;
  /** 書き込み（中身が変わったときだけ呼ぶ） */
  put: (value: string) => Promise<void>;
  perRun: number;
  /** 呼ぶ間（ミリ秒）。appdetails の目安は 5 分 200 回 */
  gapMs: number;
  deadline: number;
  nowSec: number;
  sleep?: (ms: number) => Promise<void>;
}

/** 画面に出ている品のうち、まだ無い・古い物を perRun 本まで取り、KV に置く。呼びすぎ（429 など）が出たらこの回はやめる */
export async function refreshDetails(o: RefreshOpts): Promise<{ shown: number; have: number; due: number; fetched: number; missing: number; failed: number; pruned: number; stopped?: string; bytes?: number }> {
  const wait = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const day = dayOf(o.nowSec);
  let store: DetailStore = { v: 1, items: {} };
  try { const p = o.current ? JSON.parse(o.current) as DetailStore : null; if (p?.items) store = p; } catch { /* 壊れていれば作り直す */ }
  const shown = shownAppids(o.tiersJson);
  // 表紙の置き場所（h）をまだ持たない物も、古い物の後に 1 回ずつ取り直す（h が付けば次からは対象外）
  const noHeader = shown.filter((id) => { const g = store.items[id]; return g && !g.x && g.h === undefined; });
  // コントローラーの対応（pad）をまだ持たない物も同じく 1 回ずつ（12/21 に足した。全部に付けば対象外）
  const noPad = shown.filter((id) => { const g = store.items[id]; return g && !g.x && g.pad === undefined; });
  // 遊んだ時間（pt）をまだ持たない物も同じく 1 回ずつ（12/21 に足した）
  const noPt = shown.filter((id) => { const g = store.items[id]; return g && !g.x && g.pt === undefined; });
  const due = [...new Set([...dueAppids(shown, store, day), ...noHeader, ...noPad, ...noPt])];
  let fetched = 0, missing = 0, failed = 0;
  let stopped: string | undefined;
  for (const id of due.slice(0, o.perRun)) {
    if (Date.now() > o.deadline) { stopped = 'deadline'; break; }
    if (fetched + failed) await wait(o.gapMs);
    try {
      const g = parseDetail(await o.fetchJson(detailUrl(id)), id, day);
      // 遊んだ時間：説明と同じ間隔で取り直す（返らない品は取らない）
      if (!g.x) { await wait(o.gapMs); Object.assign(g, parsePlaytime(await o.fetchJson(playtimeUrl(id)))); }
      store.items[id] = g;
      fetched++;
      if (g.x) missing++;
    } catch (e) {
      failed++;
      stopped = String((e as Error)?.message ?? e).slice(0, 80);
      break;
    }
  }
  const pruned = prune(store, shown, day);
  const have = shown.filter((id) => store.items[id] && !store.items[id].x).length;
  const r = { shown: shown.length, have, due: due.length, fetched, missing, failed, pruned, ...(stopped ? { stopped } : {}) };
  if (!fetched && !pruned) return r;
  const v = JSON.stringify(store);
  if (v !== o.current) await o.put(v);
  return { ...r, bytes: v.length };
}
