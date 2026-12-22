// スコアリング（お得 D・品質 Q・人気 P・同類比 V → 総合 S → Tier / TRAP）。ドメイン非依存。
//
// 品目単体で決まる部分（D, Q, P、TRAP、値動き）は取得のたびに computeMetrics で計算して保存し、
// 他の品目との比較が要る部分（V、Tier、理由文）は Tier の組み立て時に finalize で計算する。
// しきい値や重みは ScoringConfig で変えられる（ドメインごとに Domain.scoring で上書き）。

export type Series = 'new' | 'old' | null;
export type Tier = 'S' | 'A' | 'B' | 'C' | 'T';

export interface ScoringConfig {
  weights: { D: number; Q: number; P: number; V: number };
  /**
   * 加点（足すだけ。引かない）。
   * - rec：最安の記録（史上最安・90日最安・◯日ぶり最安）。お得 D に足す
   * - yen：いくら安くなったか（円）。log で効かせ、総合 S に足す。安い品も S に届くよう、上限は小さめ
   */
  bonus: { recAll: number; rec90: number; recMin: number; recMinDays: number; recMinReal: number; yenFrom: number; yenPerDecade: number; yenMax: number };
  tier: { S: number; SminD: number; A: number; B: number; minQ: number; minD: number; /** S・A に必要なレビュー件数（0 なら見ない） */ minReviews: number; /** S・A に必要な実質割引（普段の価格比） */ minReal: number;
    /** S・A の枠：TRAP を除いた全品のうち、総合点の上位何割か（A は S を含む）。S の候補に要る実質割引 */ sShare: number; aShare: number; sMinReal: number };
  /** 品質 Q：評価のベイズ平均を floor〜floor+span で 0〜100 に写す。評価の尺度（★5、% など）に合わせる */
  quality: { priorMean: number; priorWeight: number; floor: number; span: number };
  trap: { hikeRatio: number; hikeMinDays: number; hikeMaxShare: number; revertRatio: number; listShown: number; listReal: number };
  /** 値下げを繰り返す品の普段の価格を、安い日の値段にする（promoOf）。ゲーム版は定価で売れる日が普通にあるので使わない（false） */
  promo?: boolean;
  /** 履歴がまだ無い品目を S にするのに要る、相場比の割引率 */
  marketOnlyMinReal: number;
  /** 履歴が無いのに相場よりこれ以上安いのは、セット違い・別の型などのデータの食い違いとみなす */
  marketOnlyMaxReal: number;
  /**
   * 普段の価格の根拠が弱い品（割引率を出さず、採点でも割引 0 として扱う）。
   * spread：普段が履歴から・1 店だけ・レビュー 0 で、記録の最高値÷最安値がこれ以上（服・靴などの色・サイズ違いや値札の上げ下げ）
   * marketSoloMaxReal：普段が相場から・1 店だけで、相場よりこれ以上安い（容量・入数違いの相場の疑い）
   * 2 店以上でも、相場から marketOnlyMaxReal より安い物は同じく根拠が弱いとみなす
   */
  weak: { on: boolean; spread: number; marketSoloMaxReal: number; marketSoloB?: boolean;
    /** 1 店で割引 thinReal 以上は、Keepa の Amazon 本体の価格で、直近 thinWindow 日のうち thinDays 日以上「普段の価格」の ±10% で売られていた品だけ割引を認める（足りなければ疑わしい割引） */
    thinReal?: number; thinDays?: number; thinWindow?: number };
  /**
   * 十分な履歴（Amazon だけの品でも A の候補にする。S は今までどおり 2 店以上）。すべて満たす品だけ：
   *  普段が履歴（win・stable）から、履歴 minDays 日以上、比べる期間のうち Amazon 本体（Keepa csv[0]）の日が minOwn 以上で、
   *  その日の価格が普段の ±10% に minStab 以上入る、比べる期間に売れた形跡（Keepa の売れ筋順位の下がった回数・90 日）が minDrops 以上、
   *  Keepa のレビュー数が minReviews 以上、本・音楽 CD ではない
   */
  strong: { on: boolean; minDays: number; minOwn: number; minStab: number; minDrops: number; minReviews: number; minWindow: number;
    /** 1 店（Amazon だけ）のまま S に入れる追加の条件：Keepa のレビュー数・評価。服・バッグ・靴で割引 fashionReal 超は、売れた形跡 fashionDrops 回以上かつレビュー fashionReviews 件以上 */
    sMinReviews: number; sMinRating: number; fashionReal: number; fashionDrops: number; fashionReviews: number;
    /** 服・バッグ・靴で根拠が Amazon だけ（売り手が Amazon 1 店）の品は、割引がこれ以上なら、今の価格が Amazon 本体（販売・出荷とも Amazon）でない限り最高 B。strong.on に関わらず効く */
    fashionAmzReal: number;
    /** 服・バッグ・靴で 1 店・割引 fashionAmzReal 以上は、A にもレビュー fashionAReviews 件以上（Keepa のレビュー数も見る）。足りなければ B */
    fashionAReviews: number;
    /** 1 店が当たり前の品のレビュー件数の基準：Amazon 自社ブランド、Amazon でしか売られていない品 */
    brandReviews: number; onlyReviews: number };
  /** この振れ幅（普段価格比）より値動きが小さい品目は「過去の中での位置」を軽く扱う */
  flatSpread: number;
  labels: { old: string; new: string };
  /** ドメインが Tier の決め方を丸ごと持つとき（ゲーム版）。無ければ下の finalize の決め方 */
  rank?: (items: Scored[], cfg: ScoringConfig) => Map<number, Final>;
}

export const DEFAULT_SCORING: ScoringConfig = {
  // お得 D を重く。品質 Q は主に minQ（足切り）で効かせ、人気 P は軽く
  weights: { D: 0.5, Q: 0.1, P: 0.1, V: 0.3 },
  bonus: { recAll: 12, rec90: 9, recMin: 3, recMinDays: 30, recMinReal: 0.05, yenFrom: 300, yenPerDecade: 4, yenMax: 8 },
  tier: { S: 78, SminD: 75, A: 65, B: 50, minQ: 35, minD: 45, minReviews: 1, minReal: 0.1, sShare: 0.03, aShare: 0.15, sMinReal: 0.2 },
  quality: { priorMean: 4.0, priorWeight: 200, floor: 3.6, span: 1.0 },
  trap: { hikeRatio: 1.1, hikeMinDays: 3, hikeMaxShare: 0.6, revertRatio: 0.97, listShown: 0.3, listReal: 0.05 },
  marketOnlyMinReal: 0.15,
  marketOnlyMaxReal: 0.5,
  weak: { on: true, spread: 2.5, marketSoloMaxReal: 0.3, marketSoloB: true, thinReal: 0.7, thinDays: 30, thinWindow: 120 },
  strong: { on: true, minDays: 90, minOwn: 0.8, minStab: 0.7, minDrops: 5, minReviews: 1, minWindow: 21, sMinReviews: 20, sMinRating: 4.0, fashionReal: 0.6, fashionDrops: 10, fashionReviews: 100, brandReviews: 5, onlyReviews: 10, fashionAmzReal: 0.5, fashionAReviews: 10 },
  flatSpread: 0.15,
  labels: { old: '旧モデル（後継機あり）', new: '最新モデル' }
};

export function scoringConfig(over: Partial<ScoringConfig> = {}): ScoringConfig {
  const d = DEFAULT_SCORING;
  return {
    ...d,
    ...over,
    weights: { ...d.weights, ...over.weights },
    tier: { ...d.tier, ...over.tier },
    quality: { ...d.quality, ...over.quality },
    trap: { ...d.trap, ...over.trap },
    bonus: { ...d.bonus, ...over.bonus },
    weak: { ...d.weak, ...over.weak },
    strong: { ...d.strong, ...over.strong },
    labels: { ...d.labels, ...over.labels }
  };
}

