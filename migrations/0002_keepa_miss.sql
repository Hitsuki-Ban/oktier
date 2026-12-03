-- Keepa（Amazon）で見つからなかった JAN。30 日は Keepa を呼ばない（見つからなくても 1 トークンかかるため）
CREATE TABLE keepa_miss (
  jan        TEXT PRIMARY KEY,
  checked_at INTEGER NOT NULL
);
