-- 0008 の bulk（gpt-5.6-luna）を、OpenAI の管理画面の数字に合わせて足し直す（1 度だけ当たる）。
-- 管理画面（12/4 13:38 UTC 時点）：gpt-5.6-luna 4,309,986。その後の 13:47 の巡回（予約制より前のコード）で 247,534。合わせて 4,557,520。
-- 0008 ではログからの見込み 4,362,024 を入れたので、差の 195,496 を足す。hard（1,562,687 ＋ 13:47 の回の sol 20,425 ＝ 1,583,112）は 0008 のまま。
UPDATE ai_budget SET used = used + 195496 WHERE day = '2026-12-04' AND pool = 'bulk';
UPDATE ai_usage SET input = input + 195496 WHERE day = '2026-12-04' AND model = 'gpt-5.6-luna';