export interface MetricsInput {
  hist: [number, number][];  // [日インデックス, 実質最安]。今日を含む
  today: number;             // 今日の日インデックス
  now: number;               // 今日の実質最安
  nowBody: number;           // 今日の最安の売り手の本体価格（表示割引の計算用）
  marketMedian?: number;
  usualCap?: number;         // 普段の価格の上限：今日の相場の 1.5 倍（usualCapOf）。1 店だけの高い履歴から大きな割引を作らせない
  listCap?: number;          // 普段の価格の上限：参考価格（Amazon・Keepa）の 1.2 倍
  regular?: number;
  listPrice?: number;
  rating?: number;
  reviews: number;
  rank?: number;
  rankPrev?: number;
  windows: { baseline: readonly [number, number]; pre: readonly [number, number] };
}

export interface Trap { kind: 'hike' | 'list'; weeks: number }

/**
 * 普段の価格をどう出したか（詳細の「計算の内訳」に出す）
 *  win = 比べる期間の記録の中央値、all = 記録全体（直近 7 日を除く）の中央値、
 *  reg = ショップの通常価格、mkt = 他店の出品価格の中央値（相場）、now = 比べる物が無く今の価格
 */
export interface UsualBasis { how: 'win' | 'all' | 'reg' | 'mkt' | 'now' | 'stable'; n: number; from?: number; to?: number; /** 上限で抑えた（相場の 1.5 倍・参考価格の 1.2 倍） */ cap?: 'market' | 'list';
  /** 値下げを繰り返す品：直近 120 日でこの日数、普段の 75% 以下の値段だったので、その日たちの中央値を普段の価格にした（promoOf） */ promo?: number; /** 売れたと見られる日の値段の中央値の方が安く、それを普段にした（その日数。服・バッグ・靴だけ、作る時に） */ sold?: number }

export interface Metrics {
  usual: number;
  usualSrc: 'history' | 'market';
  ub?: UsualBasis;
  usualCapped?: 'market' | 'list'; // 普段の価格を上限で抑えた（相場の 1.5 倍・参考価格の 1.2 倍）
  usualStable?: true;        // 直近 28 日のうち 21 日以上、今の価格の 1.06 倍以下だったので、その中央値を普段の価格にした
  low: number;
  high: number;
  histDays: number;
  pct?: number;     // 過去の価格の中で今の価格が何 % の位置か（0 = 最安）
  real: number;     // 実質割引率（普段価格比）
  shown?: number;   // 表示割引率（参考価格比）
  D: number;
  Q: number;
  P: number;
  trap: Trap | null;
  trend: string;
  /** 最安の記録（今の価格より安い日が、どれだけ前まで無いか）。記録が短い・割引が小さいときは無し */
  rec?: Rec;
  /** Amazon（Keepa）の裏付け。assess が Keepa の応答から付ける */
  ev?: AmzEvidence;
  /** 服・靴だけ：比べる期間のうち売れた日（Keepa の売れ筋順位が良くなった日）の数と、その日の価格の中央値。
   *  今は記録だけ（採点には使わない）。普段の価格をこれで抑えるかは本番の値を見てから決める */
  sold?: { n: number; med: number };
}
/** 比べる期間の日数 n、うち Amazon 本体の日 own、その日が普段の ±10% に入った日 in、
 *  売れ筋順位の下がった回数（30・90・180 日）、レビュー数（Keepa。取っていなければ無し） */
export interface AmzEvidence {
  n: number; own: number; in: number; d30?: number; d90?: number; d180?: number; rc?: number; /** 評価（5 点満点） */ r?: number;
  /** 今の価格が Amazon 本体（販売・出荷とも Amazon） */ body?: boolean;
  /** 直近 120 日のうち、Amazon 本体の価格が普段の ±10% だった日数 */ in120?: number;
  /** Amazon 自社ブランド（ブランド名・メーカー名で判定） */ ab?: boolean;
}

/**
 * 最安の記録。since = 今の価格より安い日が最後にあった日から何日か。
 * first = 記録の中に今より安い日が 1 日も無い（since は記録の長さ）
 */
export interface Rec { since: number; first: boolean }
/** 史上最安と言うのに要る記録の長さ（日）。記録は HIST_DAYS（200 日）までしか残さない */
export const REC_ALL_DAYS = 180;

/** 今より 0.5% 以上安い日を探す（数円の揺れは同じ値段とみなす） */
export function recordOf(past: [number, number][], today: number, now: number, minDays = DEFAULT_SCORING.bonus.recMinDays): Rec | undefined {
  if (past.length < minDays) return undefined;
  let last = -1;
  for (const [d, p] of past) if (p < now * 0.995 && d > last) last = d;
  // 記録が minDays 日に満たないうちは、今が最安でも記録と言わない（バッジも加点も無し）
  if (last < 0) return today - past[0][0] >= minDays ? { since: today - past[0][0], first: true } : undefined;
  const since = today - last;
  return since >= minDays ? { since, first: false } : undefined;
}

/**
 * バッジの文言。記録の中に今より安い日が無い（first）ときは、記録の長さで言い分ける：
 * 180 日以上 → 史上最安、90 日以上 → 90日最安、30〜89 日 → 記録開始以来最安。
 * 安い日があったときは 90 日以上前なら 90日最安、それより近ければ ◯日ぶり最安
 */
export function recLabel(r: Rec | undefined): string | undefined {
  if (!r) return undefined;
  if (r.first) return r.since >= REC_ALL_DAYS ? '史上最安' : r.since >= 90 ? '90日最安' : '記録開始以来最安';
  if (r.since >= 90) return '90日最安';
  return `${r.since}日ぶり最安`;
}

/** 最安の記録の加点（お得 D に足す） */
export function recBonus(m: Pick<Metrics, 'rec' | 'real' | 'usualSrc' | 'trap'>, cfg: ScoringConfig = DEFAULT_SCORING): number {
  const b = cfg.bonus;
  const r = m.rec;
  if (!r || m.trap || m.usualSrc !== 'history' || m.real < b.recMinReal || r.since < b.recMinDays) return 0;
  if (r.first && r.since >= REC_ALL_DAYS) return b.recAll;
  if (r.since >= 90) return b.rec90;
  // recMinDays（30 日）ぶり → recMin、90 日に近づくほど rec90 へ
  return b.recMin + (b.rec90 - b.recMin) * Math.min(1, (r.since - b.recMinDays) / (90 - b.recMinDays));
}

/** 安くなった金額の加点（総合 S に足す）。¥300 で 0、10 倍ごとに +4、上限 8。相場（履歴なし）が基準のときは半分 */
export function yenBonus(m: Pick<Metrics, 'usual' | 'real' | 'usualSrc' | 'trap'>, cfg: ScoringConfig = DEFAULT_SCORING): number {
  const b = cfg.bonus;
  if (m.trap || m.real <= 0 || (m.usualSrc === 'market' && m.real > cfg.marketOnlyMaxReal)) return 0;
  const saved = m.usual * m.real;
  if (saved <= b.yenFrom) return 0;
  const v = Math.min(b.yenMax, b.yenPerDecade * Math.log10(saved / b.yenFrom));
  return m.usualSrc === 'market' ? v / 2 : v;
}

