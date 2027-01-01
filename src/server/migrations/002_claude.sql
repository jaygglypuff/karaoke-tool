-- Covers made outside the ACE API (by Claude through the ACE Music connector, or by hand).
ALTER TABLE covers ADD COLUMN origin text NOT NULL DEFAULT 'api', ADD COLUMN import jsonb;

-- Apps a user has allowed to work in their studio, such as Claude. Only hashes of tokens are kept.
CREATE TABLE app_clients (
  id text PRIMARY KEY,
  name text NOT NULL,
  redirect_uris jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  client_id text NOT NULL REFERENCES app_clients ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX ON app_grants (user_id);
CREATE TABLE app_tokens (
  token_hash text PRIMARY KEY,
  grant_id uuid NOT NULL REFERENCES app_grants ON DELETE CASCADE,
  kind text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL
);
CREATE INDEX ON app_tokens (grant_id);
