// ゲームセールのドメイン（Steam だけ。日本のストア：cc=JP・日本円・日本語）。エンジンの Domain を実装する。
// 候補：セール中（スペシャル）を全ページなめ、レビュー minReviews 件以上を、レビュー数の多い順に maxGames 本。
// 価格・評価：候補をなめたときの検索の行（円の値段・定価・割引率・好評率・レビュー数）をそのまま使う。
// 検索に出てこなかった品（セールが終わった品など）だけ、appdetails（price_overview）と GetAppReviews（query_summary）で取る。
import { ApiError, getJson, SkipError, sleep } from '../../lib/http';
import type { Candidate, Collected, Domain, SellerBest } from '../../engine/types';
import { rankGames } from './scoring';
import { appdetailsUrl, parseSearchHtml, reviewsByPurchaseUrl, reviewsUrl, searchUrl, summaryOf, type PriceOverview, type ReviewsReply, type ReviewSummary, type SearchRow } from './api';
import { keyGapSignals, TRUST, trustTarget, type TrustMap } from './trust';

export interface SteamConfig {
  /** 候補にする本数（レビュー数の多い順） */
  maxGames?: number;
  /** 候補にするレビュー数の下限 */
  minReviews?: number;
  /** 検索をなめるページ数の上限（1 ページ 100 本） */
  maxPages?: number;
  /** Steam を続けて呼ぶときの間（ミリ秒）。appdetails の目安は 5 分 200 回 */
  gapMs?: number;
  /** 検索の行を使う時間（秒）。これより古ければ appdetails で取り直す */
  rowTtl?: number;
  /** 検索で 429 が返ったときに待つ時間（ミリ秒、待つたびに倍）と、待つ合計の上限 */
  backoffMs?: number;
  maxWaitMs?: number;
  /** 検索に出てこなかった品を個別に取る上限（1 回の巡回＝1 プロセスで）。超えた品は次の回に回す */
  fallbackPerRun?: number;
  /** レビューの付き方の確かめの結果を置く所（無ければ確かめない） */
  /** rank：確かめる順（appid → 小さいほど先。いま一覧で上の Tier の品を先に） */
  trustStore?: { load(): Promise<TrustMap>; save(m: TrustMap): Promise<void>; rank?(): Promise<Map<string, number>> };
  /** 1 回の巡回で新しく確かめる本数（1 本に Steam を 2 回呼ぶ） */
  trustPerRun?: number;
  log?: (s: string) => void;
}

/**
 * この回（プロセス）に検索で見た行（appid → 行と見た時刻）。ジョブごとに Domain を作り直すので、ドメインの外に置く
 * （探索のジョブで入れ、そのあとの取り直しのジョブで使う）
 */
const rows = new Map<number, SearchRow & { at: number }>();
let fallbackUsed = 0;
/** この回の検索（全ページ）。取り直しのジョブが探索より先に来ても、1 回だけなめて共有する */
let scanning: Promise<SearchRow[]> | undefined;
let scanAt = 0;
/** この回の検索を最後のページまでなめられたか（429 で諦めた回は false） */
let scanComplete = false;
/** 個別取得で呼びすぎ（JSON でない応答）が出たら、この回は個別取得をやめる */
let throttled = false;
/** レビューの付き方の確かめで 429 が 2 度続いたら、この回はもう確かめない（価格の取り直しは止めない） */
let trustBlocked = false;
let trustWaited = false;
/** Steam を最後に呼んだ時刻（Domain を作り直しても間を空ける） */
let lastCall = 0;
/** レビューの付き方の確かめ（この回に読んだ結果と、新しく確かめた本数） */
let trustMap: TrustMap | undefined;
let trustLoading: Promise<TrustMap> | undefined;
let trustDirty = false;
let trustQueueRun = false;
/**
 * 評価数を、画面に出す細かさに丸める（毎時の小さな増え方で D1 の行を書き直さない）。
 * 100 未満はそのまま、100〜999 は 10 単位、1000 以上は上 2 桁
 */
export function roundReviews(n: number | undefined): number | undefined {
  if (n === undefined || n < 100) return n;
  if (n < 1000) return Math.round(n / 10) * 10;
  const unit = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / unit) * unit;
}
/** テスト用：覚えた行と個別取得の回数を消す */
export function resetSteamCache() { rows.clear(); fallbackUsed = 0; lastCall = 0; scanning = undefined; scanAt = 0; throttled = false; scanComplete = false; trustMap = undefined; trustLoading = undefined; trustDirty = false; trustQueueRun = false; trustBlocked = false; trustWaited = false; }

export const STEAM_GENRE = 'specials';
const JST = 9 * 3600;

/** 日本時間のその日の 0 時（UNIX 秒） */
export const jstDayStart = (sec: number) => Math.floor((sec + JST) / 86400) * 86400 - JST;

