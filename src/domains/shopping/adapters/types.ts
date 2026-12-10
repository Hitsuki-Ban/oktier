// 通販ドメインのデータ源アダプタ（楽天・Yahoo!・Keepa）の共通インターフェース。
// 新しいショップや有料の価格履歴 API は、これを実装して domains/shopping/index.ts の一覧に足す。
import type { Detail } from '../../../engine/types';

export type ShopKey = 'r' | 'y' | 'a';

/** 過去の 1 日の価格の出どころ（Offer.past を参照） */
export const PAST = { own: 0, sellerOk: 1, sellerWeak: 2, drop: 3 } as const;
export type PastDay = [number, number] | [number, number, number];
/** 売れ筋順位の下がった回数（30・90・180 日）と、レビュー数（取ったときだけ） */
export interface AmzStats { d30?: number; d90?: number; d180?: number; rc?: number; r?: number; /** 今の価格が Amazon 本体 */ body?: boolean; /** 売れた日（売れ筋順位が良くなった日の始まりの UNIX 秒） */ sold?: number[] }

/** ある出品 1 件 */
export interface Offer {
  shop: ShopKey;
  title: string;
  url: string;
  price: number;          // 本体価格（税込）
  points: number;         // 通常会員が受け取れる付与ポイント（円換算）
  ship: number;           // 送料（不明なら見込み額）
  shipKnown: boolean;
  listPrice?: number;     // 参考価格（メーカー希望小売価格・定価）
  regularPrice?: number;  // そのショップの通常価格（セール価格の比較元）
  rating?: number;
  reviews?: number;
  jan?: string;
  image?: string;
  genreId?: string;
  genreName?: string;
  /** ショップの大ジャンル名（Yahoo! の第 1 階層など） */
  rootGenreName?: string;
  description?: string;
  /** セール価格・ポイント倍率の有効期間（UNIX 秒）。セール期間の判定に使う */
  period?: { start: number; end: number };
  /** この価格のもとになったデータの時刻（UNIX 秒）。Amazon は Keepa の最終更新。無ければ取得時刻 */
  at?: number;
  /**
   * 過去の日ごとの価格 [日の始まりの UNIX 秒, 円, 出どころ]（Keepa のように履歴を持つデータ源だけ）。
   * 出どころ：0・省略 = 本体、1 = 出品者価格（裏付けあり）、2 = 出品者価格（裏付けなし：Yahoo! の相場で確かめる）、3 = 使わない
   */
  past?: PastDay[];
  /** 長期の価格の要約（Keepa の全期間から。表示だけで採点には使わない） */
  long?: import('./keepa').LongSummary;
  /** Amazon の親 ASIN（サイズ・色違いをまとめる親。Keepa の parentAsin） */
  parent?: string;
  /** 今の価格が出品者価格だけで、裏付けが無い（Yahoo! の相場で確かめられなければ比べない） */
  weak?: boolean;
  /** 商品の事実（ブランド・型番・特徴など。出どころ付き） */
  detail?: Detail;
  /** Amazon（Keepa）の売れた形跡とレビュー数 */
  amz?: AmzStats;
  /** 何個分か（データ源が数を持つとき。無ければ商品名から読む） */
  qty?: number;
}

/** ランキング上の 1 件（探索の起点） */
export interface RankedItem {
  shop: ShopKey;
  itemCode: string;
  rank: number;
  title: string;
  genreId: string;
  offer: Offer;
}

export interface ShopAdapter {
  key: ShopKey;
  name: string;
  /** JAN で同じ商品の出品を集める */
  offersByJan(jan: string, opts?: { rating?: boolean }): Promise<Offer[]>;
  /** キーワード検索（JAN 解決用） */
  search?(query: string, limit: number): Promise<Offer[]>;
  /** ジャンル別ランキング（探索用） */
  ranking?(genreId: string): Promise<RankedItem[]>;
}
