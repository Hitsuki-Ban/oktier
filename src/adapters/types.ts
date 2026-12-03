// データ源アダプタの共通インターフェース。
// 新しいショップや有料の価格履歴 API（Keepa など）は、このインターフェースを実装して
// adapters/index.ts の一覧に足すだけで取得・スコアリングに入る。

export type ShopKey = 'r' | 'y' | 'a';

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

/** 価格履歴（Keepa のように過去分を持つデータ源だけが返す） */
export interface PricePoint { t: number; price: number }

export interface ShopAdapter {
  key: ShopKey;
  name: string;
  /** JAN で同じ商品の出品を集める */
  offersByJan(jan: string): Promise<Offer[]>;
  /** キーワード検索（JAN 解決用） */
  search?(query: string, limit: number): Promise<Offer[]>;
  /** ジャンル別ランキング（探索用） */
  ranking?(genreId: string): Promise<RankedItem[]>;
  /** 過去の価格履歴 */
  history?(jan: string): Promise<PricePoint[]>;
}

export const effective = (o: Pick<Offer, 'price' | 'points' | 'ship'>, withPoints = true): number =>
  o.price - (withPoints ? o.points : 0) + o.ship;
