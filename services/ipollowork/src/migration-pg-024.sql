CREATE TABLE IF NOT EXISTS wechat_channels_pending (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  state_hash TEXT NOT NULL UNIQUE,
  preauth_hash TEXT NOT NULL UNIQUE,
  launch_secret TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','processing','connected','failed')),
  expires_at BIGINT NOT NULL,
  account_id TEXT
);
CREATE INDEX IF NOT EXISTS wechat_channels_pending_owner ON wechat_channels_pending(user_id, expires_at);
CREATE INDEX IF NOT EXISTS wechat_channels_pending_expiry ON wechat_channels_pending(expires_at);

CREATE TABLE IF NOT EXISTS wechat_channels_connections (
  app_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  nickname TEXT NOT NULL,
  scopes INTEGER[] NOT NULL,
  credentials TEXT NOT NULL,
  authorized_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS wechat_channels_connections_owner ON wechat_channels_connections(user_id);
