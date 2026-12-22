// 画面に出すカードと、Tier 一覧（tiers.json）の組み立て。ドメイン非依存。
// Worker でもデモデータ生成スクリプトでも同じ関数を使う。
import { tidyName, variantKey } from './name';
import { finalize, recLabel, DEFAULT_SCORING, SIZE_NEAR, type Metrics, type ScoringConfig, type Series, type Tier } from './scoring';
import type { SaleState } from './sale';
import { dayIndex as dayOf } from './time';
import type { Collected, SellerBest } from './types';
import { contentShown, fitPackName, packTooCheap } from './content';

export interface Card {
  id: number;
  key: string;          // 売り手をまたぐ ID（JAN など）
  n: string;            // 名前（AI の短い名前があればそれ）
  on?: string;          // 元の商品名（n と違うときだけ）
  img?: string;
  g: string;            // 大ジャンル（チップ）
  leaf?: string;        // 細かいジャンル
  nw: boolean;          // 追跡を始めて 3 日以内
  r?: number;           // 評価
  rc: number;           // レビュー件数
  rk?: string;          // 「家電 12位」など
  sh: { k: string; nm: string; p: number; pt: number; s: number; sk: boolean; u: string; at?: number }[];   // at = 価格のもとのデータの時刻（UNIX 秒）
  ex?: { nm: string; u: string }[];   // 価格は取らない検索リンク
  usual: number;
  us: 'history' | 'market';
  list?: number;
  h: number[];          // 価格推移（古い順、最大 40 点）
  d0?: number;          // h の最初の点の日インデックス（2020-01-01 JST からの日数）
  hd?: number[];        // h の各点の日（d0 からの日数）。グラフでなぞったときの日付と、セール期間の帯に使う
  tr: string;           // 値動き
  rec?: string;         // 最安の記録（史上最安・90日最安・◯日ぶり最安・記録開始以来最安）
  real: number;         // 実質割引率 %
  shown?: number;       // 表示割引率 %
  desc?: string;
  ub?: { how: string; n: number; from?: number; to?: number; kp?: number };  // 普段の価格の出し方（kp = うち Amazon の価格履歴（Keepa）で補った日数）
  q?: number;           // 比べている出品が何個分か（2 以上のときだけ。カードに 1 個あたりの価格を出す）
  ct?: { n: number; u: string };   // 出品 1 つの中身の量（カードに 100ml あたりなどの価格を出す）
  rel?: number;         // 発売日（UNIX 秒。ゲーム版だけ）
  tg?: number[];        // Steam のタグ ID（よく使われる順。ゲーム版だけ）
  rd?: string;          // Steam の評価の言葉（「非常に好評」など。ゲーム版だけ）
  ts?: number;          // レビューの付き方の気になる点の数（1〜2。0 は付けない。ゲーム版だけ）
}

/** 間引いた価格推移の点の日付（最初の日と、そこからの日数） */
function daysOf(hist: [number, number][], step: number): { d0?: number; hd?: number[] } {
  if (hist.length < 2) return {};
  const days = hist.map(([d]) => d).filter((_, i, a) => i % step === 0 || i === a.length - 1);
  return { d0: days[0], hd: days.map((d) => d - days[0]) };
}

