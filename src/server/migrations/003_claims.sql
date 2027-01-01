-- A Claude chat holds a song while it makes the cover, so that no other chat spends credits on the same one.
ALTER TABLE projects ADD COLUMN making_since timestamptz, ADD COLUMN making_until timestamptz, ADD COLUMN maker_note text;
CREATE INDEX ON projects (making_until) WHERE making_until IS NOT NULL;