export const clamp = (x: number) => Math.max(0, Math.min(100, x));
const med = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function qualityScore(rating: number | undefined, reviews: number, cfg: ScoringConfig = DEFAULT_SCORING): number {
  const q = cfg.quality;
  const bayes = rating && reviews ? (reviews * rating + q.priorWeight * q.priorMean) / (reviews + q.priorWeight) : q.priorMean;
  return clamp(((bayes - q.floor) / q.span) * 100);
}

export function popularityScore(rank: number | undefined, rankPrev: number | undefined, reviews: number): number {
  if (rank) {
    const climb = rankPrev ? Math.max(-10, Math.min(10, rankPrev - rank)) : 0;
    return clamp(100 - (rank - 1) * 1.5 + climb);
  }
  return clamp(20 + Math.log10(reviews + 1) * 20);
}

export function computeMetrics(x: MetricsInput, cfg: ScoringConfig = DEFAULT_SCORING): Metrics {
  const past = x.hist.filter(([d]) => d < x.today);
  const inWin = (w: readonly [number, number]) => past.filter(([d]) => d >= w[0] && d < w[1]).map(([, p]) => p);
  const base = inWin(x.windows.baseline);
  const pre = inWin(x.windows.pre);

  let usual: number;
  let usualSrc: Metrics['usualSrc'] = 'history';
  let ub: UsualBasis;
  if (base.length >= 7) {
    usual = med(base);
    const days = past.filter(([d]) => d >= x.windows.baseline[0] && d < x.windows.baseline[1]).map(([d]) => d);
    ub = { how: 'win', n: base.length, from: days[0], to: days[days.length - 1] };
  } else if (past.length >= 14) {
    const older = past.slice(0, -7);
    usual = med(older.map(([, p]) => p));
    ub = { how: 'all', n: older.length, from: older[0][0], to: older[older.length - 1][0] };
  } else {
    usualSrc = 'market';
    usual = x.regular ?? x.marketMedian ?? x.now;
    ub = { how: x.regular != null ? 'reg' : x.marketMedian != null ? 'mkt' : 'now', n: 0 };
  }
  // 直近 28 日のうち 21 日以上、今の価格の 1.06 倍以下だったら、その日たちの中央値が普段の価格（割引ではない）。
  // 今より安い日が多いのは「今がセール」ではない一番強い証拠なので、下側では切らない。
  // 日数で数えるので、1 日だけの外れ値（一度だけの高値）では切れない。21 日はプレセールの値下げを消さない長さ
  const near = past.filter(([d, p]) => d >= x.today - STABLE_WINDOW && p <= x.now * STABLE_HI);
  // （普段の価格が今と ±3% 以内なら、もともと割引ではないので出し方は変えない）
  const usualStable = near.length >= STABLE_DAYS && Math.abs(usual / x.now - 1) > STABLE_BAND;
  if (usualStable) {
    usual = med(near.map(([, p]) => p)); usualSrc = 'history';
    ub = { how: 'stable', n: near.length, from: near[0][0], to: near[near.length - 1][0] };
  }
  // 決まった値下げの繰り返し：直近 120 日のうち 3 割以上の日が「普段」の 75% 以下で、それが 3 回以上に分かれて来ているなら、
  // 高い方の値段は売るための値段ではなく、セールの合間に戻しているだけ（例：¥99,800 と ¥44,800 を行き来する掃除機）。
  // その安い日たちの値段の中央値を普段の価格にする（今がその値段なら割引ではない。それより下がっていれば、その差が割引）
  let usualPromo: UsualBasis['promo'];
  if (cfg.promo !== false && usualSrc === 'history' && !usualStable) {
    const p = promoOf(past, x.today, usual);
    if (p) { usual = p.med; usualPromo = p.n; ub = { ...ub, promo: p.n }; }
  }
  // 普段の価格の上限：今日の相場の 1.5 倍、参考価格の 1.2 倍（低い方）
  let usualCapped: Metrics['usualCapped'];
  // 上限は今の価格より下げない（上限が今より安いなら、割引ではないというだけ）。参考価格が今の半分未満なら、参考価格の方を疑って使わない
  const listCap = x.listCap && x.listCap / LIST_CAP_RATIO >= x.now / 2 ? x.listCap : undefined;
  if (x.usualCap && usual > x.usualCap) { usual = Math.max(x.usualCap, x.now); usualCapped = 'market'; }
  if (listCap && usual > listCap) { usual = Math.max(listCap, x.now); usualCapped = 'list'; }
  if (usualCapped) ub = { ...ub, cap: usualCapped };

  const recent = past.filter(([d]) => d >= x.today - 180).map(([, p]) => p);
  const all = [...recent, x.now];
  const low = Math.min(...all);
  const high = Math.max(...all);
  const real = usual > 0 ? 1 - x.now / usual : 0;
  const ref = x.listPrice ?? x.regular;
  const shown = ref && ref > x.nowBody ? 1 - x.nowBody / ref : undefined;
  const discount = Math.min(100, Math.max(0, real) * 250);

  let D: number;
  let pct: number | undefined;
  if (recent.length >= 14) {
    pct = (recent.filter((p) => p < x.now).length / recent.length) * 100;
    // 値段がほとんど動かない品目は「過去最安」でも数%しか違わないので、位置の重みを振れ幅で割り引く
    const spread = usual > 0 ? (high - low) / usual : 0;
    const posW = Math.min(1, spread / cfg.flatSpread);
    D = clamp(0.6 * posW * (100 - pct) + (1 - 0.6 * posW) * discount);
  } else {
    // 履歴が短いうちは相場との差だけで見る（控えめに 0.85 倍）
    D = clamp(0.85 * discount);
  }

  const t = cfg.trap;
  let trap: Trap | null = null;
  // 続いている値段を普段にしたときは割引を言っていないので、値上げしてから下げる「盛り」は見ない
  if (usualSrc === 'history' && pre.length >= 7 && !usualStable && !usualPromo) {
    const hikeDays = pre.filter((p) => p > usual * t.hikeRatio).length;
    if (hikeDays >= t.hikeMinDays && hikeDays / pre.length <= t.hikeMaxShare && x.now >= usual * t.revertRatio) {
      trap = { kind: 'hike', weeks: Math.max(1, Math.round(hikeDays / 7)) };
    }
  }
  if (!trap && shown !== undefined && shown >= t.listShown && real < t.listReal) trap = { kind: 'list', weeks: 0 };

  return {
    usual: Math.round(usual),
    usualSrc,
    ub,
    ...(usualCapped ? { usualCapped } : {}),
    ...(usualStable ? { usualStable: true as const } : {}),
    low,
    high,
    histDays: past.length,
    pct,
    real,
    shown,
    D,
    Q: qualityScore(x.rating, x.reviews, cfg),
    P: popularityScore(x.rank, x.rankPrev, x.reviews),
    trap,
    trend: trendOf(past, x.today, x.now, trap),
    rec: usualSrc === 'history' && real >= cfg.bonus.recMinReal ? recordOf(past, x.today, x.now, cfg.bonus.recMinDays) : undefined
  };
}

export function trendOf(past: [number, number][], today: number, now: number, trap: Trap | null): string {
  if (trap?.kind === 'hike') return '値上げ→値下げ';
  if (past.length < 3) return '記録開始';
  if (past.length >= 7 && now < Math.min(...past.map(([, p]) => p))) return '最安値を更新';
  const week = past.filter(([d]) => d >= today - 7).map(([, p]) => p);
  if (week.length && 1 - now / (week.reduce((a, b) => a + b, 0) / week.length) > 0.1) return '直近で急落';
  const month = past.filter(([d]) => d >= today - 35 && d < today - 25).map(([, p]) => p);
  if (month.length && now < Math.min(...month) * 0.95) return 'じわじわ下落';
  return '横ばい';
}