export function makeCard(p: {
  id: number; key: string; title: string; originalTitle?: string; image?: string; rootGenre: string; leafGenre?: string; firstSeen: number; now: number;
  rating?: number; reviews: number; rank?: number; sellers: SellerBest[]; links?: { label: string; url: string }[];
  hist: [number, number][]; m: Metrics; listPrice?: number; description?: string; packQty?: number; content?: { n: number; u: string };
  /** 売り手の過去の価格（Keepa など）から埋めた日（日インデックス） */
  filled?: Set<number>;
  released?: number;
  game?: Collected['game'];
}): Card {
  const pts = p.hist.map(([, v]) => v);
  const step = Math.max(1, Math.ceil(pts.length / 40));
  return {
    id: p.id,
    key: p.key,
    n: fitPackName(p.title, p.packQty && p.packQty > 1 ? p.packQty : undefined, p.originalTitle),
    ...(p.m.ub ? { ub: { ...p.m.ub, ...(p.filled?.size && p.m.ub.from != null ? { kp: p.hist.filter(([d]) => d >= p.m.ub!.from! && d <= p.m.ub!.to! && p.filled!.has(d)).length } : {}) } } : {}),
    on: p.originalTitle && p.originalTitle !== p.title ? p.originalTitle : undefined,
    img: p.image,
    g: p.rootGenre,
    leaf: p.leafGenre,
    nw: p.now - p.firstSeen < 3 * 86400,
    r: p.rating ? Math.round(p.rating * 10) / 10 : undefined,
    rc: p.reviews,
    rk: p.rank ? `${p.rootGenre} ${p.rank}位` : undefined,
    sh: p.sellers.map((s) => ({ k: s.seller, nm: s.label, p: s.price, pt: s.points, s: s.ship, sk: s.shipKnown, u: s.url, ...(s.at ? { at: s.at } : {}) })),
    ex: p.links?.length ? p.links.map((l) => ({ nm: l.label, u: l.url })) : undefined,
    usual: p.m.usual,
    us: p.m.usualSrc,
    list: p.listPrice,
    h: pts.filter((_, i) => i % step === 0 || i === pts.length - 1),
    ...daysOf(p.hist, step),
    tr: p.m.trend,
    rec: recLabel(p.m.rec),
    real: Math.round(p.m.real * 100),
    shown: p.m.shown !== undefined ? Math.round(p.m.shown * 100) : undefined,
    desc: p.description,
    q: p.packQty && p.packQty > 1 ? p.packQty : undefined,
    ct: p.content,
    rel: p.released,
    ...(p.game?.tags?.length ? { tg: p.game.tags } : {}),
    ...(p.game?.reviewWord ? { rd: p.game.reviewWord } : {}),
    ...(p.game?.trust ? { ts: p.game.trust } : {})
  };
}

export interface BuildRow {
  id: number;
  genre: string;
  metrics: string;   // Metrics の JSON
  card: string;      // Card の JSON（文字列のままつなぐ。CPU を節約するため parse しない）
  ai: string | null;
  ser: Series;
  reviews: number;
  votes: number;
  virtual?: boolean;
  accessory?: boolean;
  shops?: number;
  resale?: boolean;
  fashion?: boolean;
  amzOnly?: boolean;
  amzStale?: boolean;
  packOdd?: boolean;
  sizeOdd?: boolean;
  /** 服・バッグ・靴でサイズの中央を確かめていない（S に置かない） */
  sizeUnseen?: boolean;
  /** 服・バッグ・靴のサイズの中央の値段（表示の値段より高いときだけ。metrics はこの値段で測り直してある） */
  cs?: number;
  /** 服・バッグ・靴で普段の価格を売れた日の値段の中央値に下げた（metrics は下げた普段で測り直してある） */
  su?: boolean;
  /** Amazon の長期の価格の要約（products.long の JSON。表示だけ） */
  long?: string | null;
  /** Amazon の親 ASIN（服・バッグ・靴は同じ親を 1 行にまとめる） */
  parent?: string | null;
  /** まとめたサイズ・色違いの数（自分を含む。2 以上のときだけ） */
  vn?: number;
  /** 最後に取り直した時刻（products.last_refresh。ゲーム版の「○時間前に確認」に使う） */
  lr?: number;
  /** ブランド（products.detail の brand。AI の名前が無い品の仮の名前に使う） */
  brand?: string | null;
}

const ORDER: Tier[] = ['S', 'A', 'B', 'C', 'T'];
const CAP: Record<Tier, number> = { S: 120, A: 200, B: 200, C: 150, T: 40 };

/** 同じ Tier の中でジャンルが偏らないように、ジャンルごとに順番に並べる */
export function interleave<T extends { genre: string; S: number }>(xs: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const x of [...xs].sort((a, b) => b.S - a.S)) groups.set(x.genre, [...(groups.get(x.genre) ?? []), x]);
  const queues = [...groups.values()];
  const out: T[] = [];
  for (let i = 0; out.length < xs.length; i++) for (const q of queues) if (q[i]) out.push(q[i]);
  return out;
}

