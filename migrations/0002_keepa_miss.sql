-- Keepa（Amazon）で見つからなかった JAN。KEEPA_MISS_DAYS（既定 7 日）は Keepa を呼ばない（見つからなくても 1 トークンかかるため）
CREATE TABLE keepa_miss (
  jan        TEXT PRIMARY KEY,
  checked_at INTEGER NOT NULL
);