/**
 * Tier。S は総合点（最安の記録の加点を含む）。足切り（SminD・minD・minQ）は加点前のお得 D で見る
 * （加点で割引 7% の品が S に入らないように）。gateD を省けば m.D
 */
export function tierOf(m: Pick<Metrics, 'D' | 'Q' | 'trap' | 'usualSrc' | 'real'>, S: number, cfg: ScoringConfig = DEFAULT_SCORING, gateD = m.D): Tier {
  if (m.trap) return 'T';
  const c = cfg.tier;
  let t: Tier = S >= c.S && gateD >= c.SminD ? 'S' : S >= c.A ? 'A' : S >= c.B ? 'B' : 'C';
  if (m.Q < c.minQ && (t === 'S' || t === 'A')) t = 'B';
  // 割引がほとんど無い品は、評価が高くても S・A にしない（実質割引 10% 未満は B まで）
  if (m.real < c.minReal && (t === 'S' || t === 'A')) t = 'B';
  if (gateD < c.minD) t = 'C';
  // 履歴がまだ無い品目は「本物の値下げ」と言い切れないので S にしない（実データで、セット違いの価格が S に入った）。
  // 相場より極端に安いものは、データの食い違いとみなして C に
  if (m.usualSrc === 'market') {
    if (m.real > cfg.marketOnlyMaxReal) t = 'C';
    else if (t === 'S') t = 'A';
  }
  return t;
}

export function reasonOf(m: Metrics, ser: Series, tier: Tier, reviews: number, cfg: ScoringConfig = DEFAULT_SCORING): string {
  if (m.trap) return m.trap.kind === 'hike' ? `セール直前の${m.trap.weeks}週間だけ値上げしてから値下げ` : '参考価格が高いだけで、実際は普段どおり';
  if (m.Q < cfg.tier.minQ) return '割引は大きいが、レビューの評価が弱い';
  if (ser === 'old') return (m.D >= cfg.tier.SminD ? '最安値だが' : '安いが') + cfg.labels.old;
  if (m.D < cfg.tier.minD) return '普段とほぼ同じ値段';
  if (m.usualSrc === 'market' && m.real > cfg.marketOnlyMaxReal) return '相場と差が大きすぎる（セット違いかも）';
  if (m.usualSrc === 'market') return tier === 'S' || tier === 'A' ? '他店の相場よりはっきり安い' : '他店の相場より少し安い';
  if (reviews > 0 && reviews < 100 && m.Q >= 60) return 'ニッチ分野の上位品が本物の値下げ';
  if (m.D < 60) return '割引は小さめだが、高評価の定番';
  if (ser === 'new') return `${cfg.labels.new}が本物の値下げ`;
  // 「過去いちばん安い」は記録の札（90日最安・記録開始以来最安）と並ぶと食い違って読めるので、史上最安と言える記録のときだけ
  if ((m.trend === '最安値を更新' && !m.rec) || (m.rec?.first && m.rec.since >= REC_ALL_DAYS)) return '過去いちばん安い';
  return m.P >= 60 ? '高評価の売れ筋が本物の値下げ' : '本物の値下げ';
}

export interface Scored {
  /** カードの JSON（ドメインの rank が評価・発売日などを読む。無くてもよい） */
  card?: string;
  id: number; genre: string; m: Metrics; ser: Series; reviews: number;
  /** 実体のない物（サービス・回線・チャージ・ギフト券など） */
  virtual?: boolean;
  /** 特定の製品・サービスに依存する付属品 */
  accessory?: boolean;
  /** 価格を比べられた売り手の数 */
  shops?: number;
  /** 定価で売る品（本・音楽 CD）。相場基準の「割引」は値下げではないので 0 として扱う */
  resale?: boolean;
  /** Keepa の履歴が十分（長さ・安定・Amazon 本体・売れた形跡）。Keepa のレビュー数で「レビュー 0 件は B まで」を判断し、spread を外す（finalize が strongOf で決める） */
  strong?: boolean;
  /** 十分な履歴に加えて、1 店のまま S に入れる条件も満たす（finalize が soloSOf で決める） */
  soloS?: boolean;
  /** 服・バッグ・靴（参考価格が膨らみやすい） */
  fashion?: boolean;
  /** 売り手が Amazon 1 店だけ（比べた根拠が Amazon だけ） */
  amzOnly?: boolean;
  /** 表示価格がいちばん安い店が Amazon で、その価格のもと（Keepa）が AMZ_STALE_SEC 以上古い。S に置かず A まで */
  amzStale?: boolean;
  /** 名前の本数で量を出した飲み物で、1 本あたりが安すぎる（本数の読み違い）。S/A に置かず B まで */
  packOdd?: boolean;
  /** 服・バッグ・靴で、表示の値段で買えるサイズ・色違いが、値段の分かる物の半分に満たない（一部サイズだけの値下げ）。S/A に置かず B まで */
  sizeOdd?: boolean;
  /** 服・バッグ・靴で、サイズ・色違いの値段を 48 時間以内に確かめていない（サイズの中央で測れていない）。S に置かず A まで */
  sizeUnseen?: boolean;
}

// 一部サイズのみ（服・バッグ・靴のサイズ・色違いの値段。調べるのは src/node/sizeCheck.ts）
/** 表示の値段のこの倍まで「同じ値段で買える」とみなす */
export const SIZE_NEAR = 1.1;
export interface SizeJudge { priced: number; ok: number; partial: boolean }
/** price = 表示の値段。prices = 見た子の今の値段（0 は売っていない・不明）。兄弟に値段が 1 つも無ければ partial にしない */
export function judgeSizes(price: number, prices: number[]): SizeJudge {
  const live = prices.filter((p) => p > 0);
  const ok = live.filter((p) => p <= price * SIZE_NEAR).length;
  return { priced: live.length, ok, partial: live.length >= 2 && ok * 2 < live.length };
}

/** 保存した結果から「一部サイズのみ」か（maxAge 秒より古い結果は使わない） */
/**
 * サイズの中央：服・バッグ・靴は、見た子の値段の中央値を「今の値段」とみなす（いちばん安いサイズだけの値下げを割引と言わない）。
 * price = 確かめたときの表示の値段。sample = size_check.sample（[[ASIN, 円, 属性], …]）。kids = 子の数（1 以下ならサイズ違いが無い）。
 * 中央値が表示の値段より安ければ表示の値段のまま（比 1）。値段の分かる子が 2 つ未満でサイズ違いがあれば分からない（null）。
 * 48 時間より古い結果も null
 */
// 値下げの繰り返し（promoOf）：見る期間・「安い日」とみなす深さ・安い日の割合・安い日のかたまりの数・見るのに要る日数
export const PROMO_WINDOW = 120;
export const PROMO_DEPTH = 0.75;
export const PROMO_SHARE = 0.3;
export const PROMO_RUNS = 3;
export const PROMO_MIN_DAYS = 60;
/**
 * 決まった値下げを繰り返す品か。past（今日を除く）の直近 PROMO_WINDOW 日のうち、usual の PROMO_DEPTH 倍以下の日が
 * PROMO_SHARE 以上あり、それが PROMO_RUNS 回以上のかたまりに分かれていれば、その日たちの日数と値段の中央値。
 * 1 回の長い値下げ（値段そのものが下がった）は 1 かたまりなので当たらない（それは usualStable が見る）。
 * 大きなセールのたびに下がる品（年に数回・数日ずつ）は割合が足りないので当たらない
 */
