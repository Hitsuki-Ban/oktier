// Keepa（Amazon.co.jp の価格履歴）。KEEPA_API_KEY が入るまでは adapters/index.ts で無効。
// 注意：まだ実キーで動作確認していない。接続するときに応答の形を確かめること。
import { getJson } from '../../../lib/http';
import type { Offer, PricePoint, ShopAdapter } from './types';

const DOMAIN_JP = 5;
// Keepa の時刻は 2011-01-01 からの分
const keepaMinToUnix = (m: number) => (m + 21564000) * 60;

interface KeepaProduct {
  asin?: string;
  title?: string;
  csv?: (number[] | null)[];   // 0: Amazon 本体, 1: マーケットプレイス新品, 4: 参考価格
  stats?: { current?: number[] };
}

function lastValue(series: number[] | null | undefined): number | undefined {
  if (!series || series.length < 2) return undefined;
  const v = series[series.length - 1];
  return v > 0 ? v : undefined;
}

export function parseKeepaHistory(p: KeepaProduct): PricePoint[] {
  const s = p.csv?.[0] ?? p.csv?.[1];
  if (!s) return [];
  const out: PricePoint[] = [];
  for (let i = 0; i + 1 < s.length; i += 2) if (s[i + 1] > 0) out.push({ t: keepaMinToUnix(s[i]), price: s[i + 1] });
  return out;
}

export class KeepaAdapter implements ShopAdapter {
  key = 'a' as const;
  name = 'Amazon';
  constructor(private apiKey: string) {}

  private async product(jan: string): Promise<KeepaProduct | undefined> {
    const q = new URLSearchParams({ key: this.apiKey, domain: String(DOMAIN_JP), code: jan, stats: '180', history: '1' });
    const data = await getJson<{ products?: KeepaProduct[] }>('Keepa', `https://api.keepa.com/product?${q}`);
    return data.products?.[0];
  }

  async offersByJan(jan: string): Promise<Offer[]> {
    const p = await this.product(jan);
    if (!p?.asin) return [];
    const price = p.stats?.current?.[0] && p.stats.current[0] > 0 ? p.stats.current[0] : lastValue(p.csv?.[1]);
    if (!price) return [];
    return [{
      shop: 'a',
      title: p.title ?? '',
      url: `https://www.amazon.co.jp/dp/${p.asin}`,
      price,
      points: 0,
      ship: 0,
      shipKnown: true,
      listPrice: lastValue(p.csv?.[4]),
      jan
    }];
  }

  async history(jan: string): Promise<PricePoint[]> {
    const p = await this.product(jan);
    return p ? parseKeepaHistory(p) : [];
  }
}
