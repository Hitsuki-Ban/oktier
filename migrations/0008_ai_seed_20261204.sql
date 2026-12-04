-- 12/4（UTC）の、予約制（#53）より前の OpenAI の使用量を下限として入れる（今日の残りを 0 から数えないように）。1 度だけ当たる。
-- 値：gpt-6.1-sol・gpt-6-luna は OpenAI の管理画面（13:39 UTC 頃）の数字、sol にはその後の 13:47 の巡回の 20,425 を足した。
--     gpt-5.6-luna は巡回ログの合計 3,869,490 ＋ 13:47 の巡回 247,534 ＋ 使用量を出していない 01:03 の回の見込み 245,000。
-- 入力と出力の内訳は分からないので input に合計を入れる。ai_budget は足す（この時点の行は予約制が数えた 14:03 以降の分だけ）
INSERT INTO ai_usage (day, model, calls, input, output) VALUES
  ('2026-12-04', 'gpt-6.1-sol', 0, 1081439, 0),
  ('2026-12-04', 'gpt-6-luna', 0, 501673, 0),
  ('2026-12-04', 'gpt-5.6-luna', 0, 4362024, 0)
ON CONFLICT(day, model) DO UPDATE SET input = ai_usage.input + excluded.input;
INSERT INTO ai_budget (day, pool, used, reserved, calls) VALUES
  ('2026-12-04', 'hard', 1583112, 0, 0),
  ('2026-12-04', 'bulk', 4362024, 0, 0)
ON CONFLICT(day, pool) DO UPDATE SET used = ai_budget.used + excluded.used;
