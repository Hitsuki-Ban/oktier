-- 多言語の土台（フェーズ 1a）：商品の名前・タグ・説明・仕様などを言語ごとに持つ表。
-- まだ空のまま。読む・書く処理は後のフェーズで足す。
-- src_lang = 訳の元の言語、src_hash = 元の文のハッシュ（元が変わったら訳し直す目印）
CREATE TABLE IF NOT EXISTS product_i18n (
  product_id INTEGER NOT NULL,
  lang       TEXT    NOT NULL,
  src_lang   TEXT    NOT NULL,
  src_hash   TEXT    NOT NULL,
  name       TEXT,
  tags       TEXT,      -- JSON の配列
  descr      TEXT,
  specs      TEXT,      -- JSON
  model      TEXT,
  tv         INTEGER,   -- 訳の版（プロンプトや訳し方を変えたら上げる）
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (product_id, lang)
);
CREATE INDEX IF NOT EXISTS idx_product_i18n_lang_updated ON product_i18n (lang, updated_at);