export function promoOf(past: [number, number][], today: number, usual: number): { n: number; med: number } | null {
  const win = past.filter(([d]) => d >= today - PROMO_WINDOW && d < today);
  if (win.length < PROMO_MIN_DAYS || !(usual > 0)) return null;
  const thr = usual * PROMO_DEPTH;
  const lows: number[] = [];
  let runs = 0, inRun = false;
  for (const [, p] of win) {
    if (p <= thr) { lows.push(p); if (!inRun) { runs++; inRun = true; } } else inRun = false;
  }
  if (lows.length < win.length * PROMO_SHARE || runs < PROMO_RUNS) return null;
  return { n: lows.length, med: med(lows) };
}

/**
 * 比べる期間（[from, to) の日インデックス）のうち売れた日の価格の数と中央値。日の価格は hist（今日を除く）から。売れた日が無ければ null
 */
export function soldOf(hist: [number, number][], soldDays: number[], win: readonly [number, number]): { n: number; med: number } | null {
  const sold = new Set(soldDays);
  const ps = hist.filter(([d, p]) => d >= win[0] && d < win[1] && p > 0 && sold.has(d)).map(([, p]) => p);
  return ps.length ? { n: ps.length, med: Math.round(med(ps)) } : null;
}

/**
 * 服・バッグ・靴：売れたと見られる日（Amazon の売れ筋順位が上がった日）の値段の中央値が、普段の価格より安ければそれを普段にする。
 * 「普段の価格」が売れない高い値段（ほぼ誰も買わない定価）に引っ張られているときに、割引を実際に買われていた値段から測る。
 * 売れた日が minN 日以上あり、普段が自分の価格履歴で、見せかけ（trap）でないときだけ。下げる向きだけで、上げはしない
 */
export function soldUsual(m: Metrics, cfg: ScoringConfig = DEFAULT_SCORING, minN = 5): Metrics {
  const s = m.sold;
  if (!s || s.n < minN || !(s.med > 0) || m.usualSrc !== 'history' || m.trap || !(s.med < m.usual)) return m;
  const now = m.usual * (1 - m.real);
  const usual = s.med;
  const real = 1 - now / usual;
  const discount = Math.min(100, Math.max(0, real) * 250);
  let D: number;
  if (m.pct !== undefined) {
    const posW = Math.min(1, ((m.high - m.low) / usual) / cfg.flatSpread);
    D = clamp(0.6 * posW * (100 - m.pct) + (1 - 0.6 * posW) * discount);
  } else D = clamp(0.85 * discount);
  const out: Metrics = { ...m, usual: Math.round(usual), real, D, ...(m.ub ? { ub: { ...m.ub, sold: s.n } } : {}) };
  if (real < cfg.bonus.recMinReal) delete out.rec;
  return out;
}

export function sizeCoreOf(z: { price?: number | null; sample?: string | null; kids?: number | null; at?: number | null }, now: number, maxAge = 48 * 3600): { ratio: number; core: number } | null {
  if (!z.at || now - z.at > maxAge || !z.price || z.price <= 0) return null;
  let ps: number[] = [];
  try { ps = (JSON.parse(z.sample ?? '[]') as [string, number, string][]).map((x) => x[1]).filter((p) => p > 0); } catch { return null; }
  if (ps.length < 2) return (z.kids ?? 0) <= 1 && ps.length === 1 ? { ratio: 1, core: z.price } : null;
  const s = [...ps].sort((a, b) => a - b);
  const m = s.length >> 1;
  const med = s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  const core = Math.max(med, z.price);
  return { ratio: core / z.price, core: Math.round(core) };
}

/**
 * 今の値段を ratio 倍にしたときのお得 D・実質割引（computeMetrics と同じ式）。
 * 過去の中の位置 pct は表示しているサイズの値段の位置なので、ratio が SIZE_NEAR を超えたら使わない（履歴が短いときと同じ、割引だけで見る）。
 * ratio が 1 以下なら元のまま
 */
export function scaleNow(m: Metrics, ratio: number, cfg: ScoringConfig = DEFAULT_SCORING): Metrics {
  if (!(ratio > 1) || !(m.usual > 0)) return m;
  const now = m.usual * (1 - m.real) * ratio;
  const real = 1 - now / m.usual;
  const discount = Math.min(100, Math.max(0, real) * 250);
  let D: number;
  if (m.pct !== undefined && ratio <= SIZE_NEAR) {
    const spread = (m.high - m.low) / m.usual;
    const posW = Math.min(1, spread / cfg.flatSpread);
    D = clamp(0.6 * posW * (100 - m.pct) + (1 - 0.6 * posW) * discount);
  } else D = clamp(0.85 * discount);
  const out: Metrics = { ...m, real, D };
  if (real < cfg.bonus.recMinReal) delete out.rec;
  return out;
}

export function sizeOddOf(r: { priced?: number | null; ok?: number | null; at?: number | null }, now: number, maxAge = 48 * 3600): boolean {
  if (!r.at || now - r.at > maxAge || !r.priced) return false;
  return r.priced >= 2 && (r.ok ?? 0) * 2 < r.priced;
}

/** Amazon の価格（Keepa の最終更新）がこれより古ければ、S に置かない（カードは「確認中」） */
export const AMZ_STALE_SEC = 3 * 3600;

/**
 * 服・バッグ・靴か。
 * 1. AI の種類がファッション・バッグ・靴なら服靴
 * 2. 掃除機の「コードレス」（→ドレス）、「ウェアラブル」、おむつ、ピアノなどの言葉の誤一致は外す（靴の言葉があれば外さない）
 * 3. AI の種類があれば、商品名に服・靴の強い言葉があり、種類が服靴と取り違えやすい物（家電・カメラなど）でなければ服靴
 *    （ゴルフスカート・陸上スパイク・ゲームパンツのように種類が「スポーツ用品」の服・靴を拾う）
 * 4. AI の種類が無ければ、大ジャンル・細かいジャンル・商品名の言葉で見る
 */
const FASHION_STRONG = /セーター|カーディガン|ニット|サンダル|スニーカー|シューズ|パンプス|ブーツ|スパイク|Tシャツ|シャツ|パンツ|スカート|ワンピース|ブラジャー|ジャケット|パーカー|レギンス|タイツ|ソックス|靴下|ショーツ|ラッシュガード/;
const FASHION_FALSE = /コードレス|ウェアラブル|おむつ|オムツ|ピアノ|センスウェア/;
const SHOE_WORDS = /サンダル|スニーカー|シューズ/;
const NOT_FASHION_KINDS = /家電|掃除機|ベビー用品|楽器|カメラ|キッチン|工具|カー用品|PC周辺機器|化粧品|ケーブル/;
const FASHION_WORDS = /服|ウェア|ジャケット|コート|パーカー|フーディ|シャツ|ブラウス|ニット|セーター|カーディガン|パンツ|スカート|ワンピース|スーツ|ドレス|下着|ブラジャー|ショーツ|靴下|ソックス|バッグ|リュック|バックパック|財布|コインケース|ポーチ|靴|シューズ|スニーカー|パンプス|サンダル|ブーツ|ローファー|帽子|キャップ|サングラス|ベルト|マフラー|手袋/;
export function isFashion(rootGenre: string | null | undefined, leaf?: string | null, title?: string | null, kind?: string | null): boolean {
  if (kind && ['ファッション', 'バッグ', '靴'].includes(kind)) return true;
  const t = (title ?? '').normalize('NFKC');
  if (FASHION_FALSE.test(t) && !SHOE_WORDS.test(t)) return false;
  if (kind) return FASHION_STRONG.test(t) && !NOT_FASHION_KINDS.test(kind);
  if (rootGenre && /ファッション|バッグ|靴|服|下着|腕時計・アクセサリー/.test(rootGenre)) return true;
  return FASHION_WORDS.test(`${leaf ?? ''} ${title ?? ''}`);
}