/** 優先して取り直す品の並び（S 全部、A は総合点の高い順、A のすぐ下の B を総合点の高い順に border 件） */
export interface PriorityLists { at: number; S: number[]; A: number[]; border: number[] }
export function priorityLists(xs: { id: number; tier: Tier; S: number }[], at: number, border = 50): PriorityLists {
  const by = (t: Tier) => xs.filter((x) => x.tier === t).sort((a, b) => b.S - a.S).map((x) => x.id);
  return { at, S: by('S'), A: by('A'), border: by('B').slice(0, border) };
}

/** 作った時のカードを、今の決まりに合わせて直す（取り直しを待たずに効かせる）
 *  - 普段の価格の根拠が弱い品（wk）：割引は出すが「?」付きの参考扱い。最安の記録・値動きの見出しは出さない
 *  - 量あたりの価格：入れ物の大きさ（スーツケースの 40L など）なら外す（contentShown） */
function patchCard(x: { card: string; ai: string | null; weak?: string; resale?: boolean; amzStale?: boolean; packOdd?: boolean; sizeOdd?: boolean; reviews?: number; m?: Metrics; long?: string | null; vn?: number; cs?: number; su?: boolean }, today = 0): string {
  const ct = x.card.includes('"ct":');
  const packName = /\d\s*(?:本|個|缶|袋|箱|パック|ケース)/.test(x.card.slice(0, 400));
  const krc = x.m?.ev?.rc ?? 0;
  const moreRc = krc > (x.reviews ?? 0);
  if (!x.weak && !x.resale && !ct && !x.amzStale && !moreRc && !packName && !x.packOdd && !x.sizeOdd && !x.long && !x.vn && !x.cs && !x.su) return x.card;
  const c = JSON.parse(x.card) as Record<string, unknown> & { ct?: { n: number; u: string }; leaf?: string; on?: string; n?: string };
  if (x.weak) { c.wk = 1; delete c.rec; delete c.tr; }
  if (x.resale) { c.real = 0; delete c.rec; delete c.tr; }
  if (x.amzStale) c.stl = 1;
  // 一部サイズのみ（サイズの名前は出さない）
  if (x.sizeOdd) c.ps = 1;
  // 普段の価格を売れた日の値段の中央値に下げた（割引・最安の記録も下げた普段で）
  if (x.su && x.m) {
    c.usual = x.m.usual;
    c.real = Math.round(x.m.real * 100);
    if (c.ub && x.m.ub?.sold) c.ub = { ...(c.ub as object), sold: x.m.ub.sold };
    if (!x.m.rec) delete c.rec;
  }
  // サイズの中央の値段（表示の値段は一部のサイズだけ）。割引はサイズの中央で測った値（並べ替えも同じ値を読む）
  if (x.cs) {
    c.cs = x.cs;
    const p0 = (c.sh as { p: number }[] | undefined)?.[0]?.p ?? 0;
    if (p0 > 0 && x.cs > p0 * SIZE_NEAR) c.ps = 1;
    if (x.m) c.real = Math.round(x.m.real * 100);
  }
  // まとめたサイズ・色違いの数
  if (x.vn) c.vn = x.vn;
  if (x.long) applyLong(c, x.long, today);
  // レビュー数はカード（ショップ）と Keepa（Amazon）の多い方
  if (moreRc) c.rc = krc;
  // 名前の個数が比べている出品の個数と違えば外す（「4本」で 1 本の値段など）
  if (packName && typeof c.n === 'string') c.n = fitPackName(c.n, (c as { q?: number }).q, c.on, x.packOdd);
  // 1 本あたりが安すぎるまとめ売り飲料：本数が当てにならないので、単価（量あたり・1 個あたり）を出さない
  if (x.packOdd) { delete c.ct; delete (c as { q?: number }).q; }   // 「確認中」（いちばん安い Amazon の価格が古い）
  if (c.ct) {
    const kind = x.ai ? (JSON.parse(x.ai) as { kind?: string }).kind : undefined;
    if (!contentShown(c.ct, { kind, leaf: c.leaf, title: c.on ?? c.n })) delete c.ct;
  }
  return JSON.stringify(c);
}

