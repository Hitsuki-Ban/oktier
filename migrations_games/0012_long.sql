-- Amazon（Keepa）の長期の価格の要約（JSON、数百バイト）。表示だけで採点には使わない。
-- y1 = 直近 365 日の最安・その日・価格のあった日数・最安の 1.03 倍以内の日数・中央値、all = 全期間の最安・その日・最初の日、m0・m = 月ごとの最安（最大 60 か月）
-- 取り直しの UPDATE で同じ文に入れる（行は増やさない）。0011 は服・靴の作り直し（parent_asin）が使う
ALTER TABLE products ADD COLUMN long TEXT;