/** Amazon 自社ブランド（ブランド名・メーカー名がこれらで始まる。「by Amazon」はどこに入っていてもよい） */
export const AMAZON_BRANDS = ['Amazon', 'Amazonベーシック', 'Amazon Basics', 'AmazonBasics', 'Amazon Essentials', 'Amazon Commercial', 'by Amazon',
  'Kindle', 'Echo', 'Fire TV', 'Ring', 'Blink', 'eero', 'Solimo', 'Happy Belly'] as const;
export function isAmazonBrand(...names: (string | null | undefined)[]): boolean {
  return names.some((raw) => {
    const n = (raw ?? '').normalize('NFKC').trim().toLowerCase();
    if (!n) return false;
    if (/\bby amazon\b/.test(n)) return true;
    return AMAZON_BRANDS.some((b) => { const k = b.toLowerCase(); return n === k || (n.startsWith(k) && !/[a-z0-9]/.test(n[k.length] ?? '')); });
  });
}

/** 1 店が当たり前の品か（レビュー件数の基準を下げる）：Amazon 自社ブランド、または Amazon でしか売られていない品
 *  （今の価格が Amazon 本体・比べる期間の大半が Amazon 本体の価格・Yahoo! に JAN の合う出品が無い = 売り手が Amazon だけ） */
export function soloKind(it: Pick<Scored, 'm' | 'shops'>): 'brand' | 'only' | null {
  const e = it.m.ev;
  if (!e || (it.shops ?? 1) >= 2) return null;
  if (e.ab) return 'brand';
  if (e.body && e.n > 0 && e.own >= e.n * 0.8) return 'only';
  return null;
}

/** 1 店（Amazon だけ）のまま S に入れるか。十分な履歴に加えて：
 *  普段の価格を参考価格で抑えていない（実際に売れていた値段から取った）、Keepa のレビュー sMinReviews 件以上・評価 sMinRating 以上、
 *  服・バッグ・靴で割引 fashionReal 超なら売れた形跡 fashionDrops 回以上かつレビュー fashionReviews 件以上 */
export function soloSOf(it: Pick<Scored, 'm' | 'shops' | 'resale' | 'fashion'>, cfg: ScoringConfig = DEFAULT_SCORING): boolean {
  const c = cfg.strong, m = it.m, e = m.ev;
  if (!strongOf(it, cfg) || !e) return false;
  if (m.usualCapped === 'list' || m.ub?.cap === 'list') return false;
  const k = soloKind(it);
  const minRc = k === 'brand' ? c.brandReviews : k === 'only' ? c.onlyReviews : c.sMinReviews;
  if ((e.rc ?? 0) < minRc || (e.r ?? 0) < c.sMinRating) return false;
  if (it.fashion && m.real > c.fashionReal && ((e.d90 ?? 0) < c.fashionDrops || (e.rc ?? 0) < c.fashionReviews)) return false;
  return true;
}

/** 十分な履歴か（cfg.strong の条件をすべて満たすか）。本・音楽 CD（resale）は対象外 */
export function strongOf(it: Pick<Scored, 'm' | 'shops' | 'resale'>, cfg: ScoringConfig = DEFAULT_SCORING): boolean {
  const c = cfg.strong, m = it.m, e = m.ev;
  if (!c.on || !e || it.resale || (it.shops ?? 1) >= 2 || m.trap || m.usualSrc !== 'history') return false;
  if (m.ub?.how !== 'win' && m.ub?.how !== 'stable') return false;
  return m.histDays >= c.minDays && e.n >= c.minWindow && e.own >= e.n * c.minOwn && e.in >= e.own * c.minStab
    && (e.d90 ?? 0) >= c.minDrops && (e.rc ?? 0) >= c.minReviews;
}

/**
 * S・A は「物として本当に値下がりした」と言える物だけにする。
 *  - 実体のない物・特定の製品に依存する付属品は最高 B
 *  - レビューが 1 件も無い物は最高 B（評価が分からないので、値下げが本物でも勧めきれない）
 *  - S は価格履歴があり、2 店以上で比べられた物だけ（それ以外は最高 A）
 *  - 普段の価格が相場基準で、1 店だけの物は最高 B（1 店の値段との差は値下げの裏付けにならない）
 */
export function capTier(t: Tier, it: Pick<Scored, 'virtual' | 'accessory' | 'shops' | 'm' | 'strong' | 'soloS' | 'fashion' | 'amzOnly' | 'amzStale' | 'packOdd' | 'sizeOdd' | 'sizeUnseen'> & { reviews?: number }, cfg: ScoringConfig = DEFAULT_SCORING): Tier {
  if (t === 'T' || t === 'C') return t;
  // 服・バッグ・靴で根拠が Amazon だけ・大きな割引：出品者の「参考価格」や一時的な高値で割引が膨らみやすいので、Amazon 本体が売る品でなければ B まで
  if (it.fashion && it.amzOnly && it.m.real >= cfg.strong.fashionAmzReal && !it.m.ev?.body && (t === 'S' || t === 'A')) return 'B';
  // 服・バッグ・靴で 1 店・大きな割引は、A にもレビュー fashionAReviews 件以上（カードと Keepa の多い方）
  if (it.fashion && (it.shops ?? 1) < 2 && it.m.real >= cfg.strong.fashionAmzReal && Math.max(it.reviews ?? 0, it.m.ev?.rc ?? 0) < cfg.strong.fashionAReviews && (t === 'S' || t === 'A')) return 'B';
  if ((it.virtual || it.accessory) && (t === 'S' || t === 'A')) return 'B';
  // まとめ売り飲料で 1 本あたりが安すぎる：本数の読み違いの疑い（「48本」と書いて 24 本の値段など）
  if (it.packOdd && (t === 'S' || t === 'A')) return 'B';
  // 一部のサイズ・色だけが安い（ほかの多くは高い・売っていない）：その品の値下げとは言いにくい
  if (it.sizeOdd && (t === 'S' || t === 'A')) return 'B';
  if (it.reviews !== undefined && it.reviews < cfg.tier.minReviews && (t === 'S' || t === 'A')) return 'B';
  if (cfg.weak.marketSoloB !== false && it.m.usualSrc === 'market' && (it.shops ?? 1) <= 1 && (t === 'S' || t === 'A')) return 'B';
  // 1 店の品は A まで。ただし soloS（十分な履歴・売れていた値段・レビューと評価・服などの大きな割引の追加条件）を満たせば S の候補
  if (t === 'S' && (it.m.usualSrc !== 'history' || ((it.shops ?? 1) < 2 && !it.soloS))) return 'A';
  // いちばん安い Amazon の価格が古い（Keepa の更新から 3 時間以上）：今もその値段か分からないので S に置かない
  if (t === 'S' && it.amzStale) return 'A';
  // 服・バッグ・靴でサイズの中央を確かめていない：いちばん安いサイズだけの値下げかもしれないので S に置かない
  if (t === 'S' && it.sizeUnseen) return 'A';
  return t;
}
export interface Final {
  V: number; S: number; /** 最安の記録を足したお得 D */ D: number; tier: Tier; reason: string; short: string;
  /** 普段の価格の根拠が弱い（割引率を出さない）。どの条件に当たったか */
  /** 定価で売る品で、相場との差を割引として扱わなかった */
  resale?: boolean;
  weak?: WeakKind;
  /** 十分な履歴（Amazon だけでも S・A の候補にした） */
  strong?: boolean;
  /** ゲーム版：発売直後の割引（S・A に入れず、印を付ける） */
  launch?: boolean;
}