export const appidOf = (key: string): number | undefined => { const m = key.match(/^steam:(\d+)$/); return m ? Number(m[1]) : undefined; };
export const storeUrl = (appid: number) => `https://store.steampowered.com/app/${appid}/`;

/** 検索の画像（カプセル）の URL から、同じ置き場所のヘッダー画像（460×215）の URL を作る */
export function headerOf(appid: number, capsule?: string): string {
  // 配信元のホスト（akamai・fastly・cloudflare など）は回ごとに変わるので、1 つに揃える（変わるたびに行を書き直さない）
  const m = capsule?.match(/^https:\/\/[^/]+(\/[^?]+\/)capsule_[^/?]+\.jpg/);
  return `https://shared.akamai.steamstatic.com${m ? m[1] : `/store_item_assets/steam/apps/${appid}/`}header.jpg`;
}

/** 「2026年9月21日」→ その日の 0 時（JST）の UNIX 秒。読めなければ undefined */
export function releasedAt(s: string | undefined): number | undefined {
  const m = s?.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000 - JST : undefined;
}

/** セールの名前（Valve の公式の名前に見えないよう、季節と「Steam のセール」だけにする） */
export function steamSaleName(_source: string | null, start: number): string {
  const mo = new Date((start + JST) * 1000).getUTCMonth() + 1;
  if (mo === 12 || mo === 1) return 'Steam 冬のセール';
  if (mo === 6 || mo === 7) return 'Steam 夏のセール';
  if (mo === 3) return 'Steam 春のセール';
  if (mo === 9 || mo === 10 || mo === 11) return 'Steam 秋のセール';
  return 'Steam のセール';
}

export const steamUsage = { search: 0, details: 0, reviews: 0, failed: 0, limited: 0, waitedSec: 0, pages: 0, deferred: 0, gone: 0, trust: 0, trustFlagged: 0, trustFailed: 0 };

