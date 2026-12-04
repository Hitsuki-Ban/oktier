-- OpenAI のトークン（入力＋出力）を UTC の日・モデルごとに数える。1 日の上限（OPENAI_DAILY_BUDGET*）の判定に使う
CREATE TABLE ai_usage (
  day    TEXT NOT NULL,   -- UTC の日付 YYYY-MM-DD
  model  TEXT NOT NULL,
  calls  INTEGER NOT NULL DEFAULT 0,
  input  INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, model)
);
