// セール期間の判定（ドメイン非依存）
// 「手がかりの出どころ（origin）」はショップやストアなど、ドメインが決める文字列。セールの名前もドメインが付ける。
//
// 1. 出品に付いている「セール価格の期間」「ポイント倍率の期間」を集め、
//    同じ終了時刻を持つ出品が大勢いれば、それをセールの終了時刻とみなす（source = 'period'）。
// 2. 期間の手がかりが無いときは、追跡中の商品のうち普段より 1 割以上安い物の割合（値下がり指数）が
//    急に跳ねた日を開始日とみなす。終了時刻は分からない（source = 'index'）。
// 3. 管理 API で手動登録したもの（source = 'manual'）は常に優先する。
import { dayStart } from './time';

export interface SaleSignal { origin: string; start: number; end: number; n: number }
export type SaleNamer = (origin: string | null, start: number) => string;
export interface SaleEvent {
  id?: number;
  name: string;
  origin?: string | null;
  start: number;
  end: number | null;
  source: 'period' | 'index' | 'manual';
  confidence: number;
}
export interface MarketDay { day: string; tracked: number; discounted: number }
export interface SaleState extends SaleEvent { status: 'active' | 'upcoming' | 'ended' }

const H = 3600;
const D = 86400;

/**
 * 期間の手がかりから、いま開催中か近く始まるセールを、出どころ（ショップなど）ごとに 1 つずつ見つける。
 * （同じ時期に別々のショップのセールが重なることがあるので、出どころ別に分ける）
 */
