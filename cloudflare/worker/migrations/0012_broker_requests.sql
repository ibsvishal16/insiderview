-- Insiderview Community Broker Integration Requests & Priority Voting (D1 Persistent)

CREATE TABLE IF NOT EXISTS broker_integration_requests (
  broker_key TEXT PRIMARY KEY,
  broker_name TEXT NOT NULL,
  vote_count INTEGER NOT NULL DEFAULT 1,
  last_platform TEXT NOT NULL DEFAULT 'web',
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_broker_integration_requests_votes
  ON broker_integration_requests(vote_count DESC, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS broker_request_votes (
  voter_key TEXT NOT NULL,
  broker_key TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (voter_key, broker_key)
);
