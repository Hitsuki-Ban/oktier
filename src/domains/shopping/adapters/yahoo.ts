// Yahoo!ショッピング 商品検索 API v3
// Client ID は URL に入れず、User-Agent ヘッダ（"Yahoo AppID: <id>"）で渡す。
import { ApiError, getJson, int, SkipError, sleep, toUnix } from '../../../lib/http';
import { NO_BRAND } from '../../../ai';
import type { Detail, DetailKey } from '../../../engine/types';
import { usage } from '../usage';
import type { Offer, ShopAdapter } from './types';

export interface YahooConfig { clientId: string; searchUrl: string; shippingEstimate: number }

export interface YahooHit {
  name?: string;
  description?: string;
  headLine?: string;
  url?: string;
  inStock?: boolean;
  code?: string;
  condition?: string;
  janCode?: string;
  image?: { small?: string; medium?: string };
  exImage?: { url?: string };
  review?: { rate?: number; count?: number };
  price?: number;
  priceLabel?: {
    defaultPrice?: number;
    discountedPrice?: number | null;
    fixedPrice?: number | null;
    premiumPrice?: number | null;
    periodStart?: number | string | null;
    periodEnd?: number | string | null;
  };
  point?: Record<string, unknown>;
  shipping?: { code?: number | string; name?: string };
  genreCategory?: { id?: number | string; name?: string; depth?: number };
  brand?: { id?: number | string; name?: string };
  parentGenreCategories?: { id?: number | string; name?: string; depth?: number }[];
}

/**
 * 通常会員が受け取れるポイント（円）。
 * 2025 年 2 月の PayPay ポイント移行で旧フィールド（amount など）が 0 固定になり、
 * 期間限定ポイントの新フィールド（lyLimited〜）に置き換わった。
 * 新フィールドがあればそちらを使い、プレミアム会員向けの値は数えない。
 */
export function yahooPoints(point: Record<string, unknown> | undefined): number {
  if (!point) return 0;
  const isPremium = (k: string) => /premium/i.test(k);
  const amountKeys = Object.keys(point).filter((k) => /amount$/i.test(k) && !isPremium(k));
  const ly = amountKeys.filter((k) => /^lyLimited/i.test(k));
  const keys = ly.length ? ly : amountKeys;
  return keys.reduce((s, k) => s + (int(point[k]) ?? 0), 0);
}

const text = (s: string | undefined, n: number) => (s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** Yahoo! の出品から、AI 補足に渡す事実を取る（ブランド、ジャンルの階層、見出しと説明は 800 字まで） */
export function yahooDetail(h: YahooHit): Detail | undefined {
  const d: Detail = {};
  const put = (k: DetailKey, v: string) => { if (v) d[k] = { v, src: 'Yahoo!' }; };
  put('brand', NO_BRAND.test(text(h.brand?.name, 60)) ? '' : text(h.brand?.name, 60));
  const path = [...(h.parentGenreCategories ?? [])].sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0)).map((g) => text(g.name, 40));
  if (h.genreCategory?.name) path.push(text(h.genreCategory.name, 40));
  put('category', path.filter(Boolean).join(' > ').slice(0, 160));
  put('desc', text([h.headLine, h.description].filter(Boolean).join(' / '), 800));
  return Object.keys(d).length ? d : undefined;
}

export function parseYahooHit(h: YahooHit, shippingEstimate: number): Offer | null {
  const price = int(h.price);
  if (!price || !h.name || !h.url) return null;
  if (h.condition && h.condition !== 'new') return null;
  if (h.inStock === false) return null;
  const pl = h.priceLabel ?? {};
  const shipCode = String(h.shipping?.code ?? '');
  // code 2 = 送料無料。それ以外（条件付き無料・設定なし）は見込み送料を足す
  const shipFree = shipCode === '2';
  const ps = toUnix(pl.periodStart);
  const pe = toUnix(pl.periodEnd);
  const leaf = h.genreCategory;
  return {
    shop: 'y',
    title: h.name,
    url: h.url,
    price,
    points: yahooPoints(h.point),
    ship: shipFree ? 0 : shippingEstimate,
    shipKnown: shipFree,
    listPrice: int(pl.fixedPrice) || undefined,
    regularPrice: pl.discountedPrice ? int(pl.defaultPrice) : undefined,
    rating: h.review?.rate || undefined,
    reviews: h.review?.count,
    jan: h.janCode && /^\d{8,14}$/.test(h.janCode) ? h.janCode : undefined,
    image: h.exImage?.url || h.image?.medium,
    genreId: leaf?.id !== undefined ? String(leaf.id) : undefined,
    genreName: leaf?.name,
    rootGenreName: (h.parentGenreCategories ?? []).find((g) => g.depth === 1)?.name?.split(/[、・,]/)[0],
    description: (h.headLine || h.description || '').replace(/<[^>]+>/g, '').slice(0, 400),
    detail: yahooDetail(h),
    period: pl.discountedPrice && ps && pe ? { start: ps, end: pe } : undefined
  };
}

export const YAHOO_GAP_MS = 1000;
/** 429 のあと、試し直す前に待つ時間 */
export const YAHOO_BACKOFF_MS = [5_000, 20_000, 60_000];

export class YahooAdapter implements ShopAdapter {
  key = 'y' as const;
  name = 'Yahoo!ショッピング';
  constructor(private c: YahooConfig) {}

  private async call(params: Record<string, string>): Promise<Offer[]> {
    // 429（AppID の呼び出し回数の上限）は、待つ時間を伸ばして 3 回まで試し直す。それでも 429 なら、この回は Yahoo! を呼ばない
    const u = usage.yahoo;
    if (u.stopped) throw new SkipError('Yahoo!（429 のため、この回は停止中）');
    if (u.calls >= u.max) throw new SkipError(`Yahoo!（この回の上限 ${u.max} 回に達した）`);
    const q = new URLSearchParams({ condition: 'new', in_stock: 'true', ...params });
    for (let attempt = 0; ; attempt++) {
      // 1 秒に 1 回まで（前の呼び出しが終わってから 1 秒あける。ジョブをまたいでも守る）
      const wait = u.last + YAHOO_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      u.calls++;
      try {
        const data = await getJson<{ hits?: YahooHit[] }>('Yahoo!', `${this.c.searchUrl}?${q}`, {
          headers: { 'User-Agent': `Yahoo AppID: ${this.c.clientId}` }
        }, { retries: 2, retry429: false });
        return (data.hits ?? []).map((h) => parseYahooHit(h, this.c.shippingEstimate)).filter((o): o is Offer => !!o);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 429)) throw e;
        u.n429++;
        if (attempt >= YAHOO_BACKOFF_MS.length) { u.stopped = true; throw e; }
        u.backoffs++;
        u.last = Date.now();
        await sleep(YAHOO_BACKOFF_MS[attempt]);
      } finally {
        u.last = Date.now();
      }
    }
  }

  offersByJan(jan: string): Promise<Offer[]> {
    return this.call({ jan_code: jan, results: '20', sort: '+price' }); // 同じ JAN の安い順 20 件で足りる（応答を小さくして CPU を節約）
  }

  /** 探索用：言葉で検索し、レビュー件数の多い順（人気の目安）に返す */
  popular(query: string, limit = 30): Promise<Offer[]> {
    return this.call({ query, results: String(Math.min(50, limit)), sort: '-review_count' });
  }

  search(query: string, limit = 20): Promise<Offer[]> {
    return this.call({ query, results: String(Math.min(50, limit)), sort: '-score' });
  }
}
