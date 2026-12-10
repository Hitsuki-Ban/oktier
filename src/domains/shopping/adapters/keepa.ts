// Keepa（Amazon.co.jp の現在価格と過去の価格履歴）。KEEPA_API_KEY が入ったときだけ有効。
// 1 商品 1 回の /product 呼び出しで、現在価格・参考価格・全期間の価格履歴をまとめて取る（基本 1 トークン。days を付けても付けなくても同じ）。
// 採点に使う過去の価格は今まで通り直近 120 日（keepaDaily）。全期間からは長期の要約（keepaLong：1 年の最安など、表示だけ）を作る。
// トークンが足りないときは呼ばずに空を返し、Yahoo!（・楽天）だけで続ける。
// 注意：実キーでの動作確認はまだ。最初に動かすとき応答の形（csv の並び、円単位の価格）を確かめること。
import { ApiError, getJson } from '../../../lib/http';
import { NO_BRAND } from '../../../ai';
import type { Detail, DetailKey } from '../../../engine/types';
import { usage } from '../usage';
import { PAST, type AmzStats, type Offer, type PastDay, type ShopAdapter } from './types';

const DOMAIN_JP = 5;
const HISTORY_DAYS = 120;
// Keepa の時刻は 2011-01-01 からの分
const keepaMinToUnix = (m: number) => (m + 21564000) * 60;
const DAY = 86400;
const JST = 9 * 3600;

interface KeepaProduct {
  asin?: string;
  title?: string;
  csv?: (number[] | null)[];   // 0: Amazon 本体, 1: マーケットプレイス新品, 4: 参考価格（円）, 11: 新品の出品者数
  stats?: { current?: number[]; salesRankDrops30?: number; salesRankDrops90?: number; salesRankDrops180?: number };
  eanList?: string[];
  imagesCSV?: string;           // 画像のファイル名（カンマ区切り）
  // 商品の事実（/product に最初から入っている。トークンは増えない）
  brand?: string;
  manufacturer?: string;
  model?: string;
  partNumber?: string;
  productGroup?: string;
  categoryTree?: { catId?: number; name?: string }[];
  features?: string[];
  description?: string;
  color?: string;
  size?: string;
  images?: { l?: string; m?: string }[];
  /** 入数（まとめ売り・ケースのとき 2 以上） */
  numberOfItems?: number;
  packageQuantity?: number;
  /** Keepa がこの商品の情報を最後に更新した時刻（Keepa の分） */
  lastUpdate?: number;
  /** サイズ・色違いの親（無ければ単品） */
  parentAsin?: string;
  /** サイズ・色違いの子の一覧（attributes は「サイズ: 25.5 cm」「カラー: ブラック」など） */
  variations?: { asin?: string; attributes?: { dimension?: string; value?: string }[] }[];
}

/** サイズ・色違いの 1 つ（価格は新品の今の最安。Amazon 本体と出品者の安い方。売っていなければ 0） */
export interface VarPrice { asin: string; price: number; attrs: string }
/** サイズ・色違いの子 */
export interface VarKid { asin: string; attrs: { dimension: string; value: string }[] }
const nowPrice = (p: KeepaProduct) => Math.min(...[p.stats?.current?.[0], p.stats?.current?.[1]].map((x) => (x && x > 0 ? x : Infinity)));
export const attrText = (a: VarKid['attrs']) => a.map((x) => `${x.dimension}: ${x.value}`).join(' / ');