/** カードの名前（n）を仮の名前にする。元の名前は on に残っている（無ければ入れる） */
export function withTidyName(card: string, brand?: string | null): string {
  const c = JSON.parse(card) as { n?: string; on?: string };
  if (!c.n) return card;
  const n = tidyName(c.n, brand);
  if (n === c.n) return card;
  if (!c.on) c.on = c.n;
  c.n = n;
  return JSON.stringify(c);
}

/** 「1年で最安」と言うのに要る、直近 1 年で価格のあった日数 */
export const Y1_MIN_DAYS = 300;
/** 史上最安・90日最安と食い違うと見る差（記録の判定 recordOf と同じ 0.5%） */
const REC_EPS = 0.995;
type LongJson = { y1?: { lo: number; d: number; n: number }; all?: { lo: number }; m0?: number; m?: number[] };
/** yyyymmdd（JST）→ 2020-01-01 からの日数（カードの d0 と同じ数え方） */
const dayOfYmd = (v: number) => Math.round((Date.UTC(Math.floor(v / 10000), Math.floor(v / 100) % 100 - 1, v % 100) - Date.UTC(2020, 0, 1)) / 86400000);

/**
 * Amazon の長期の要約をカードに足す（表示だけ。採点・Tier は変えない）
 *  - y1 = [1 年の最安, その日 yyyymmdd]（カード詳細の「Amazon の1年の最安」）
 *  - yl = 1：Amazon の今の価格（カードの Amazon の出品 = 本体、無ければ裏付けのある出品者）が 1 年の最安以下で、
 *    価格のあった日が Y1_MIN_DAYS 日以上（「1年で最安」。Amazon の履歴と比べるので Amazon 同士で比べる。他店が安くても y1 は出す）
 *  - 長期の要約に今より安い日があるのに「史上最安」「90日最安」と言っているなら、その記録を出さない
 */
export function applyLong(c: Record<string, unknown>, long: string, today: number): void {
  let l: LongJson;
  try { l = JSON.parse(long) as LongJson; } catch { return; }
  const sh = (c.sh as { k?: string; p: number; pt: number; s: number }[] | undefined) ?? [];
  const s0 = sh[0];
  const cur = s0 ? s0.p - s0.pt + s0.s : 0;
  const amz = sh.find((s) => s.k === 'a')?.p ?? 0;
  if (l.y1?.lo) {
    c.y1 = [l.y1.lo, l.y1.d];
    if (amz > 0 && amz <= l.y1.lo && l.y1.n >= Y1_MIN_DAYS) c.yl = 1; else delete c.yl;
  }
  if (!cur || typeof c.rec !== 'string') return;
  const thr = cur * REC_EPS;
  if (c.rec === '史上最安' && l.all?.lo && l.all.lo < thr) { c.recx = c.rec; delete c.rec; return; }
  if (c.rec === '90日最安' && today) {
    // 直近 90 日に今より安い日があるか：1 年の最安の日、または 90 日の中に丸ごと入る月の最安
    const from = today - 90;
    let cheaper = !!(l.y1 && l.y1.lo < thr && dayOfYmd(l.y1.d) >= from);
    if (!cheaper && l.m0 && l.m) {
      for (let i = 0; i < l.m.length && !cheaper; i++) {
        const y = Math.floor(l.m0 / 100), mo = (l.m0 % 100) - 1 + i;
        const first = dayOfYmd((y + Math.floor(mo / 12)) * 10000 + ((mo % 12) + 1) * 100 + 1);
        if (first >= from && l.m[i] > 0 && l.m[i] < thr) cheaper = true;
      }
    }
    if (cheaper) { c.recx = c.rec; delete c.rec; }
  }
}

/** 1 品の欄に足す JSON の断片。top は項目の上の段に（先頭の , 込み）、card は足した後のカード */
export type TierCodes = (x: { reason: string; short: string; ai: string | null }, card: string) => { top: string; card: string };

/** 売り手の URL（Amazon の ASIN・ショップの商品ページ）が同じ行は同じ品。レビューの多い方（同じなら総合の前の方）だけ残す */
/**
 * 服・バッグ・靴で、Amazon の親 ASIN が同じ行（サイズ・色違い）を 1 行にまとめる。
 * お得（metrics の D）の高い方、同じならレビューの多い方を残し、まとめた数を vn に（2 以上のときだけ）。
 * 服・靴でない物や親の分からない物はそのまま
 */
