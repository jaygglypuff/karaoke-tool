-- Claude can work without being asked: the studio starts a task in the user's own Claude account, and that chat fetches its work here.
CREATE TABLE claude_work (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  -- Set while songs that are ready are made without asking: when the user agreed to the credits. At most per_day of them in 24 hours.
  agreed_at timestamptz,
  per_day int NOT NULL DEFAULT 3,
  -- The chat that was started last. It counts as being at work until run_at is empty again.
  run_at timestamptz,
  url text,
  seen_at timestamptz,
  worked_at timestamptz,
  -- A new key is tried out with one start, even if there is nothing to do.
  try_out boolean NOT NULL DEFAULT false,
  -- No start before this time, and why.
  next_at timestamptz NOT NULL DEFAULT now(),
  note text,
  -- In a row: chats that never reported in, and songs that were taken and not delivered.
  silent int NOT NULL DEFAULT 0,
  lost int NOT NULL DEFAULT 0,
  -- Nothing starts until the user says go on. Its kind: start (Claude refused it), silent (the chat never reported in), work (it reported in and cannot go on).
  problem text,
  problem_kind text
);
-- What the user asked Claude to do with a song, until a chat takes it.
ALTER TABLE projects ADD COLUMN ask_cover_at timestamptz, ADD COLUMN ask_research_at timestamptz;
-- Said "finished instrumental" before covers were sung.
UPDATE projects SET status_note='Ready for Claude to make the cover.' WHERE status='awaiting_cover' AND status_note LIKE 'Ready for Claude.%';