export type WeakKind = 'spread' | 'marketSolo' | 'marketFar' | 'amzThin';
export const WEAK_REASON = '比べた元の価格が怪しい';
/** 大きな割引（LOWER_REAL 以上）なのに B に置いた品の理由。レビューが LOWER_FEW_REVIEWS 件未満か、比べられた店が 1 つ */
export const LOWER_REAL = 0.3;
export const LOWER_FEW_REVIEWS = 10;
export const FEW_REVIEWS_REASON = 'レビューがまだ少ない';
export const ONE_SHOP_REASON = '比べられた店が1つだけ';
/** 下げた理由に差し替えてよい理由（よいことだけを言う文。旧モデル・評価が弱いなどの注意は差し替えない） */
const GOOD_REASONS = new Set(['過去いちばん安い', '高評価の売れ筋が本物の値下げ', '本物の値下げ', 'ニッチ分野の上位品が本物の値下げ', '最新モデルが本物の値下げ', '他店の相場よりはっきり安い']);
export const RESALE_REASON = '定価で売る品（値下げではない）';
/** 普段の価格の根拠が弱いか（TRAP は除く。TRAP は TRAP として出す） */
export function weakEvidence(it: Pick<Scored, 'm' | 'reviews' | 'shops'>, cfg: ScoringConfig = DEFAULT_SCORING): WeakKind | null {
  const m = it.m, w = cfg.weak;
  if (!w.on || m.trap || m.real <= 0) return null;
  const solo = (it.shops ?? 1) <= 1;
  if (m.usualSrc === 'history' && solo && it.reviews === 0 && m.low > 0 && m.high / m.low >= w.spread) return 'spread';
  if (m.usualSrc === 'market' && solo && m.real > w.marketSoloMaxReal) return 'marketSolo';
  if (m.usualSrc === 'market' && m.real > cfg.marketOnlyMaxReal) return 'marketFar';
  return thinAmz(it, cfg);
}

/** 1 店で大きな割引（thinReal 以上）なのに、その「普段の価格」で Amazon 本体が実際に売っていた日が少ない（直近 thinWindow 日で thinDays 日未満）。
 *  Keepa の裏付けが無い品も当たる。十分な履歴（strong）の品にも効く */
export function thinAmz(it: Pick<Scored, 'm' | 'shops'>, cfg: ScoringConfig = DEFAULT_SCORING): WeakKind | null {
  const m = it.m, w = cfg.weak;
  if (!w.on || m.trap || w.thinReal === undefined || (it.shops ?? 1) > 1 || m.real < w.thinReal) return null;
  return (m.ev?.in120 ?? 0) >= (w.thinDays ?? 30) ? null : 'amzThin';
}

/** カードに出す短い理由の上限（全角）。幅 320px の 2 列でも 2 行に収まる長さ */
export const SHORT_MAX = 16;
const SHORT: [RegExp, string][] = [
  [/^セール直前の\d+週間だけ値上げしてから値下げ$/, '直前に値上げ→値下げ'],
  [/^参考価格が高いだけ.*$/, '参考価格だけ高い'],
  [/^割引は大きいが、レビューの評価が弱い$/, '割引大・評価が弱い'],
  [/^ニッチ分野の上位品が本物の値下げ$/, 'ニッチ上位品が値下げ'],
  [/^割引は小さめだが、高評価の定番$/, '高評価の定番・小幅値下げ'],
  [/^(最安値|安い)だが(.+)$/, '$1だが$2']
];
/** カード用の短い理由：括弧の補足を外し、長い文は決まった短文に。それでも長ければ読点の前まで */
export function shortReason(reason: string): string {
  let s = reason;
  for (const [re, to] of SHORT) if (re.test(s)) { s = s.replace(re, to); break; }
  s = s.replace(/（[^）]*）/g, '').trim();
  if ([...s].length > SHORT_MAX) s = s.split('、')[0];
  return [...s].slice(0, SHORT_MAX).join('');
}

/** 同じジャンルの中での位置（同類比 V）を足して、総合スコアと Tier を決める */
export function finalize(items: Scored[], cfg: ScoringConfig = DEFAULT_SCORING): Map<number, Final> {
  if (cfg.rank) return cfg.rank(items, cfg);
  const byGenre = new Map<string, number[]>();
  const base = (s: Scored) => 0.5 * s.m.D + 0.5 * s.m.Q;
  // 最安の記録はお得 D に足す（総合点と同類比 V に効く）。Tier の足切りと理由文は加点前の D で見る
  // 普段の価格の根拠が弱い品は、割引 0（お得 D 0・最安の記録なし）として採点する
  const weakOf = new Map<number, WeakKind>();
  const resaleOf = new Set<number>();
  const plain = items.map((it0) => {
    const strong = strongOf(it0, cfg);
    const it = strong ? { ...it0, strong, soloS: soloSOf(it0, cfg), reviews: Math.max(it0.reviews, it0.m.ev?.rc ?? 0) } : { ...it0, strong: false, soloS: false };
    if (it.resale && it.m.usualSrc === 'market' && it.m.real > 0) {
      resaleOf.add(it.id);
      const { rec: _rec, ...rest } = it.m;
      return { ...it, m: { ...rest, real: 0, D: 0 } };
    }
    const k = it.strong ? thinAmz(it, cfg) : weakEvidence(it, cfg);
    if (!k) return it;
    weakOf.set(it.id, k);
    const { rec: _rec, ...rest } = it.m;
    return { ...it, m: { ...rest, real: 0, D: 0 } };
  });
  const boosted = plain.map((it) => ({ ...it, raw: it.m, m: { ...it.m, D: clamp(it.m.D + recBonus(it.m, cfg)) } }));
  for (const it of boosted) byGenre.set(it.genre, [...(byGenre.get(it.genre) ?? []), base(it)]);

  const w = cfg.weights;
  const out = new Map<number, Final>();
  const pre: { it: (typeof boosted)[number]; V: number; S: number; t0: Tier }[] = [];
  for (const it of boosted) {
    const peers = byGenre.get(it.genre)!;
    const b = base(it);
    // 比較相手が少ないジャンルは真ん中（50）に寄せる
    const rawPct = peers.length > 1 ? (peers.filter((x) => x < b).length / (peers.length - 1)) * 100 : 50;
    const peer = 50 + (rawPct - 50) * Math.min(1, (peers.length - 1) / 5);
    const adj = it.ser === 'old' ? (it.m.real >= 0.3 ? -5 : -15) : it.ser === 'new' ? 5 : 0;
    const V = clamp(peer + adj);
    const S = w.D * it.m.D + w.Q * it.m.Q + w.P * it.m.P + w.V * V + yenBonus(it.m, cfg);
    pre.push({ it, V, S, t0: capTier(tierOf(it.m, S, cfg, it.raw.D), it, cfg) });
  }
  // S・A は枠で決める（毎回、組み立てのたびに数える）。母数は TRAP を除いた全品。
  //  S：総合点の上位 sShare。候補は実質割引 sMinReal 以上・普段の価格が履歴由来・2 店以上・レビューあり・評価とお得の足切りを通る品
  //  A：同じ母数で上位 aShare まで（S を含む）。候補は実質割引 minReal 以上で、足切りを通る品
  // 候補が枠より少なければ、その分 S・A を減らす（下の品で埋めない）。枠から漏れた品は B
  const c = cfg.tier;
  const pool = pre.filter((x) => x.t0 !== 'T');
  const sSlots = Math.round(pool.length * c.sShare);
  const aSlots = Math.round(pool.length * c.aShare);
  const okA = (x: (typeof pre)[number]) => x.t0 !== 'T' && x.t0 !== 'C' && x.it.raw.real >= c.minReal && x.it.raw.Q >= c.minQ
    && capTier('A', x.it, cfg) === 'A';
  const okS = (x: (typeof pre)[number]) => okA(x) && x.it.raw.real >= c.sMinReal && x.it.raw.D >= c.SminD
    && capTier('S', x.it, cfg) === 'S';
  const byS = [...pool].sort((a, b) => b.S - a.S);
  const sSet = new Set(byS.filter(okS).slice(0, sSlots).map((x) => x.it.id));
  const aSet = new Set(byS.filter((x) => okA(x) && !sSet.has(x.it.id)).slice(0, Math.max(0, aSlots - sSet.size)).map((x) => x.it.id));
  for (const { it, V, S, t0 } of pre) {
    const tier: Tier = t0 === 'T' || t0 === 'C' ? t0 : sSet.has(it.id) ? 'S' : aSet.has(it.id) ? 'A' : t0 === 'S' || t0 === 'A' ? 'B' : t0;
    const weak = weakOf.get(it.id);
    const resale = resaleOf.has(it.id);
    const reason = resale ? RESALE_REASON : weak ? WEAK_REASON
      : tier !== 'T' && it.virtual ? 'サービス・チャージ類（物の値下げではない）'
      : tier !== 'T' && it.accessory ? '特定の製品向けの付属品'
      : reasonOf(it.raw, it.ser, tier, it.reviews, cfg);
    // 大きな割引なのに B に置いた品は、よい理由の代わりに下げた理由を短く出す（-55% が B で -10% が A に並んでも分かるように）
    const lower = tier === 'B' && GOOD_REASONS.has(reason) && !weak && !resale && !it.virtual && !it.accessory && !it.raw.trap && it.raw.real >= LOWER_REAL
      ? (it.reviews < LOWER_FEW_REVIEWS ? FEW_REVIEWS_REASON : (it.shops ?? 1) < 2 ? ONE_SHOP_REASON : null) : null;
    const why = lower ?? reason;
    out.set(it.id, { V, S, D: it.m.D, tier, reason: why, short: shortReason(why), ...(weak ? { weak } : {}), ...(resale ? { resale } : {}), ...(it.strong ? { strong: true } : {}) });
  }
  return out;
}

