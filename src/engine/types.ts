// エンジン（ドメイン非依存）とドメイン（通販・ゲームセールなど）の境界。
//
// エンジンは「売り手ごとの価格」「相場」「評価」「順位」「セール期間の手がかり」だけを見て、
// お得度・Tier・TRAP・セール期間を決める。ショップ名・JAN・API の形は知らない。
// 新しいドメインは Domain を実装して src/domain.ts で選ぶだけでよい。
import type { ScoringConfig } from './scoring';

/** 売り手 1 つ分の、いちばん安い出品（ショップ、ストア、プラットフォームなど） */
export interface SellerBest {
  seller: string;        // 売り手の ID（'r' / 'y' / 'steam' など）
  label: string;         // 画面に出す短い名前
  price: number;         // 本体価格
  points: number;        // 還元（ポイントなど。円換算）
  ship: number;          // 送料など上乗せ分
  shipKnown: boolean;
  url: string;
  listPrice?: number;    // 参考価格・定価
  regularPrice?: number; // その売り手の通常価格
  rating?: number;
  reviews?: number;
  offersN: number;
  /** 価格のもとになったデータの時刻（UNIX 秒。Amazon は Keepa の最終更新、ほかは取得時刻） */
  at?: number;
}

export const effective = (s: Pick<SellerBest, 'price' | 'points' | 'ship'>, withPoints = true): number =>
  s.price - (withPoints ? s.points : 0) + s.ship;

/** セール期間の手がかり（出品に付いていたセール価格・キャンペーンの期間） */
export interface PeriodHint { source: string; start: number; end: number }

/** 商品の事実（AI 補足の入力）。項目ごとに値と出どころ（「Amazon」「Yahoo!」）を持つ */
export type Detail = Partial<Record<DetailKey, { v: string; src: string }>>;
export type DetailKey = 'brand' | 'maker' | 'model' | 'part' | 'group' | 'category' | 'features' | 'desc' | 'color' | 'size';

/** ドメインが 1 品目について集めてくる情報 */
export interface Collected {
  sellers: SellerBest[];       // 実質価格の安い順
  /** 売り場から消えた（ゲーム版：検索を最後までなめて、セール中に無かった）。カードを外して一覧に出さない */
  gone?: boolean;
  marketMedian?: number;       // 出品価格の中央値（履歴が無いうちの普段価格の代わり）
  otherMedian?: number;        // Amazon 以外の出品価格の中央値（Amazon の価格を信用するかの物差し）
  packQty?: number;            // 比べている出品が何個分か（1 個の出品が無く、まとめ売りだけのとき）
  /** 比べている出品 1 つの中身の量（全部で。500ml×24 本なら 12000ml）。読めたときだけ */
  content?: { n: number; u: string };
  regular?: number;            // 売り手の「通常価格」の中央値
  listPrice?: number;          // 参考価格
  rating?: number;
  reviews: number;
  /** 発売日（UNIX 秒。ゲーム版：発売直後の割引に印を付けるため） */
  released?: number;
  /** ゲーム版だけ：Steam のタグ ID・評価の言葉・レビューの付き方の気になる点の数（0〜2） */
  game?: { tags?: number[]; reviewWord?: string; trust?: number };
  title?: string;
  image?: string;
  leafGenre?: string;
  rootGenre?: string;
  description?: string;
  periods: PeriodHint[];
  /** 価格は取らないが、画面のポップアップに出す検索リンクなど */
  links?: { label: string; url: string }[];
  /** 売り手が持っている過去の日ごとの価格 [日の始まりの UNIX 秒, 価格]。自前の記録が無い日の穴埋めに使う */
  past?: [number, number][];
  /** 履歴を持つデータ源（Keepa）が返した期間の始まり（UNIX 秒）。この日から後の、自前で観測していない日は毎回作り直す */
  pastFrom?: number;
  /** Amazon（Keepa）の裏付け：売れた形跡・レビュー数と、Amazon 本体の価格があった日（日の始まりの UNIX 秒） */
  amz?: { d30?: number; d90?: number; d180?: number; rc?: number; r?: number; body?: boolean; sold?: number[]; ownDays: number[] };
  /** Amazon の ASIN（Keepa で見つかったとき） */
  asin?: string;
  /** 価格の守りの内訳（確かめる用）：過去の日の出どころの日数、今の Amazon の出品者価格を外したか */
  guard?: { own: number; sellerOk: number; sellerWeakKept: number; dropped: number; sellerDays: number[]; weakNowDropped?: true };
  /** 商品の事実（ブランド・型番・特徴など）。AI 補足の入力にする */
  detail?: Detail;
  /** Amazon の長期の価格の要約（JSON の元。表示だけ）。Amazon の出品を比べているときだけ */
  long?: Record<string, unknown>;
  /** Amazon の親 ASIN（サイズ・色違いをまとめる親） */
  parentAsin?: string;
}

