-- お買い得Tier 初期スキーマ
-- 価格は円（整数）。日付は JST の 'YYYY-MM-DD'、時刻は UNIX 秒。

-- 商品（JAN で同一性を取る。JAN が無い商品は追跡しない）
CREATE TABLE products (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  jan           TEXT NOT NULL UNIQUE,
  title         TEXT NOT NULL,
  image         TEXT,
  root_genre    TEXT,          -- 探索の起点にした大ジャンル（チップ表示用）
  leaf_genre    TEXT,          -- ショップの細かいジャンル名
  first_seen    INTEGER NOT NULL,
  last_refresh  INTEGER NOT NULL DEFAULT 0,
  hist          TEXT NOT NULL DEFAULT '[]',  -- [[日インデックス, 実質最安(ポイント込み)], ...] 最大 200 日
  metrics       TEXT,                        -- 商品単体で決まる指標（D/Q/P の素、TRAP など）
  card          TEXT,                        -- 画面に出すカードの JSON（Tier 以外）
  ai            TEXT,                        -- OpenAI で作ったタグ・説明・新旧モデル判定
  ai_at         INTEGER,
  ser           TEXT,          -- 'new' 最新モデル / 'old' 旧モデル（後継機あり） / NULL 不明
  asin          TEXT
);
CREATE INDEX products_refresh ON products(last_refresh);

-- ショップ別の日次スナップショット（その日いちばん安かった出品）
CREATE TABLE offers_daily (
  product_id    INTEGER NOT NULL,
  day           TEXT NOT NULL,
  shop          TEXT NOT NULL,          -- 'r' 楽天 / 'y' Yahoo! / 'a' Amazon
  price         INTEGER NOT NULL,
  points        INTEGER NOT NULL,
  ship          INTEGER NOT NULL,
  ship_known    INTEGER NOT NULL,
  list_price    INTEGER,                -- 参考価格（メーカー希望小売価格など）
  regular_price INTEGER,                -- そのショップの通常価格
  url           TEXT,
  rating        REAL,
  reviews       INTEGER,
  offers_n      INTEGER,
  market_median INTEGER,                -- 同じ JAN の出品の中央値（普段価格の代わり）
  PRIMARY KEY (product_id, day, shop)
);

-- ランキング（人気 P の素）
CREATE TABLE rank_daily (
  product_id  INTEGER NOT NULL,
  day         TEXT NOT NULL,
  genre_id    TEXT NOT NULL,
  rank        INTEGER NOT NULL,
  PRIMARY KEY (product_id, day, genre_id)
);

-- 楽天の商品コード → JAN の解決結果（同じ物を何度も解決しない）
CREATE TABLE rakuten_codes (
  item_code   TEXT PRIMARY KEY,
  product_id  INTEGER,                  -- NULL = JAN が見つからなかった
  checked_at  INTEGER NOT NULL
);

-- セール期間の手がかり（出品に付いているセール価格・ポイント倍率の期間）
CREATE TABLE sale_signals (
  day       TEXT NOT NULL,
  shop      TEXT NOT NULL,
  start_at  INTEGER NOT NULL,
  end_at    INTEGER NOT NULL,
  n         INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (day, shop, start_at, end_at)
);

-- 判定したセール（自動検出、または管理 API で手動登録）
CREATE TABLE sale_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  shop        TEXT,
  start_at    INTEGER NOT NULL,
  end_at      INTEGER,                  -- NULL = 終了時刻が分からない（値下がり指数だけで検出）
  source      TEXT NOT NULL,            -- 'period' / 'index' / 'manual'
  confidence  REAL NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- 市場全体の値下がり指数（追跡中の商品のうち、普段より 1 割以上安い物の割合）
CREATE TABLE market_daily (
  day         TEXT PRIMARY KEY,
  tracked     INTEGER NOT NULL,
  discounted  INTEGER NOT NULL
);

-- 「アリ」投票
CREATE TABLE votes (
  product_id  INTEGER NOT NULL,
  voter       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (product_id, voter)
);

-- 探索の進み具合など
CREATE TABLE crawl_state (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
