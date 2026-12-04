-- OpenAI の公式の使用量（組織の completions usage）と、こちらの記録（ai_usage）の照合。巡回 1 回につき 1 度、UTC の日・モデル別に書く。
-- diff = 公式（入力＋出力）−こちら（入力＋出力）。正なら記録漏れ（その日の枠の使用量は大きい方を使う）
CREATE TABLE IF NOT EXISTS ai_reconcile (
  day         TEXT    NOT NULL,   -- UTC の日付 YYYY-MM-DD
  model       TEXT    NOT NULL,
  off_input   INTEGER NOT NULL,   -- 公式：入力トークン（キャッシュ込み）
  off_output  INTEGER NOT NULL,   -- 公式：出力トークン（推論込み）
  off_calls   INTEGER NOT NULL,   -- 公式：リクエスト数
  our_input   INTEGER NOT NULL,   -- こちら：ai_usage の入力
  our_output  INTEGER NOT NULL,   -- こちら：ai_usage の出力
  our_calls   INTEGER NOT NULL,
  diff        INTEGER NOT NULL,
  pool        TEXT,               -- 枠（hard・bulk。どちらでもないモデルは NULL）
  checked_at  INTEGER NOT NULL,   -- 照合した時刻（UNIX 秒）
  PRIMARY KEY (day, model)
);
