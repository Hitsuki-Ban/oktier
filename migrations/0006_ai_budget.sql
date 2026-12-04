-- OpenAI の 1 日（UTC）の枠。呼ぶ前に見込みを reserved に予約し、呼んだ後に実績を used に足して予約を戻す。
-- 枠（pool）：hard = gpt-6.1-sol＋gpt-6-luna（無料 1M/日）、bulk = gpt-5.6-luna（無料 10M/日）。Worker も Actions の巡回も本番のこの表を直接見る
CREATE TABLE IF NOT EXISTS ai_budget (
  day      TEXT    NOT NULL,            -- UTC の日付 YYYY-MM-DD
  pool     TEXT    NOT NULL,
  used     INTEGER NOT NULL DEFAULT 0,  -- 実績（入力＋出力。推論・キャッシュ込み）
  reserved INTEGER NOT NULL DEFAULT 0,  -- 呼び出し中の見込み
  calls    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, pool)
);
