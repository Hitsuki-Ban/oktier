-- 服・バッグ・靴の S/A 候補の、サイズ・色違いの値段（1 日 1 回、Keepa で最大 10 個）。
-- 表示の値段（price）の 1.1 倍以内で買える物（ok）が、値段の分かる物（priced）の半分に満たなければ「一部サイズのみ」で B まで
CREATE TABLE IF NOT EXISTS size_check (
  product_id  INTEGER PRIMARY KEY,
  checked_at  INTEGER NOT NULL,   -- 調べた時刻（UNIX 秒）
  price       INTEGER NOT NULL,   -- 比べた表示の値段（円）
  asin        TEXT,               -- この品の Amazon の子 ASIN（無ければ NULL）
  kids        TEXT,               -- サイズ・色違いの子の ASIN（JSON 配列）。kids_at から 7 日は取り直さない
  kids_at     INTEGER,
  priced      INTEGER NOT NULL,   -- 値段の分かった子（この品を含む）
  ok          INTEGER NOT NULL,   -- そのうち表示の値段の 1.1 倍以内
  sample      TEXT,               -- 見た子の値段（JSON [[ASIN, 円, "サイズ: … / カラー: …"], …]。画面には出さない）
  tokens      INTEGER NOT NULL    -- この回に使った Keepa のトークン
);
