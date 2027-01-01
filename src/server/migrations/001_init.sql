CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  name text NOT NULL,
  password_hash text,
  prefs jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email ON users (lower(email));

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX ON sessions (user_id);

CREATE TABLE password_resets (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE login_identities (
  provider text NOT NULL,
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  PRIMARY KEY (provider, subject)
);

CREATE TABLE oauth_states (
  state text PRIMARY KEY,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  provider text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL
);

CREATE TABLE user_secrets (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  ciphertext text NOT NULL,
  hint text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, name)
);

CREATE TABLE songs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  title text NOT NULL,
  artist text NOT NULL DEFAULT '',
  album text, year int, version text, genre text,
  duration_sec real,
  artwork_url text, isrc text,
  source_url text, source_platform text,
  external jsonb NOT NULL DEFAULT '{}',
  candidates jsonb NOT NULL DEFAULT '[]',
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  batch_id uuid REFERENCES batches ON DELETE SET NULL,
  song_id uuid NOT NULL REFERENCES songs ON DELETE CASCADE,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'waiting',
  status_note text,
  auto boolean NOT NULL DEFAULT false,
  paused boolean NOT NULL DEFAULT false,
  cancelled boolean NOT NULL DEFAULT false,
  favorite boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  tags text[] NOT NULL DEFAULT '{}',
  settings jsonb NOT NULL DEFAULT '{}',
  rights jsonb,
  source_asset_id uuid,
  prompt_id uuid,
  cover_id uuid,
  priority int NOT NULL DEFAULT 0,
  position bigserial,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON projects (user_id, updated_at DESC);
CREATE INDEX ON projects (batch_id);

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id uuid REFERENCES projects ON DELETE CASCADE,
  kind text NOT NULL,
  storage_key text NOT NULL,
  filename text NOT NULL,
  mime text NOT NULL,
  bytes bigint NOT NULL,
  sha256 text,
  duration_sec real,
  meta jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON assets (user_id, kind, created_at DESC);
CREATE INDEX ON assets (project_id);

CREATE TABLE analyses (
  asset_id uuid PRIMARY KEY REFERENCES assets ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  report jsonb NOT NULL,
  features jsonb NOT NULL DEFAULT '{}',
  detailed jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE prompts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id uuid REFERENCES projects ON DELETE CASCADE,
  name text NOT NULL,
  caption text NOT NULL,
  exclusions text NOT NULL DEFAULT '',
  reasoning text,
  reference_mode text NOT NULL DEFAULT 'score',
  author text NOT NULL,
  favorite boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON prompts (project_id);

CREATE TABLE covers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  version_no int NOT NULL,
  source_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  prompt_id uuid REFERENCES prompts ON DELETE SET NULL,
  caption text NOT NULL,
  reference_mode text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  mp3_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  lossless_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  duration_sec real,
  qc jsonb,
  warnings jsonb NOT NULL DEFAULT '[]',
  error text,
  approved_at timestamptz,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, version_no)
);

CREATE TABLE ace_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES assets ON DELETE CASCADE,
  account_ref text NOT NULL,
  filename text NOT NULL UNIQUE,
  status text NOT NULL,
  upload_id text, url text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ace_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  purpose text NOT NULL,
  ref_id uuid,
  capability text NOT NULL,
  account_ref text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  body jsonb NOT NULL,
  beta text,
  status text NOT NULL DEFAULT 'prepared',
  task_id text UNIQUE,
  result jsonb,
  error jsonb,
  list_price_usd numeric(10,4),
  created_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX ON ace_tasks (account_ref, capability) WHERE status IN ('submitting','queued','running','streaming');
CREATE INDEX ON ace_tasks (project_id);

CREATE TABLE lyrics (
  project_id uuid PRIMARY KEY REFERENCES projects ON DELETE CASCADE,
  body text NOT NULL,
  source text NOT NULL,
  rights_note text,
  reviewed boolean NOT NULL DEFAULT false,
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE syncs (
  cover_id uuid PRIMARY KEY REFERENCES covers ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  lyrics_version int NOT NULL,
  lines jsonb NOT NULL,
  method text NOT NULL,
  confidence real NOT NULL,
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE designs (
  project_id uuid PRIMARY KEY REFERENCES projects ON DELETE CASCADE,
  doc jsonb NOT NULL,
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  doc jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE renders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  cover_id uuid NOT NULL REFERENCES covers ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'full',
  spec jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  progress real NOT NULL DEFAULT 0,
  video_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  thumbnail_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  render_seconds real,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX ON renders (project_id, created_at DESC);

CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id uuid REFERENCES projects ON DELETE CASCADE,
  type text NOT NULL,
  lane text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  dedupe_key text,
  status text NOT NULL DEFAULT 'queued',
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 4,
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  locked_by text,
  progress real,
  message text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE UNIQUE INDEX jobs_live_dedupe ON jobs (dedupe_key) WHERE status IN ('queued','running');
CREATE INDEX jobs_claim ON jobs (lane, run_at) WHERE status = 'queued';
CREATE INDEX ON jobs (project_id, created_at DESC);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id uuid REFERENCES projects ON DELETE CASCADE,
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON notifications (user_id, created_at DESC);

CREATE TABLE connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  provider text NOT NULL,
  label text NOT NULL,
  credentials text NOT NULL,
  folder text NOT NULL DEFAULT 'Karaoke Cover Studio',
  outputs text[] NOT NULL DEFAULT '{instrumental,video,thumbnail,lyrics,prompt,metadata}',
  is_default boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'connected',
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cloud_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  path text NOT NULL,
  sha256 text,
  bytes bigint,
  status text NOT NULL DEFAULT 'queued',
  remote_id text, remote_rev text, remote_url text,
  error text,
  confirmed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, path)
);

CREATE TABLE publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  platform text NOT NULL,
  connection_id uuid REFERENCES connections ON DELETE SET NULL,
  render_id uuid REFERENCES renders ON DELETE SET NULL,
  metadata jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  rights_confirmed_at timestamptz,
  publish_at timestamptz,
  upload_session jsonb,
  remote_id text, remote_url text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE TABLE usage_events (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id uuid REFERENCES projects ON DELETE SET NULL,
  kind text NOT NULL,
  quantity real NOT NULL DEFAULT 1,
  cost_usd numeric(10,4) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON usage_events (user_id, created_at DESC);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  action text NOT NULL,
  target text,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE assistant_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  messages jsonb NOT NULL DEFAULT '[]',
  transcript jsonb NOT NULL DEFAULT '[]',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workers (
  id text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);