export function mergeVariants<T extends { metrics: string; reviews: number; fashion?: boolean; parent?: string | null; vn?: number; card?: string }>(rows: T[]): T[] {
  // 服・靴でない物も、親 ASIN（Amazon がサイズ・色・型の違いをまとめた親）が同じで、名前から数字の語・サイズを外すと同じなら
  //（靴のサイズ違い・3 分配器と 5 分配器・吸引力違いの同じ機種など）まとめる。
  // 親が同じでも名前の違う物（別のゲーム・3 分配器と別の機種など）はまとめない
  const keyOf = (r: T): string | null => {
    if (!r.parent) return null;
    if (r.fashion) return r.parent;
    if (!r.card) return null;
    const n = (JSON.parse(r.card) as { n?: string }).n;
    const k = n ? variantKey(n) : '';
    return k.length >= 4 ? `${r.parent}|${k}` : null;
  };
  const keys = new Map<T, string | null>(rows.map((r) => [r, keyOf(r)]));
  const dOf = new Map<T, number>();
  const D = (r: T) => {
    let d = dOf.get(r);
    if (d === undefined) { d = (JSON.parse(r.metrics) as { D?: number }).D ?? 0; dOf.set(r, d); }
    return d;
  };
  const best = new Map<string, T>();
  const count = new Map<string, number>();
  for (const r of rows) {
    const k = keys.get(r);
    if (!k) continue;
    count.set(k, (count.get(k) ?? 0) + 1);
    const b = best.get(k);
    if (!b || D(r) > D(b) || (D(r) === D(b) && r.reviews > b.reviews)) best.set(k, r);
  }
  if (!best.size) return rows;
  const out: T[] = [];
  for (const r of rows) {
    const k = keys.get(r);
    if (!k) { out.push(r); continue; }
    if (best.get(k) !== r) continue;
    const n = count.get(k) ?? 1;
    out.push(n > 1 ? { ...r, vn: n } : r);
  }
  return out;
}