export function detectFromPeriods(signals: SaleSignal[], now: number, name: SaleNamer, minItems = 15): SaleEvent[] {
  const valid = signals.filter(
    (s) => s.end > now && s.start <= now + 7 * D && s.end - s.start >= 12 * H && s.end - s.start <= 21 * D
  );
  const out: SaleEvent[] = [];
  for (const origin of new Set(valid.map((s) => s.origin))) {
    const mine = valid.filter((s) => s.origin === origin);
    const total = mine.reduce((a, s) => a + s.n, 0);
    // 終了時刻（1 時間単位）ごとに数える
    // （23:59 と 0:00 のような 1 分違いは同じ終了とみなし、表示には実際にいちばん多い時刻を使う）
    type Group = { n: number; starts: Map<number, number>; ends: Map<number, number> };
    const byEnd = new Map<number, Group>();
    const vote = (m: Map<number, number>, k: number, n: number) => m.set(k, (m.get(k) ?? 0) + n);
    for (const s of mine) {
      const key = Math.round(s.end / H) * H;
      const g = byEnd.get(key) ?? { n: 0, starts: new Map(), ends: new Map() };
      g.n += s.n;
      vote(g.starts, s.start, s.n);
      vote(g.ends, s.end, s.n);
      byEnd.set(key, g);
    }
    let best: Group | undefined;
    for (const g of byEnd.values()) if (!best || g.n > best.n) best = g;
    if (!best || best.n < minItems || best.n / total < 0.15) continue;
    const mode = (m: Map<number, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    const start = mode(best.starts);
    const bestEnd = mode(best.ends);
    out.push({
      name: name(origin, start),
      origin,
      start,
      end: bestEnd,
      source: 'period',
      confidence: Math.min(1, (best.n / total) * 2) * Math.min(1, best.n / (minItems * 3))
    });
  }
  return out;
}

/** 値下がり指数の急上昇からセール開始を推定する（終了時刻は不明） */
export function detectFromIndex(days: MarketDay[], name: SaleNamer, minTracked = 50): SaleEvent | null {
  const rows = [...days].sort((a, b) => a.day.localeCompare(b.day)).filter((d) => d.tracked >= minTracked);
  if (rows.length < 8) return null;
  const ratio = rows.map((r) => r.discounted / r.tracked);
  const base = [...ratio.slice(Math.max(0, ratio.length - 30), -3)].sort((a, b) => a - b);
  if (!base.length) return null;
  const baseline = base[base.length >> 1];
  const threshold = Math.max(0.15, baseline * 2);
  if (ratio[ratio.length - 1] < threshold) return null;
  let i = ratio.length - 1;
  while (i > 0 && ratio[i - 1] >= threshold) i--;
  const [y, m, d] = rows[i].day.split('-').map(Number);
  const start = dayStart(Math.floor((Date.UTC(y, m - 1, d) - Date.UTC(2020, 0, 1)) / 86400000));
  return { name: name(null, start), origin: null, start, end: null, source: 'index', confidence: Math.min(1, ratio[ratio.length - 1] / threshold - 0.5) };
}

const RANK = { manual: 3, period: 2, index: 1 } as const;

/** 登録済みのセールから、いま表示すべきもの（開催中 > 7 日以内に始まる）を選ぶ */
export function currentSale(events: SaleEvent[], now: number): SaleState | null {
  const active = events.filter((e) => e.start <= now && (e.end ? e.end > now : e.start > now - 14 * D));
  const pick = (xs: SaleEvent[]) =>
    [...xs].sort((a, b) => RANK[b.source] - RANK[a.source] || b.confidence - a.confidence)[0];
  if (active.length) return { ...pick(active), status: 'active' };
  const soon = events.filter((e) => e.start > now && e.start <= now + 7 * D);
  if (soon.length) return { ...pick(soon), status: 'upcoming' };
  return null;
}

/** サイトのいまのモード：セール中 = active、セール前 = waiting、セール終了後・セールが無いとき = archive */
export type SiteMode = 'active' | 'waiting' | 'archive';
export function siteMode(sale: Pick<SaleState, 'start' | 'end'> | null | undefined, now: number): SiteMode {
  if (!sale) return 'archive';
  if (sale.start > now) return 'waiting';
  if (sale.end && sale.end <= now) return 'archive';
  return 'active';
}

/**
 * サイトの 3 つのモード（待機・アクティブ・アーカイブ）。手動で登録したセール（source = 'manual'）だけで決める。
 * 自動検出（出品の期間・値下がり指数）は誤検出で表示が揺れるので、モードには使わない（カウントダウンの currentSale には使う）。
 *  - active：開催中の登録セールがある
 *  - archive：登録セールが終わってから archiveDays 日（終了時点の順位と答え合わせを出す）
 *  - waiting：それ以外（ふだんの値下がりを出す。7 日以内に始まる登録セールがあれば next に入る）
 * 上書き（override）は管理 API で入れる緊急用。
 */
export interface SiteState {
  mode: SiteMode;
  /** active = 開催中、archive = 終わったセール、waiting = 7 日以内に始まるセール（無ければ null） */
  sale: SaleState | null;
  /** archive のとき、終了時点の順位を置く KV のキー */
  finalKey: string | null;
  /** archive の終わり（UNIX 秒） */
  until: number | null;
  /** 上書き中なら true */
  override?: boolean;
}

/** セールごとの「終了時点の順位」を置く KV のキー */
export const finalKeyOf = (id: number) => `final:${id}`;

export function siteState(events: SaleEvent[], now: number, archiveDays = 14, override?: SiteMode | null): SiteState {
  const manual = events.filter((e) => e.source === 'manual');
  const latest = <T extends SaleEvent>(xs: T[], by: (e: T) => number) => [...xs].sort((a, b) => by(b) - by(a))[0];
  const active = latest(manual.filter((e) => e.start <= now && (e.end == null || e.end > now)), (e) => e.start);
  const ended = manual.filter((e) => e.end != null && e.end <= now);
  const recent = latest(ended.filter((e) => e.end! > now - archiveDays * D), (e) => e.end!);
  const soon = [...manual.filter((e) => e.start > now && e.start <= now + 7 * D)].sort((a, b) => a.start - b.start)[0];
  const archive = (e: SaleEvent | undefined): SiteState => e
    ? { mode: 'archive', sale: { ...e, status: 'ended' }, finalKey: e.id != null ? finalKeyOf(e.id) : null, until: e.end! + archiveDays * D }
    : { mode: 'archive', sale: null, finalKey: null, until: null };
  const waiting: SiteState = { mode: 'waiting', sale: soon ? { ...soon, status: 'upcoming' } : null, finalKey: null, until: null };
  if (override === 'archive') return { ...archive(recent ?? latest(ended, (e) => e.end!)), override: true };
  if (override === 'waiting') return { ...waiting, override: true };
  if (override === 'active') {
    const e = active ?? soon ?? latest(manual, (x) => x.start);
    return { mode: 'active', sale: e ? { ...e, status: 'active' } : null, finalKey: null, until: null, override: true };
  }
  if (active) return { mode: 'active', sale: { ...active, status: 'active' }, finalKey: null, until: null };
  if (recent) return archive(recent);
  return waiting;
}

/** 新しい検出結果を既存のセールにまとめる（同じセールなら更新、違えば追加） */
export function mergeEvent(existing: SaleEvent[], found: SaleEvent): { update?: SaleEvent; insert?: SaleEvent } {
  const same = existing.find(
    (e) => e.source !== 'manual' && Math.abs(e.start - found.start) <= 2 * D && (e.origin ?? null) === (found.origin ?? null)
  );
  if (!same) {
    // 手動登録のセールと期間が重なるなら追加しない
    const covered = existing.some((e) => e.source === 'manual' && e.start <= found.start + D && (!e.end || e.end >= found.start));
    return covered ? {} : { insert: found };
  }
  if (RANK[found.source] < RANK[same.source]) return {};
  return { update: { ...same, ...found, id: same.id, end: found.end ?? same.end } };
}

/**
 * スコア計算に使う期間（日インデックス）。
 * セール中ならセール開始日を基準に、そうでなければ今日を基準にする。
 *  - baseline: 基準日の 90〜28 日前（普段価格）
 *  - pre:      基準日の直前 28 日（直前の値上げを見る）
 */
export function windows(sale: SaleState | null, todayIdx: number, startIdx?: number) {
  const ref = sale && sale.status === 'active' && startIdx !== undefined ? startIdx : todayIdx;
  return { ref, baseline: [ref - 90, ref - 28] as const, pre: [ref - 28, ref] as const };
}
