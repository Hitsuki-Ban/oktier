// Yahoo!ショッピング 商品検索 API v3
// Client ID は URL に入れず、User-Agent ヘッダ（"Yahoo AppID: <id>"）で渡す。
import { ApiError, getJson, int, SkipError, sleep, toUnix } from '../../../lib/http';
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
    period: pl.discountedPrice && ps && pe ? { start: ps, end: pe } : undefined
  };
}

export class YahooAdapter implements ShopAdapter {
  key = 'y' as const;
  name = 'Yahoo!ショッピング';
  private last = 0;
  constructor(private c: YahooConfig) {}

  private async call(params: Record<string, string>): Promise<Offer[]> {
    // 429（AppID の呼び出し回数の上限）が一度出たら、この回は Yahoo! を呼ばない。1 回の呼び出し数にも上限を置く
    const u = usage.yahoo;
    if (u.stopped) throw new SkipError('Yahoo!（429 のため、この回は停止中）');
    if (u.calls >= u.max) throw new SkipError(`Yahoo!（この回の上限 ${u.max} 回に達した）`);
    const q = new URLSearchParams({ condition: 'new', in_stock: 'true', ...params });
    // 連続で叩くと失敗する（実キーの確認で、間を空けない価格取得が続けて失敗した）。1 回ごとに 1 秒あける
    const wait = this.last + 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    let data: { hits?: YahooHit[] };
    u.calls++;
    try {
      data = await getJson<{ hits?: YahooHit[] }>('Yahoo!', `${this.c.searchUrl}?${q}`, {
        headers: { 'User-Agent': `Yahoo AppID: ${this.c.clientId}` }
      }, { retries: 2, retry429: false });
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) { u.n429++; u.stopped = true; }
      throw e;
    } finally {
      this.last = Date.now();
    }
    return (data.hits ?? []).map((h) => parseYahooHit(h, this.c.shippingEstimate)).filter((o): o is Offer => !!o);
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