export function dedupeRows<T extends { card: string; reviews: number }>(rows: T[], opts: { twins?: boolean } = {}): { rows: T[]; dropped: [T, T][] } {
  // 見るのは売り手（sh）の URL だけ。価格を取らない検索リンク（ex）は品が違っても同じ形なので見ない。
  // Amazon は ASIN、ほかは URL そのまま（? の後ろを落とすと、楽天のアフィリエイトのように別の品が同じになる）
  const urls = (card: string) => ((JSON.parse(card) as { sh?: { u?: string }[] }).sh ?? []).map((x) => x.u ?? '').filter(Boolean)
    .map((u) => { const a = u.match(/amazon\.co\.jp\/dp\/(\w{10})/); return a ? `asin:${a[1]}` : u; });
  // サイズ・色違いの別の ASIN で、元の商品名と店ごとの値段がまったく同じ物（「3750 LEGGERA」の 2 枚など）も同じ品
  const twin = (card: string) => {
    const c = JSON.parse(card) as { on?: string; n?: string; sh?: { k?: string; p?: number }[] };
    const t = (c.on ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
    const ps = (c.sh ?? []).map((x) => `${x.k}:${x.p}`).sort().join(',');
    return opts.twins !== false && t.length >= 6 && ps ? [`twin:${t}|${ps}`] : [];
  };
  const seen = new Map<string, T>();
  const keep: T[] = [];
  const dropped: [T, T][] = [];
  for (const r of [...rows].sort((a, b) => b.reviews - a.reviews)) {
    const us = [...urls(r.card), ...twin(r.card)];
    const dup = us.map((u) => seen.get(u)).find(Boolean);
    if (dup) { dropped.push([r, dup]); continue; }
    for (const u of us) seen.set(u, r);
    keep.push(r);
  }
  const ok = new Set(keep);
  return { rows: rows.filter((r) => ok.has(r)), dropped };
}

/** カードの量・名前・いちばん安い値段から、まとめ売り飲料の 1 本あたりが安すぎるか（ml の量があるカードだけ見る） */
export function packOddOf(card: string, ai?: string | null): boolean {
  if (!card.includes('"u":"ml"')) return false;
  const kind = ai ? (JSON.parse(ai) as { kind?: string }).kind : undefined;
  const c = JSON.parse(card) as { n?: string; on?: string; ct?: { n: number; u: string }; sh?: { p: number }[] };
  return packTooCheap(c.ct, c.sh?.[0]?.p ?? 0, `${c.on ?? ''} ${c.n ?? ''}`, kind);
}

export function buildTiers(rows: BuildRow[], sale: SaleState | null, updatedAt: number, opts: {
  demo?: boolean; scoring?: ScoringConfig; onPriority?: (p: PriorityLists) => void;
  /** 多言語のコードを足す（src/i18n/tiers.ts の addCodes）。エンジンはドメインの表を知らないので外から渡す */
  codes?: TierCodes;
  /**
   * 品ごとに最後に取り直した時刻を "lr" として載せる（ゲーム版だけ）。
   * Steam の出品の時刻（sh[].at）はカードの行を毎時書き直さないよう日本時間の日の始まりに丸めてあり、
   * 値段が同じ取り直しは D1 に時刻だけの印を残す。一覧（KV）は毎回置き直すので、ここに載せても D1 の書き込みは増えない
   */
  refreshTime?: boolean;
  /** AI の短い名前がまだ無い品の名前を、仮の名前（tidyName）にする（通販だけ。ゲームの名前は元から短い） */
  tidyNames?: boolean;
} = {}): string {
  if (opts.tidyNames) rows = rows.map((r) => (r.ai ? r : { ...r, card: withTidyName(r.card, r.brand) }));
  const parsed = dedupeRows(mergeVariants(rows)).rows.map((r) => ({ ...r, m: JSON.parse(r.metrics) as Metrics, packOdd: r.packOdd ?? packOddOf(r.card, r.ai) }));
  const fin = finalize(parsed.map((r) => ({
    id: r.id, card: r.card, genre: r.genre, m: r.m, ser: r.ser, reviews: r.reviews, virtual: r.virtual, accessory: r.accessory, shops: r.shops, resale: r.resale, fashion: r.fashion, amzOnly: r.amzOnly, amzStale: r.amzStale, packOdd: r.packOdd, sizeOdd: r.sizeOdd, sizeUnseen: r.sizeUnseen
  })), opts.scoring ?? DEFAULT_SCORING);
  const items = parsed.map((r) => ({ ...r, ...fin.get(r.id)! }));
  opts.onPriority?.(priorityLists(items, updatedAt));
  const parts: string[] = [];
  for (const t of ORDER) {
    for (const x0 of interleave(items.filter((i) => i.tier === t)).slice(0, CAP[t])) {
      const ax = [x0.D, x0.m.Q, x0.m.P, x0.V].map(Math.round);
      const pc = patchCard(x0, dayOf(updatedAt));
      // Amazon の長い記録に今より安い日があって「史上最安」を外した品（recx）は、「過去いちばん安い」とも言わない
      const x = x0.reason === '過去いちばん安い' && pc.includes('"recx":') ? { ...x0, reason: '本物の値下げ', short: '本物の値下げ' } : x0;
      const code = opts.codes ? opts.codes(x, pc) : { top: '', card: pc };
      const card = code.card;
      parts.push(
        `{"t":"${t}","s":${Math.round(x.S)},"why":${JSON.stringify(x.reason)},"w":${JSON.stringify(x.short)}${code.top},"ax":[${ax}],"ser":${JSON.stringify(x.ser)},"v":${x.votes},"vr":${x.virtual ? 1 : 0}${x.launch ? ',"ln":1' : ''}${opts.refreshTime && x.lr && x.lr > 0 ? `,"lr":${Math.round(x.lr)}` : ''},"c":${card},"ai":${x.ai ?? 'null'}}`
      );
    }
  }
  const meta = { v: 1, updatedAt, demo: !!opts.demo, sale };
  return `${JSON.stringify(meta).slice(0, -1)},"items":[${parts.join(',')}]}`;
}