const clean = (s: string | undefined, n: number) => (s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** Keepa の商品から、AI 補足に渡す事実を取る（特徴は 5 つ・約 600 字まで、説明は約 600 字まで） */
export function keepaDetail(p: KeepaProduct): Detail | undefined {
  const d: Detail = {};
  const put = (k: DetailKey, v: string) => { if (v) d[k] = { v, src: 'Amazon' }; };
  put('brand', NO_BRAND.test(clean(p.brand, 60)) ? '' : clean(p.brand, 60));
  put('maker', clean(p.manufacturer, 60));
  put('model', clean(p.model, 40));
  put('part', clean(p.partNumber, 40));
  put('group', clean(p.productGroup, 40));
  put('category', (p.categoryTree ?? []).map((c) => clean(c.name, 40)).filter(Boolean).join(' > ').slice(0, 160));
  put('features', (p.features ?? []).slice(0, 5).map((f) => clean(f, 200)).filter(Boolean).join(' / ').slice(0, 600));
  put('desc', clean(p.description, 600));
  put('color', clean(p.color, 40));
  put('size', clean(p.size, 40));
  return Object.keys(d).length ? d : undefined;
}

/** Amazon の商品画像の URL（無ければ undefined） */
export function keepaImage(p: KeepaProduct): string | undefined {
  const name = p.images?.[0]?.l ?? p.images?.[0]?.m ?? p.imagesCSV?.split(',')[0];
  return name && /^[\w.+-]+$/.test(name) ? `https://m.media-amazon.com/images/I/${name}` : undefined;
}
interface KeepaResp { products?: KeepaProduct[]; tokensLeft?: number; tokensConsumed?: number; refillIn?: number; refillRate?: number }

/** Deals（最近値下がりした Amazon の商品）の 1 件。価格は円 */
export interface KeepaDeal { asin: string; title?: string; current?: number[]; deltaPercent?: number[][] }
interface DealResp extends KeepaResp { deals?: { dr?: KeepaDeal[] } }

/** Deals で取る条件：Amazon 本体の価格が、この 1 日で 20% 以上下がった、1,000〜200,000 円の、レビューのある商品 */
export const DEAL_QUERY = {
  page: 0,
  domainId: DOMAIN_JP,
  priceTypes: [0],
  dateRange: 0,
  deltaPercentRange: [20, 90],
  currentRange: [1000, 200000],
  isRangeEnabled: true,
  isFilterEnabled: true,
  hasReviews: true,
  filterErotic: true,
  sortType: 4
};

/** JAN らしい EAN（日本の 45・49 で始まる 13 桁を優先。無ければ 13 桁か 8 桁） */
export function pickEan(list: string[] | undefined): string | undefined {
  const ok = (list ?? []).filter((e) => /^(\d{13}|\d{8})$/.test(e));
  return ok.find((e) => /^4[59]/.test(e)) ?? ok[0];
}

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

/** 出品者価格を信用する幅：参考価格のこの倍まで（裏付け）、本体の直近の価格・参考価格のこの倍を超えたら使わない */
export const SELLER_OK_RATIO = 1.2;
export const SELLER_MAX_RATIO = 1.3;

/**
 * 日ごとの価格 [JST の日の始まりの UNIX 秒, 円, 出どころ（PAST）]。Amazon 本体（csv[0]）を主に使う。
 * 本体が在庫切れの日だけ、マーケットプレイス新品の最安（csv[1]）を弱い控えにする：
 *  - 本体の直近の価格・参考価格（低い方）の 1.3 倍を超えれば使わない（PAST.drop）
 *  - 参考価格の 1.2 倍以内か、出品者が複数（csv[11]）なら裏付けあり（PAST.sellerOk）
 *  - どちらも無ければ裏付けなし（PAST.sellerWeak：集約で Yahoo! の相場の 1.2 倍以内なら使う）
 * 価格の変化点しか来ないので、変化が無い日は直前の値を引き継ぐ。今日の分は含めない（今日は現在価格で入る）。
 */
export function keepaDaily(p: KeepaProduct, now: number, days = HISTORY_DAYS): PastDay[] {
  const today = Math.floor((now + JST) / DAY);
  const series = [0, 1, 4, 11].map((i) => p.csv?.[i]);
  if (!series[0]?.length && !series[1]?.length) return [];
  const out: PastDay[] = [];
  const idx = series.map(() => 0);
  const cur = series.map(() => -1);
  let lastOwn = 0;
  for (let d = today - days; d < today; d++) {
    const end = (d + 1) * DAY - JST;
    series.forEach((s, k) => {
      while (s && idx[k] + 1 < s.length && keepaMinToUnix(s[idx[k]]) < end) { cur[k] = s[idx[k] + 1]; idx[k] += 2; }
    });
    const [own, seller, list, sellers] = cur;
    const t = d * DAY - JST;
    if (own > 0) { out.push([t, own, PAST.own]); lastOwn = own; continue; }
    if (seller <= 0) continue;
    const refs = [lastOwn, list].filter((v) => v > 0);
    if (refs.length && seller > Math.min(...refs) * SELLER_MAX_RATIO) out.push([t, seller, PAST.drop]);
    else if ((list > 0 && seller <= list * SELLER_OK_RATIO) || sellers > 1) out.push([t, seller, PAST.sellerOk]);
    else out.push([t, seller, PAST.sellerWeak]);
  }
  return out;
}

/**
 * 長期の価格の要約（採点には使わない。カードの「1年の最安」と「1年で最安」の印）。日付は JST の yyyymmdd、月は yyyymm。
 * 日ごとの価格は keepaDaily と同じ作り方で、本体（csv[0]）を主に、出品者は裏付けのある日（sellerOk）だけ使う（drop・weak は除く）。
 * 取得時刻など毎回変わる値は入れない（内容が同じなら products の行を書き直さないため）
 */
export interface LongSummary {
  /** 直近 365 日（今日を除く）：最安・その日（最安が何日かあれば最後の日）・価格のあった日数・最安の 1.03 倍以内の日数・中央値 */
  y1?: { lo: number; d: number; n: number; near: number; med: number };
  /** 全期間：最安・その日・価格のあった最初の日 */
  all?: { lo: number; d: number; first: number };
  /** 月ごとの最安（m0 の月から順に。価格の無い月は 0）。最大 LONG_MONTHS か月 */
  m0?: number;
  m?: number[];
}
export const LONG_MONTHS = 60;
export const LONG_NEAR = 1.03;
const ymd = (day: number) => { const x = new Date(day * DAY * 1000); return x.getUTCFullYear() * 10000 + (x.getUTCMonth() + 1) * 100 + x.getUTCDate(); };

export function keepaLong(p: KeepaProduct, now: number): LongSummary | undefined {
  const today = Math.floor((now + JST) / DAY);
  // 履歴の最初の日（本体・出品者のどちらか早い方）から今日の前日まで
  const starts = [p.csv?.[0], p.csv?.[1]].filter((s): s is number[] => !!s && s.length >= 2).map((s) => Math.floor((keepaMinToUnix(s[0]) + JST) / DAY));
  if (!starts.length) return undefined;
  const span = today - Math.min(...starts);
  if (span <= 0) return undefined;
  const days = keepaDaily(p, now, span)
    .filter(([, v, src = PAST.own]) => v > 0 && (src === PAST.own || src === PAST.sellerOk))
    .map(([t, v]) => [Math.floor((t + JST) / DAY), v] as [number, number]);
  if (!days.length) return undefined;
  const lowOf = (xs: [number, number][]) => xs.reduce((b, x) => (x[1] <= b[1] ? x : b));
  const out: LongSummary = {};
  const y = days.filter(([d]) => d >= today - 365);
  if (y.length) {
    const [d, lo] = lowOf(y);
    const sorted = y.map(([, v]) => v).sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const med = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    out.y1 = { lo, d: ymd(d), n: y.length, near: y.filter(([, v]) => v <= lo * LONG_NEAR).length, med };
  }
  const [ad, alo] = lowOf(days);
  out.all = { lo: alo, d: ymd(ad), first: ymd(days[0][0]) };
  // 月ごとの最安：直近 LONG_MONTHS か月（今月を含む）。最初の価格のある月から
  const ym = (d: number) => Math.floor(ymd(d) / 100);
  const idx = (v: number) => Math.floor(v / 100) * 12 + (v % 100) - 1;
  const last = idx(ym(today - 1));
  const first = Math.max(idx(ym(days[0][0])), last - LONG_MONTHS + 1);
  const m = new Array<number>(last - first + 1).fill(0);
  for (const [d, v] of days) { const i = idx(ym(d)) - first; if (i >= 0 && (!m[i] || v < m[i])) m[i] = v; }
  out.m0 = Math.floor(first / 12) * 100 + (first % 12) + 1;
  out.m = m;
  return out;
}

/**
 * 売れた日：売れ筋順位（csv[3]）が前の値より良くなった日（JST の日の始まりの UNIX 秒、古い順）。直近 days 日、今日を除く。
 * 服・靴はサイズ違いで順位を共有するので「どれかのサイズが売れた日」。追加のトークンはかからない
 */
export function keepaSoldDays(p: KeepaProduct, now: number, days = HISTORY_DAYS): number[] {
  const s = p.csv?.[3];
  if (!s || s.length < 4) return [];
  const today = Math.floor((now + JST) / DAY);
  const out = new Set<number>();
  let prev = -1;
  for (let i = 0; i + 1 < s.length; i += 2) {
    const v = s[i + 1];
    if (v > 0 && prev > 0 && v < prev) {
      const d = Math.floor((keepaMinToUnix(s[i]) + JST) / DAY);
      if (d >= today - days && d < today) out.add(d * DAY - JST);
    }
    if (v > 0) prev = v;
  }
  return [...out].sort((a, b) => a - b);
}

/** 売れた形跡（売れ筋順位の下がった回数）とレビュー数（rating=1 のときだけ csv[17] が来る）。追加のトークンはかからない */
export function keepaEvidence(p: KeepaProduct): AmzStats {
  const s = p.stats ?? {};
  const n = (v: number | undefined) => (typeof v === 'number' && v >= 0 ? v : undefined);
  const rc = p.csv?.[17], rt = p.csv?.[16];
  const r = lastValue(rt);
  return {
    d30: n(s.salesRankDrops30), d90: n(s.salesRankDrops90), d180: n(s.salesRankDrops180),
    ...(rc?.length ? { rc: lastValue(rc) ?? 0 } : {}),
    // 評価は 10 倍の整数（45 = 4.5）
    ...(r ? { r: r / 10 } : {})
  };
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
    private missDays = MISS_DAYS,
    private dealUrl = url.replace(/\/product$/, '/deal')
  ) {}
  /** rating=1 を付けて、レビュー数（csv[17]）も取る。データが古い品で 1 トークン増えることがある */
  withRating = false;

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

  /** 1 回呼んで、使ったトークンと残りを覚える */
  private async call<T extends KeepaResp>(url: string, init: RequestInit = {}): Promise<T> {
    usage.keepa.calls++;
    let data: T;
    try {
      data = await getJson<T>('Keepa', url, init, { retries: 0, timeoutMs: 20000 });
    } catch (e) {
      // 429 = トークン不足。補充されるまで（約 1 分）呼ばない
      if (e instanceof ApiError && e.status === 429) await this.remember({ left: 0, rate: 0, at: Date.now() + 60000 });
      throw e;
    }
    if (typeof data.tokensConsumed === 'number') usage.keepa.consumed += data.tokensConsumed;
    if (typeof data.tokensLeft === 'number') {
      usage.keepa.left = data.tokensLeft;
      await this.remember({ left: data.tokensLeft, rate: data.refillRate ?? 0, at: Date.now() });
    }
    return data;
  }

  /** Deals（5 トークンで最大 150 件）。トークンが足りなければ空 */
  async deals(page = 0, onRaw?: (data: unknown) => void): Promise<KeepaDeal[]> {
    if ((await this.available()) < this.reserve + 5) return [];
    const q = new URLSearchParams({ key: this.apiKey });
    const data = await this.call<DealResp>(`${this.dealUrl}?${q}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...DEAL_QUERY, page })
    });
    onRaw?.(data);
    const dr = (data.deals?.dr ?? []).filter((d) => d.asin);
    usage.keepa.deals += dr.length;
    return dr;
  }

  /** ASIN から JAN と商品名を引く（1 件 1 トークン。履歴は取らない）。JAN が無い物は返さない */
  async byAsin(asins: string[]): Promise<{ asin: string; jan: string; title: string; parent?: string }[]> {
    if (!asins.length) return [];
    if ((await this.available()) < this.reserve + asins.length) return [];
    usage.keepa.dealAsins += asins.length;
    const q = new URLSearchParams({ key: this.apiKey, domain: String(DOMAIN_JP), asin: asins.join(',') });
    const data = await this.call<KeepaResp>(`${this.url}?${q}`);
    const out: { asin: string; jan: string; title: string; parent?: string }[] = [];
    for (const p of data.products ?? []) {
      const jan = pickEan(p.eanList);
      if (p.asin && jan) out.push({ asin: p.asin, jan, title: p.title ?? '', ...(p.parentAsin && p.parentAsin !== p.asin ? { parent: p.parentAsin } : {}) });
    }
    return out;
  }

  /** ASIN の商品の今の新品の最安と、そのサイズ・色違いの子の一覧（1 件 1 トークン。履歴は取らない）。トークンが floor を割りそうなら空 */
  async variantFamily(asins: string[], floor: number): Promise<{ asin: string; price: number; parent?: string; kids: VarKid[] }[]> {
    if (!asins.length || (await this.available()) < floor + asins.length) return [];
    const q = new URLSearchParams({ key: this.apiKey, domain: String(DOMAIN_JP), asin: asins.slice(0, 10).join(','), stats: '1', history: '0' });
    return ((await this.call<KeepaResp>(`${this.url}?${q}`)).products ?? []).filter((p) => p.asin).map((p) => {
      const kids = (p.variations ?? []).filter((v) => v.asin).map((v) => ({ asin: v.asin!, attrs: (v.attributes ?? []).map((a) => ({ dimension: a.dimension ?? '', value: a.value ?? '' })) }));
      const pr = nowPrice(p);
      return { asin: p.asin!, price: Number.isFinite(pr) ? pr : 0, parent: p.parentAsin, kids };
    });
  }

  /** ASIN ごとの今の新品の最安（1 件 1 トークン、1 回に 10 件まで）。トークンが floor を割りそうなら空 */
  async variantPrices(asins: string[], floor: number): Promise<VarPrice[]> {
    const list = asins.slice(0, 10);
    if (!list.length || (await this.available()) < floor + list.length) return [];
    const q = new URLSearchParams({ key: this.apiKey, domain: String(DOMAIN_JP), asin: list.join(','), stats: '1', history: '0' });
    const data = await this.call<KeepaResp>(`${this.url}?${q}`);
    return (data.products ?? []).filter((p) => p.asin).map((p) => {
      const pr = nowPrice(p);
      const me = (p.variations ?? []).find((v) => v.asin === p.asin);
      return { asin: p.asin!, price: Number.isFinite(pr) ? pr : 0, attrs: attrText((me?.attributes ?? []).map((a) => ({ dimension: a.dimension ?? '', value: a.value ?? '' }))) };
    });
  }

  /** 確かめる用：同じ JAN を days を付けて（または付けずに全期間で）1 回呼び、使ったトークン・応答の大きさ・時間を返す */
  async probeHistory(jan: string, days?: number): Promise<{ tokens: number; bytes: number; ms: number; left?: number; rate?: number; product?: KeepaProduct }> {
    const q = new URLSearchParams({ key: this.apiKey, domain: String(DOMAIN_JP), code: jan, stats: '90', history: '1' });
    if (days) q.set('days', String(days));
    const t0 = Date.now();
    const res = await fetch(`${this.url}?${q}`);
    const text = await res.text();
    const ms = Date.now() - t0;
    if (!res.ok) throw new ApiError('Keepa', res.status, `HTTP ${res.status}`);
    const data = JSON.parse(text) as KeepaResp;
    usage.keepa.calls++;
    if (typeof data.tokensConsumed === 'number') usage.keepa.consumed += data.tokensConsumed;
    return { tokens: data.tokensConsumed ?? -1, bytes: text.length, ms, left: data.tokensLeft, rate: data.refillRate, product: data.products?.[0] };
  }

  private async product(jan: string, rating = false): Promise<KeepaProduct | undefined> {
    const missed = await this.misses?.checkedAt(jan).catch(() => null);
    if (missed && missed > Date.now() / 1000 - this.missDays * 86400) return undefined; // 最近 Amazon に無かった
    if ((await this.available()) < this.reserve) return undefined; // トークン切れ：今回は Amazon を飛ばす
    const q = new URLSearchParams({ key: this.apiKey, domain: String(DOMAIN_JP), code: jan, stats: '90', history: '1' });
    if (this.withRating || rating) q.set('rating', '1');
    const data = await this.call<KeepaResp>(`${this.url}?${q}`);
    const p = data.products?.[0];
    if (!p?.asin) await this.misses?.add(jan, Math.floor(Date.now() / 1000)).catch(() => undefined);
    return p;
  }

  async offersByJan(jan: string, opts: { rating?: boolean } = {}): Promise<Offer[]> {
    const p = await this.product(jan, opts.rating);
    if (!p?.asin) return [];
    const nowS = Math.floor(Date.now() / 1000);
    const past = keepaDaily(p, nowS, HISTORY_DAYS);
    const long = keepaLong(p, nowS);
    // 今の価格も本体を主に使う。本体が無く出品者価格だけのときは、参考価格の 1.2 倍以内か出品者が複数なら使い、
    // どちらも無ければ weak（Yahoo! の相場の 1.2 倍以内でなければ比べない・カードにも出さない）
    const own = p.stats?.current?.[0] && p.stats.current[0] > 0 ? p.stats.current[0] : lastValue(p.csv?.[0]);
    const list = lastValue(p.csv?.[4]);
    const seller = own ? undefined : (p.stats?.current?.[1] && p.stats.current[1] > 0 ? p.stats.current[1] : lastValue(p.csv?.[1]));
    const sellers = p.stats?.current?.[11] ?? lastValue(p.csv?.[11]) ?? 0;
    const price = own ?? seller;
    if (!price) return [];
    const weak = !own && !((list && price <= list * SELLER_OK_RATIO) || sellers > 1);
    return [{
      shop: 'a',
      title: p.title ?? '',
      url: `https://www.amazon.co.jp/dp/${p.asin}`,
      price,
      points: 0,
      ship: 0,
      shipKnown: true,
      listPrice: list,
      ...(weak ? { weak: true } : {}),
      image: keepaImage(p),
      detail: keepaDetail(p),
      jan,
      past,
      ...(long ? { long } : {}),
      // サイズ・色違いの親（自分自身が親なら付けない）
      ...(p.parentAsin && p.parentAsin !== p.asin ? { parent: p.parentAsin } : {}),
      amz: { ...keepaEvidence(p), ...(own ? { body: true } : {}), ...(() => { const sold = keepaSoldDays(p, nowS); return sold.length ? { sold } : {}; })() },
      // 入数が 2 以上なら、まとめ売りとして別に比べる（-1 や 0 は不明）
      ...(p.lastUpdate && p.lastUpdate > 0 ? { at: keepaMinToUnix(p.lastUpdate) } : {}),
      qty: Math.max(p.numberOfItems ?? 0, p.packageQuantity ?? 0) > 1 ? Math.max(p.numberOfItems ?? 0, p.packageQuantity ?? 0) : undefined
    }];
  }
}
