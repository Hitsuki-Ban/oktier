// 楽天市場（2026 年の新方式：openapi.rakuten.co.jp、applicationId＋accessKey、Referer チェックあり）
import { getJson, int, toUnix } from '../../../lib/http';
import type { Offer, RankedItem, ShopAdapter } from './types';

export interface RakutenConfig {
  appId: string;
  accessKey: string;
  searchUrl: string;
  rankingUrl: string;
  siteUrl: string;
  shippingEstimate: number;
}

// formatVersion=2 の 1 商品（必要な所だけ）
export interface RakutenItem {
  itemName?: string;
  itemCode?: string;
  itemPrice?: number | string;
  itemUrl?: string;
  affiliateUrl?: string;
  itemCaption?: string;
  pointRate?: number | string;
  pointRateStartTime?: string;
  pointRateEndTime?: string;
  postageFlag?: number | string;   // 0 = 送料込み, 1 = 送料別
  reviewAverage?: number | string;
  reviewCount?: number | string;
  genreId?: number | string;
  rank?: number | string;
  availability?: number | string;
  mediumImageUrls?: (string | { imageUrl?: string })[];
  startTime?: string;
  endTime?: string;
}

export function parseRakutenItem(it: RakutenItem, shippingEstimate: number): Offer | null {
  const price = int(it.itemPrice);
  if (!price || !it.itemName || !it.itemUrl) return null;
  const rate = int(it.pointRate) ?? 1;
  const shipIncluded = String(it.postageFlag ?? '0') === '0';
  const img = it.mediumImageUrls?.[0];
  const image = typeof img === 'string' ? img : img?.imageUrl;
  // ポイント倍率に期間が付いていれば、それをセール期間の手がかりにする
  const ps = toUnix(it.pointRateStartTime);
  const pe = toUnix(it.pointRateEndTime);
  const ss = toUnix(it.startTime);
  const se = toUnix(it.endTime);
  const period = rate >= 2 && ps && pe ? { start: ps, end: pe } : ss && se ? { start: ss, end: se } : undefined;
  // 通常ポイントは本体価格（税抜相当）の 1%。ここでは税込価格 × 倍率% で近似する。
  const points = Math.floor((price * rate) / 100);
  return {
    shop: 'r',
    title: it.itemName,
    url: it.affiliateUrl || it.itemUrl,
    price,
    points,
    ship: shipIncluded ? 0 : shippingEstimate,
    shipKnown: shipIncluded,
    rating: Number(it.reviewAverage) || undefined,
    reviews: int(it.reviewCount),
    image: image?.replace(/\?_ex=\d+x\d+/, '?_ex=300x300'),
    genreId: it.genreId !== undefined ? String(it.genreId) : undefined,
    description: it.itemCaption?.slice(0, 400),
    period
  };
}

type Resp = { Items?: (RakutenItem | { Item: RakutenItem })[]; error?: string; error_description?: string };
const unwrap = (x: RakutenItem | { Item: RakutenItem }): RakutenItem => ('Item' in x ? x.Item : x);

export class RakutenAdapter implements ShopAdapter {
  key = 'r' as const;
  name = '楽天市場';
  constructor(private c: RakutenConfig) {}

  private async call(base: string, params: Record<string, string>): Promise<RakutenItem[]> {
    const q = new URLSearchParams({
      applicationId: this.c.appId,
      accessKey: this.c.accessKey,
      format: 'json',
      formatVersion: '2',
      ...params
    });
    const data = await getJson<Resp>('楽天', `${base}?${q}`, {
      headers: { Referer: this.c.siteUrl, Origin: new URL(this.c.siteUrl).origin }
    });
    return (data.Items ?? []).map(unwrap);
  }

  async search(keyword: string, limit = 30): Promise<Offer[]> {
    const items = await this.call(this.c.searchUrl, {
      keyword,
      hits: String(Math.min(30, limit)),
      availability: '1',
      sort: '+itemPrice'
    });
    return items.map((i) => parseRakutenItem(i, this.c.shippingEstimate)).filter((o): o is Offer => !!o);
  }

  // 楽天の商品データには JAN が無いので、JAN をキーワードにして出品を集める。
  // 価格順の上位には部品・中古などが混じるため、呼び出し側でタイトルの近さと価格の外れ値で絞る。
  async offersByJan(jan: string): Promise<Offer[]> {
    const offers = await this.search(jan, 30);
    return offers.map((o) => ({ ...o, jan }));
  }

  async ranking(genreId: string): Promise<RankedItem[]> {
    const params: Record<string, string> = {};
    if (genreId && genreId !== '0') params.genreId = genreId;
    const items = await this.call(this.c.rankingUrl, params);
    const out: RankedItem[] = [];
    for (const it of items) {
      const offer = parseRakutenItem(it, this.c.shippingEstimate);
      if (!offer || !it.itemCode) continue;
      out.push({ shop: 'r', itemCode: it.itemCode, rank: int(it.rank) ?? out.length + 1, title: offer.title, genreId, offer });
    }
    return out;
  }
}