export function createSteamDomain(c: SteamConfig = {}): Domain {
  const maxGames = c.maxGames ?? 3000;
  const minReviews = c.minReviews ?? 100;
  const maxPages = c.maxPages ?? 120;
  const gap = c.gapMs ?? 1500;
  const ttl = c.rowTtl ?? 2 * 3600;
  const pace = async () => { const w = lastCall + gap - Date.now(); if (w > 0) await sleep(w); lastCall = Date.now(); };
  const now = () => Math.floor(Date.now() / 1000);

  /**
   * スペシャルを全ページなめる。429（呼びすぎ）が返ったら待ってから同じページを取り直す（待つたびに倍、合計 maxWaitMs まで）。
   * 待ちきれなければ、そこまでに読めた行で続ける（なめた分を捨てない）
   */
  async function scan(): Promise<SearchRow[]> {
    const out: SearchRow[] = [];
    let complete = true;
    let wait = c.backoffMs ?? 60_000;
    let waited = 0;
    const maxWait = c.maxWaitMs ?? 15 * 60_000;
    for (let p = 0; p < maxPages; p++) {
      await pace();
      steamUsage.search++;
      let j: { total_count?: number; results_html?: string };
      try {
        j = await getJson<{ total_count?: number; results_html?: string }>('Steam', searchUrl(p * 100, 100), {}, { timeoutMs: 20000, retries: 1, retry429: false });
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 429)) throw e;
        steamUsage.limited++;
        if (waited + wait > maxWait) { complete = false; c.log?.(`Steam の検索：${p + 1} ページ目で 429。待ちの上限なので、読めた ${out.length} 行で続ける`); break; }
        c.log?.(`Steam の検索：${p + 1} ページ目で 429。${Math.round(wait / 1000)} 秒待つ`);
        await sleep(wait);
        waited += wait; steamUsage.waitedSec += Math.round(wait / 1000);
        wait *= 2;
        p--;
        continue;
      }
      steamUsage.pages++;
      const got = parseSearchHtml(j.results_html ?? '');
      out.push(...got);
      if (!got.length || (p + 1) * 100 >= (j.total_count ?? 0)) break;
      if (p === maxPages - 1) complete = false; // ページの上限で止めた
    }
    scanComplete = complete && out.length > 0;
    return out;
  }

  /** JSON で返らない（呼びすぎのときの HTML のエラーページなど）ときは、その品を飛ばして次の回に回す */
  async function steamJson<T>(url: string): Promise<T> {
    try {
      return await getJson<T>('Steam', url, {}, { timeoutMs: 15000, retries: 1, retry429: false });
    } catch (e) {
      if (e instanceof SyntaxError || (e instanceof ApiError && e.status === 429)) { steamUsage.limited++; throttled = true; throw new SkipError('Steam が JSON を返さない（呼びすぎ）ので次の回に回す'); }
      throw e;
    }
  }

  async function priceOf(appid: number): Promise<PriceOverview | undefined> {
    await pace();
    steamUsage.details++;
    const j = await steamJson<Record<string, { success: boolean; data?: { price_overview?: PriceOverview } | [] }>>(appdetailsUrl([appid]));
    const d = j[String(appid)]?.data;
    return d && !Array.isArray(d) ? d.price_overview : undefined;
  }

  async function reviewsOf(appid: number): Promise<ReviewSummary | undefined> {
    await pace();
    steamUsage.reviews++;
    return summaryOf(await steamJson<ReviewsReply>(reviewsUrl(appid)));
  }

  /**
   * 確かめ用の呼び出し。429 なら、この回で 1 度だけ待って（backoffMs）やり直す。
   * 待ったあとも 429 ならこの回はもう確かめない。価格の取り直し（throttled）には響かせない
   */
  async function trustJson(url: string): Promise<ReviewSummary | undefined> {
    for (;;) {
      await pace();
      try {
        return summaryOf(await getJson<ReviewsReply>('Steam', url, {}, { timeoutMs: 15000, retries: 1, retry429: false }));
      } catch (e) {
        if (!(e instanceof SyntaxError || (e instanceof ApiError && e.status === 429))) throw e;
        steamUsage.limited++;
        if (trustWaited) { trustBlocked = true; throw e; }
        trustWaited = true;
        const w = c.backoffMs ?? 60_000;
        c.log?.(`Steam のレビュー集計：${e instanceof SyntaxError ? 'JSON でない返事' : 'HTTP 429'}。${Math.round(w / 1000)} 秒待ってやり直す`);
        await sleep(w); steamUsage.waitedSec += Math.round(w / 1000);
      }
    }
  }

  async function loadTrust(): Promise<TrustMap | undefined> {
    const store = c.trustStore;
    if (!store) return undefined;
    if (!trustMap) {
      trustLoading ??= store.load().catch(() => ({}) as TrustMap);
      trustMap = await trustLoading;
    }
    return trustMap;
  }
  const dayNo = () => Math.floor((now() + JST) / 86400);

  /**
   * レビューの付き方の気になる点の数（0〜2）。ここでは Steam を呼ばない：確かめた結果を返し、まだ・古ければ
   * 「待ち」に積む（積んだ物は次の回の初め、検索をなめる前に確かめる。検索の直後はレビュー集計も 429 になりやすいため）
   */
  async function trustOf(appid: number): Promise<number> {
    const m = await loadTrust();
    if (!m) return 0;
    const prev = m[String(appid)];
    if (prev && !prev[2] && dayNo() - prev[1] < TRUST.recheckDays) return prev[0];
    if (!prev?.[2]) { m[String(appid)] = [prev?.[0] ?? 0, prev?.[1] ?? 0, 1]; trustDirty = true; await saveTrust(); }
    return prev?.[0] ?? 0;
  }

  /** 待ちに積んだ品を、この回の本数（trustPerRun）まで確かめる。検索をなめる前に 1 度だけ */
  async function runTrustQueue(): Promise<void> {
    const m = await loadTrust();
    if (!m) return;
    // 一覧で上の Tier の品から（S・A を公開前に確かめ終えるため）、同じ順なら前に確かめた日の古い順
    const rank = (await c.trustStore?.rank?.().catch(() => undefined)) ?? new Map<string, number>();
    const r = (k: string) => rank.get(k) ?? 9;
    const queued = Object.keys(m).filter((k) => m[k][2]).sort((a, b) => r(a) - r(b) || m[a][1] - m[b][1]);
    for (const k of queued.slice(0, c.trustPerRun ?? 40)) {
      if (trustBlocked) break;
      try {
        const steam = await trustJson(reviewsByPurchaseUrl(Number(k), 'steam'));
        const key = await trustJson(reviewsByPurchaseUrl(Number(k), 'non_steam_purchase'));
        steamUsage.trust++;
        const n = keyGapSignals(steam, key);
        if (n) steamUsage.trustFlagged++;
        m[k] = [n, dayNo()];
        trustDirty = true;
      } catch { steamUsage.trustFailed++; }
    }
    await saveTrust();
  }
  async function saveTrust(): Promise<void> {
    if (!trustDirty || !trustMap || !c.trustStore) return;
    trustDirty = false;
    await c.trustStore.save(trustMap).catch(() => { trustDirty = true; });
  }

  /** 検索を（この回でまだなら、または古ければ）なめて、セール中の全行を覚える */
  function ensureScan(): Promise<SearchRow[]> {
    if (!scanning || now() - scanAt > ttl) {
      scanAt = now();
      const at = scanAt;
      const first = !trustQueueRun;
      trustQueueRun = true;
      scanning = (first ? runTrustQueue().catch(() => {}) : Promise.resolve()).then(() => scan()).then((all) => {
        for (const r of all) if (r.final !== undefined) rows.set(r.appid, { ...r, at });
        return all;
      });
      scanning.catch(() => { scanning = undefined; });
    }
    return scanning;
  }

  return {
    id: 'steam',
    genres: [{ id: STEAM_GENRE, name: 'セール中', broad: true }],
    canDiscover: true,
    canCollect: true,
    scoring: { promo: false, quality: { priorMean: 75, priorWeight: 200, floor: 60, span: 35 }, rank: (items, cfg) => rankGames(items, cfg) },

    async discover(genreId: string): Promise<Candidate[]> {
      if (genreId !== STEAM_GENRE) return [];
      const all = await ensureScan();
      const seen = new Set<number>();
      const picked = all
        .filter((r) => (r.reviewN ?? 0) >= minReviews && r.final !== undefined && !seen.has(r.appid) && seen.add(r.appid))
        .sort((a, b) => (b.reviewN ?? 0) - (a.reviewN ?? 0))
        .slice(0, maxGames);
      return picked.map((r) => ({ code: `steam:${r.appid}`, title: r.name, price: r.final!, genreId: STEAM_GENRE }));
    },

    async resolve(cand: Candidate) {
      return appidOf(cand.code) ? { key: cand.code, title: cand.title } : undefined;
    },

    async collect(key: string): Promise<Collected> {
      const appid = appidOf(key);
      if (!appid) return { sellers: [], reviews: 0, periods: [] };
      // 取り直しが探索より先に来たときも、まず検索をなめる（全品を個別 API で取らない）
      if (!rows.has(appid) || now() - (rows.get(appid)?.at ?? 0) > ttl) await ensureScan().catch(() => []);
      let r = rows.get(appid);
      if (r && now() - r.at > ttl) r = undefined;
      let price: number | undefined, original: number | undefined, pct: number | undefined, n: number | undefined, title: string | undefined;
      if (r) {
        price = r.final; original = r.original ?? r.final; pct = r.reviewPct; n = r.reviewN; title = r.name;
      } else if (scanComplete) {
        // 検索を最後までなめて、セール中に無かった＝セールが終わった。一覧から外す（個別 API は呼ばない）
        steamUsage.gone++;
        return { sellers: [], reviews: 0, periods: [], gone: true };
      } else {
        // 検索に出てこなかった品（セールが終わったなど）：価格と評価を個別に取る（1 回の巡回で fallbackPerRun 本まで）
        if (throttled || fallbackUsed >= (c.fallbackPerRun ?? 150)) { steamUsage.deferred++; throw new SkipError('個別取得の上限なので次の回に回す'); }
        fallbackUsed++;
        try {
          const po = await priceOf(appid);
          if (po?.currency === 'JPY') { price = Math.round(po.final / 100); original = Math.round(po.initial / 100); }
          const q = await reviewsOf(appid);
          if (q?.total_reviews) { n = q.total_reviews; pct = Math.round(((q.total_positive ?? 0) / q.total_reviews) * 100); }
        } catch (e) { if (!(e instanceof SkipError)) steamUsage.failed++; throw e; }
      }
      const discount = original && price && price < original ? Math.round((1 - price / original) * 100) : 0;
      const trust = price && trustTarget({ rating: pct, reviews: n, discount }) ? await trustOf(appid) : 0;
      n = roundReviews(n);
      if (!price) return { sellers: [], reviews: n ?? 0, periods: [] };
      const seller: SellerBest = {
        seller: 'steam', label: 'Steam', price, points: 0, ship: 0, shipKnown: true, url: storeUrl(appid),
        listPrice: original, regularPrice: original, rating: pct, reviews: n, offersN: 1,
        // 見た時刻は、毎時変わるとカードの行を毎回書き直すことになるので、日本時間の日の始まりに丸める（Steam の出品は古さで外さない）。
        // 履歴（hist）・offers_daily の日の変わり目（日本時間の 0 時）とそろえて、全品の書き直しを 1 日 1 回にする（UTC で丸めると 2 回になる）
        at: jstDayStart(r?.at ?? now())
      };
      return {
        sellers: [seller],
        regular: original,
        listPrice: original,
        rating: pct,
        reviews: n ?? 0,
        title,
        // 検索に出ず個別 API で取った回（r が無い）は画像を返さない（前の画像を保つ。毎回書き直さない）
        image: r ? headerOf(appid, r.img) : undefined,
        rootGenre: 'ゲーム',
        released: releasedAt(r?.released),
        game: { tags: r?.tags, reviewWord: r?.reviewDesc, trust },
        periods: []
      };
    },

    saleName: steamSaleName,
    offersDaily: 'changes',
    usage: () => ({ steam: { ...steamUsage } })
  };
}