/**
 * Amazon（Keepa）の価格の信用：同じ日の相場（Yahoo! などの出品の中央値）の TRUST_MAX_RATIO 倍を超える価格は、
 * 包装違い・出品者の言い値などで当てにならないので、普段の価格・履歴・割引・記録の計算から外す（実データで 4.5〜17.9 倍の物があった）
 */
export const TRUST_MAX_RATIO = 3;
export const trustCap = (marketMedian: number | undefined, k = TRUST_MAX_RATIO): number => (marketMedian && marketMedian > 0 ? marketMedian * k : Infinity);
/** 履歴から、上限を超える日を外す。外した日数も返す */
export function dropUntrusted(hist: [number, number][], cap: number): { hist: [number, number][]; dropped: number } {
  if (!Number.isFinite(cap)) return { hist, dropped: 0 };
  const kept = hist.filter(([, p]) => p <= cap);
  return { hist: kept, dropped: hist.length - kept.length };
}

export const STABLE_DAYS = 21;
export const STABLE_WINDOW = 28;
export const STABLE_HI = 1.06;
export const STABLE_BAND = 0.03;
export const LIST_CAP_RATIO = 1.2;
/** 本と音楽 CD は定価で売るもの（再販売価格維持の対象）なので、普段の価格は定価まで。DVD・ゲームは対象外 */
export const LIST_CAP_BOOK = 1.0;
export function isBookGenre(rootGenre: string | null | undefined, leaf?: string | null, title?: string | null): boolean {
  if (rootGenre === '本') return true;
  const r = rootGenre ?? '', l = leaf ?? '', t = title ?? '';
  if (r !== 'CD' && !(r === 'CD・DVD' && /CD|音楽/.test(l))) return false;
  return !/DVD|Blu-?ray|ブルーレイ|\bBD\b|映像/i.test(`${l} ${t}`);
}
export const listCapOf = (list: number | undefined, ratio = LIST_CAP_RATIO) => (list && list > 0 ? list * ratio : undefined);
/** 上限に使う参考価格：Amazon（Keepa）の参考価格。無ければ他店の参考価格の中央値（相場の 3 倍を超える物は除く） */
export function listBaseOf(amazonList: number | undefined, others: (number | undefined | null)[], cap: number): number | undefined {
  if (amazonList && amazonList <= cap) return amazonList;
  const xs = others.filter((x): x is number => !!x && x > 0 && x <= cap).sort((a, b) => a - b);
  return xs.length ? xs[Math.floor((xs.length - 1) / 2)] : undefined;
}

// 普段の価格の上限：今日の複数店の相場（出品 USUAL_CAP_MIN_OFFERS 件以上のときの中央値）の USUAL_CAP_RATIO 倍
export const USUAL_CAP_RATIO = 1.5;
export const USUAL_CAP_MIN_OFFERS = 2; // 出品 1 件の「相場」は 1 店の値段なので、上限には使わない
export const usualCapOf = (marketMedian: number | undefined, offersN: number, k = USUAL_CAP_RATIO) =>
  marketMedian && marketMedian > 0 && offersN >= USUAL_CAP_MIN_OFFERS ? marketMedian * k : undefined;

// 出品者 1 人・レビューが少ない日の、相場より大きく高い価格は信用しない（Amazon 3 倍ルールの一般化）。
// 吊り上げが効くのは出品者が 1 人だけの日なので、そこだけを外す。物差しは usualCapOf と同じく今日の複数店の相場
export const SOLO_MAX_RATIO = 2;
/** 履歴の日を外すのは、今日の出品が 3 件以上で相場が当てになるときだけ（上限より慎重に） */
export const SOLO_MIN_OFFERS = 3;
export const SOLO_MAX_REVIEWS = 5;
export interface DayInfo { offers: number; reviews: number }
export function dropSolo(
  hist: [number, number][], days: Map<number, DayInfo>, marketMedian: number | undefined, offersN: number,
  fallback: DayInfo, k = SOLO_MAX_RATIO
): { hist: [number, number][]; dropped: number } {
  if (!marketMedian || marketMedian <= 0 || offersN < SOLO_MIN_OFFERS) return { hist, dropped: 0 };
  const cap = marketMedian * k;
  const kept = hist.filter(([d, p]) => {
    if (p <= cap) return true;
    const info = days.get(d) ?? fallback; // 自前の記録が無い日（Keepa で埋めた日など）は 1 店だけの記録
    return !(info.offers <= 1 && info.reviews <= SOLO_MAX_REVIEWS);
  });
  return { hist: kept, dropped: hist.length - kept.length };
}

// offers_daily の 1 日分（売り手ごとの行）から、その日の出品数とレビュー数をまとめる
export function dayInfoOf(rows: { day: string; offers_n: number | null; reviews: number | null }[], toIndex: (day: string) => number): Map<number, DayInfo> {
  const m = new Map<number, DayInfo>();
  for (const r of rows) {
    const d = toIndex(r.day);
    const cur = m.get(d) ?? { offers: 0, reviews: 0 };
    m.set(d, { offers: cur.offers + (r.offers_n ?? 1), reviews: Math.max(cur.reviews, r.reviews ?? 0) });
  }
  return m;
}
