-- A song can be re-produced: its music, without the singer, goes through ACE Music's Cover, and its own singer is laid on top of what comes back.
-- The recording without its singer, and the singer alone. Added together they are the recording.
CREATE TABLE parts (
  source_asset_id uuid PRIMARY KEY REFERENCES assets ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  music_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  voice_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON parts (project_id);
-- The new music together with the original singer, lossless. Only versions made this way have it.
ALTER TABLE covers ADD COLUMN mixed_asset_id uuid REFERENCES assets ON DELETE SET NULL;
