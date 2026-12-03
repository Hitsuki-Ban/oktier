// Keepa（Amazon.co.jp の現在価格と過去の価格履歴）。KEEPA_API_KEY が入ったときだけ有効。
// 1 商品 1 回の /product 呼び出しで、現在価格・参考価格・過去 120 日の履歴をまとめて取る（基本 1 トークン）。
// トークンが足りないときは呼ばずに空を返し、Yahoo!（・楽天）だけで続ける。
// 注意：実キーでの動作確認はまだ。最初に動かすとき応答の形（csv の並び、円単位の価格）を確かめること。
import { ApiError, getJson } from '../../../lib/http';
import type { Offer, ShopAdapter } from './types';

const DOMAIN_JP = 5;
const HISTORY_DAYS = 120;
// Keepa の時刻は 2011-01-01 からの分
const keepaMinToUnix = (m: number) => (m + 21564000) * 60;
const DAY = 86400;
const JST = 9 * 3600;

interface KeepaProduct {
  asin?: string;
  title?: string;
  csv?: (number[] | null)[];   // 0: Amazon 本体, 1: マーケットプレイス新品, 4: 参考価格（円）
  stats?: { current?: number[] };
}
interface KeepaResp { products?: KeepaProduct[]; tokensLeft?: number; refillIn?: number; refillRate?: number }

function lastValue(series: number[] | null | undefined): number | undefined {
  if (!series || series.length < 2) return undefined;
  const v = series[series.length - 1];
  return v > 0 ? v : undefined;
}

/** Amazon 本体（無ければマーケットプレイス新品）の価格の変化点。-1（在庫なし）は除く */
export function parseKeepaHistory(p: KeepaProduct): { t: number; price: number }[] {
  const s = p.csv?.[0] ?? p.csv?.[1];
  if (!s) return [];
  const out: { t: number; price: number }[] = [];
  for (let i = 0; i + 1 < s.length; i += 2) if (s[i + 1] > 0) out.push({ t: keepaMinToUnix(s[i]), price: s[i + 1] });
  return out;
}

/**
 * 日ごとの価格（JST の日の始まりの UNIX 秒, 円）。Amazon 本体とマーケットプレイス新品のうち、その日の終わりに安かった方。
 * 価格の変化点しか来ないので、変化が無い日は直前の値を引き継ぐ。今日の分は含めない（今日は現在価格で入る）。
 */
export function keepaDaily(p: KeepaProduct, now: number, days = HISTORY_DAYS): [number, number][] {
  const today = Math.floor((now + JST) / DAY);
  const series = [p.csv?.[0], p.csv?.[1]].filter((s): s is number[] => !!s && s.length >= 2);
  if (!series.length) return [];
  const out: [number, number][] = [];
  const idx = series.map(() => 0);
  const cur = series.map(() => -1);
  for (let d = today - days; d < today; d++) {
    const end = (d + 1) * DAY - JST;
    series.forEach((s, k) => {
      while (idx[k] + 1 < s.length && keepaMinToUnix(s[idx[k]]) < end) { cur[k] = s[idx[k] + 1]; idx[k] += 2; }
    });
    const vals = cur.filter((v) => v > 0);
    if (vals.length) out.push([d * DAY - JST, Math.min(...vals)]);
  }
  return out;
}

/** トークンの残りを覚えておく場所（D1 など）。無ければ毎回呼ぶ */
export interface TokenStore { get(): Promise<string | null>; set(v: string): Promise<void> }

/** Amazon に無かった JAN を覚えておく場所（見つからなくても 1 トークンかかるので、しばらく呼ばない） */
export interface MissStore { checkedAt(jan: string): Promise<number | null>; add(jan: string, at: number): Promise<void> }
export const MISS_DAYS = 7;

interface Bucket { left: number; rate: number; at: number }

export class KeepaAdapter implements ShopAdapter {
  key = 'a' as const;
  name = 'Amazon';
  constructor(
    private apiKey: string,
    private store?: TokenStore,
    private reserve = 5,
    private url = 'https://api.keepa.com/product',
    private misses?: MissStore,
    private missDays = MISS_DAYS
  ) {}

  /** いま使えそうなトークン数（前回の応答の残り＋その後の補充分）。分からなければ Infinity */
  async available(now = Date.now()): Promise<number> {
    const raw = await this.store?.get();
    if (!raw) return Infinity;
    try {
      const b = JSON.parse(raw) as Bucket;
      return b.left + (b.rate * (now - b.at)) / 60000;
    } catch { return Infinity; }
  }

  private async remember(b: Bucket) {
    await this.store?.set(JSON.stringify(b)).catch(() => undefined);
  }

  private async product(jan: string): Promise<KeepaProduct | undefined> {
    const missed = await this.misses?.checkedAt(jan).catch(() => null);
    if (missed && missed > Date.now() / 1000 - this.missDays * 86400) return undefined; // 最近 Amazon に無かった
    if ((await this.available()) < this.reserve) return undefined; // トークン切れ：今回は Amazon を飛ばす
    const q = new URLSearchParams({ key: this.apiKey, domain: String(DOMAIN_JP), code: jan, stats: '90', history: '1', days: String(HISTORY_DAYS) });
    let data: KeepaResp;
    try {
      data = await getJson<KeepaResp>('Keepa', `${this.url}?${q}`, {}, { retries: 0, timeoutMs: 15000 });
    } catch (e) {
      // 429 = トークン不足。補充されるまで（約 1 分）呼ばない
      if (e instanceof ApiError && e.status === 429) await this.remember({ left: 0, rate: 0, at: Date.now() + 60000 });
      throw e;
    }
    if (typeof data.tokensLeft === 'number') await this.remember({ left: data.tokensLeft, rate: data.refillRate ?? 0, at: Date.now() });
    const p = data.products?.[0];
    if (!p?.asin) await this.misses?.add(jan, Math.floor(Date.now() / 1000)).catch(() => undefined);
    return p;
  }

  async offersByJan(jan: string): Promise<Offer[]> {
    const p = await this.product(jan);
    if (!p?.asin) return [];
    const past = keepaDaily(p, Math.floor(Date.now() / 1000));
    const price = p.stats?.current?.[0] && p.stats.current[0] > 0 ? p.stats.current[0] : lastValue(p.csv?.[0]) ?? lastValue(p.csv?.[1]);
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
      jan,
      past
    }];
  }
}
