-- お買い得Tier 初期スキーマ
-- 価格は円（整数）。日付は JST の 'YYYY-MM-DD'、時刻は UNIX 秒。

-- 品目（売り手をまたいで同じ物と分かる ID で同一性を取る。通販ドメインでは JAN）
CREATE TABLE products (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  item_key      TEXT NOT NULL UNIQUE,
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

-- 売り手別の日次スナップショット（その日いちばん安かった出品）
CREATE TABLE offers_daily (
  product_id    INTEGER NOT NULL,
  day           TEXT NOT NULL,
  seller        TEXT NOT NULL,          -- 通販ドメインでは 'r' 楽天 / 'y' Yahoo! / 'a' Amazon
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
  market_median INTEGER,                -- 同じ品目の出品の中央値（普段価格の代わり）
  PRIMARY KEY (product_id, day, seller)
);

-- ランキング（人気 P の素）
CREATE TABLE rank_daily (
  product_id  INTEGER NOT NULL,
  day         TEXT NOT NULL,
  genre_id    TEXT NOT NULL,
  rank        INTEGER NOT NULL,
  PRIMARY KEY (product_id, day, genre_id)
);

-- 探索元のコード → 品目の解決結果（同じ物を何度も解決しない）
CREATE TABLE source_codes (
  code        TEXT PRIMARY KEY,
  product_id  INTEGER,                  -- NULL = 品目の ID が見つからなかった
  checked_at  INTEGER NOT NULL
);

-- セール期間の手がかり（出品に付いているセール価格・ポイント倍率の期間）
CREATE TABLE sale_signals (
  day       TEXT NOT NULL,
  origin    TEXT NOT NULL,            -- 手がかりの出どころ（通販ではショップ）
  start_at  INTEGER NOT NULL,
  end_at    INTEGER NOT NULL,
  n         INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (day, origin, start_at, end_at)
);

-- 判定したセール（自動検出、または管理 API で手動登録）
CREATE TABLE sale_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  origin      TEXT,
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
