-- A cover is made with its singer. The singer is then taken out, by this studio or by another program, and the words are timed on them.
ALTER TABLE covers
  ADD COLUMN sung_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  ADD COLUMN voice_asset_id uuid REFERENCES assets ON DELETE SET NULL,
  ADD COLUMN words text,
  ADD COLUMN split_by text;
-- Lines of the lyrics that nobody sings in this version.
ALTER TABLE syncs ADD COLUMN unsung jsonb NOT NULL DEFAULT '[]';
-- More about a song, for its title screen and the text of a post.
ALTER TABLE songs
  ADD COLUMN writers text,
  ADD COLUMN about text,
  ADD COLUMN links jsonb NOT NULL DEFAULT '[]';