/** 探索で見つかった候補（まだ品目の同一性が決まっていない） */
export interface Candidate {
  code: string;      // 探索元での ID（重複解決を避けるために覚えておく）
  title: string;
  price: number;
  genreId: string;
  rank?: number;     // ランキングの順位（ランキング以外から見つけた候補には無い）
}

/** broad = 総合ランキングのように、ジャンル名として表示に使えない起点 */
export interface Genre { id: string; name: string; broad?: boolean }

export interface Domain {
  id: string;
  /** 探索で巡回するジャンル */
  genres: Genre[];
  /** 探索と価格取得に必要なキーが揃っているか */
  canDiscover: boolean;
  canCollect: boolean;
  /** ジャンルのランキングなどから候補を集める。visit = そのジャンルを何回目に回るか（検索語の順番に使う） */
  discover(genreId: string, visit?: number): Promise<Candidate[]>;
  /**
   * 目玉枠：最近大きく値下がりした物を、ジャンルを問わず集める（Keepa Deals など）。
   * known で、もう調べた探索元の ID を除く。checked = 今回調べた探索元の ID（次から除くために覚える）
   */
  deals?(limit: number, known: (codes: string[]) => Promise<Set<string>>, opts?: { pages?: number; tokens?: number; perItem?: number }): Promise<{ cands: Candidate[]; checked: string[] }>;
  /** この回に外部 API をどれだけ使ったか（ログ用） */
  usage?(): Record<string, unknown>;
  /** 確かめる用：JAN の出品をまとめずに返す */
  offers?(code: string): Promise<{ shop: string; price: number; ship: number; regularPrice?: number; listPrice?: number; title: string }[]>;
  /** 候補を、売り手をまたいで同じ物と分かる ID（JAN、ゲームの ID など）に解決する */
  resolve(c: Candidate): Promise<{ key: string; title: string } | undefined>;
  /** ID から売り手ごとの価格などを集める */
  /** rating：Amazon のレビュー数も取る（Keepa の rating=1。1 品 1 トークン増える） */
  collect(key: string, opts?: { rating?: boolean }): Promise<Collected>;
  /** セールの名前（手がかりの出どころと開始時刻から） */
  saleName(source: string | null, start: number): string;
  /**
   * offers_daily の書き方。'every'（既定）：毎日書く。'changes'：その日の行がまだ無く、売り手の前の日の行と中身が同じなら書かない
   * （ゲーム版：毎日の値段は products.hist にあり、offers_daily は 1 店の日の見分けにしか使わないため）
   */
  offersDaily?: 'every' | 'changes';
  /** スコアの調整（評価の尺度が違うドメインなど） */
  scoring?: Partial<ScoringConfig>;
  /** 実体のない物（サービス・チャージ・ギフト券など）か、特定の製品に依存する付属品か。無ければどちらも false */
  classify?(p: { title: string; leaf?: string | null; ai?: { virtual?: unknown; accessory?: unknown } | null }): { virtual: boolean; accessory: boolean };
}
