-- Insiderview AI Market-Tape Daily Free Quota + Paid Credits Wallet (Server-Side Tamper-Proof)

CREATE TABLE IF NOT EXISTS ai_daily_quota (
  subject_key TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (subject_key, day_utc)
);

CREATE INDEX IF NOT EXISTS idx_ai_daily_quota_day ON ai_daily_quota(day_utc);

CREATE TABLE IF NOT EXISTS user_ai_wallet (
  user_id TEXT PRIMARY KEY,
  paid_credits INTEGER NOT NULL DEFAULT 0,
  total_purchased INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_credit_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  payment_ref TEXT UNIQUE,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_credit_ledger_user ON ai_credit_ledger(user_id, created_at_ms DESC);
