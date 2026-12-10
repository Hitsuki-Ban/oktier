-- Amazon の親 ASIN（サイズ・色違いをまとめる親。Keepa の product 応答の parentAsin、追加のトークンなし）。
-- 服・バッグ・靴は、同じ親の行を組み立てで 1 行にまとめる（まとめはメモリ上で行うので索引は作らない。D1 の書き込みを増やさない）。
-- 既存の品は次の取り直しで埋まる
ALTER TABLE products ADD COLUMN parent_asin TEXT;
