# Karaoke Cover Studio: architecture and plan

## System

```
 Browser (desktop shell / mobile shell, installable PWA)
    │  REST + Server-Sent Events, session cookie
 API process (Fastify)  ── serves dist/web, streams media with Range support
    │
 PostgreSQL ── all state: accounts, projects, versions, jobs, ACE tasks, usage, audit
    │  LISTEN/NOTIFY → live updates    │  SKIP LOCKED → job queue
 Worker process(es) ── analysis, ACE polling, QC, sync, rendering, cloud, publishing
    │                 └─ one child process per song that is taken apart, written down or timed (ONNX Runtime)
 Object storage (local disk or S3-compatible)      FFmpeg + canvas renderer
```

Three decisions carry most of the weight:

1. **PostgreSQL is also the queue.** A job and the project it changes commit in one
   transaction, so a crash can never leave them disagreeing. There is no Redis to run.
2. **One function decides what happens next.** `nextStep()` (`src/shared/next-step.ts`) is pure:
   project snapshot in, next job or "waiting for you" out. Single-song, bulk, resume and
   retry all go through it, so every stage is independently resumable.
3. **One renderer draws preview and export.** `src/shared/karaoke.ts` draws a frame on any
   Canvas 2D context. The browser preview and the MP4 renderer both call it.

Files go through `services/storage.ts`, to a folder or to a bucket. It waits out a short outage of the bucket and tells the user about a
longer one. Files of a deleted song are removed by a `clean` job, which is saved together with the deletion and keeps trying.

## Production workflow

identify → confirm version → source + rights → analyze → arrangement prompt → sung ACE cover
→ retrieve → take the singer out + QC → human approval → read the words → time them on the singer
→ render → cloud copy → publish (always reviewed)

A song that is re-produced (`settings.workflow: 'reproduce'`) has another middle part: analyze → **the user takes the whole
song through ACE Music's Idea** → compare each file with the recording and move the singer onto it + QC → the closest version
→ human approval, and then the same as above. Beside that, as soon as the recording is analyzed, its singer is taken out and the
words are written down. See [Re-producing a song](#re-producing-a-song).

It stops for a person when the version is ambiguous, rights are unconfirmed, there is no source,
lyrics are missing, QC fails, or something is about to be published. Single projects also stop before
spending money and before accepting an instrumental. Bulk projects run through those two,
because the batch form shows the cost up front and asks once.

## ACE Music API: what the official docs say (read 2027-01-01)

Source of truth: `https://acemusic.ai/api-docs/openapi.json`. Client: `src/server/services/ace.ts`.

| Fact | Consequence here |
|---|---|
| Covers: `POST /v1/tasks`, `capability: song_cover`, header `AceMusic-Beta: cover-2026-12-24` | Header only on cover submissions. It is beta: version is overridable with `ACE_COVER_BETA` |
| Missing/blank `lyrics` = instrumental. `song_cover` has **no** `instrumental` flag | On this paid way `lyrics` is never sent, so it still orders an instrumental. The sung way goes through Claude |
| `reference_mode: score` keeps melody and chords, changes arrangement; `audio` stays closer | `score` is our default; user can switch |
| `caption` ≤ 2000 chars. **No negative-prompt field** | Exclusions are written into the caption, and the UI says so |
| Source: MP3/WAV/FLAC/M4A/OGG, ≤ 64 MB, ≤ 480 s. Output 30–360 s | Validated before upload; large WAVs are losslessly packed to FLAC |
| Uploads ($0.01) are **not** idempotent, last 7 days | Unique filename per upload, so a lost response is recovered from `GET /v1/uploads` |
| `Idempotency-Key` is good for 24 h; same key + body + beta = same task | Key and exact body are stored before the first submit |
| Concurrency per account: cover 2, describe 1, transcribe 2, upload 10 | Enforced in the database, across all workers |
| Result links die after 7 days | Files are copied into our storage as soon as the task succeeds |
| Prices: cover $0.30, transcription $0.10, description $0.50 | Shown before spending, always labelled as list prices |
| **No balance endpoint** | We show our own ledger and link to the ACE console; we never show a made-up balance |
| `with_timestamps` needs sung lyrics | Instrumentals come back without timing, so sync is done here |

## From the sung cover to the instrumental

Two songs made from the same text never play in step: ACE Music's own instrumental of a cover has another length and other notes.
So the studio asks for the cover **with** its singer and takes the singer out. Everything else follows from that one take.

- `services/words.ts` reads the words from the MP3's own tag (`src/shared/id3.ts`), where ACE Music writes them with the names of the parts.
  They fill the lyrics as a draft that a person has to read (`lyrics.reviewed`). If nobody has given any, a job writes them down from the
  singer: see [Words from the singing](#words-from-the-singing).
- `services/voice-process.ts` is a child process, because the models need up to 3 GB, which are given back when it ends.
  `src/shared/split.ts` cuts the song into overlapping pieces, asks the model for the voice, and subtracts it. The music is exactly as
  long as the song. If hardly any letters are heard in the song, nobody sings, and the file is kept as the instrumental it is.
- Two models take the singer out. The big one does it wherever that singer or the music is heard later. Where only the **words** are
  wanted, a smaller one does (`singerAlone`), taught by the big one, in a quarter of the time. Then `parts` has a voice and no music
  (`hasSinger`, but not `isSplit`), and if the song is re-produced after all, the big one splits it and its voice takes the other's place.
- Taking a singer out is most of the waiting, so three things keep it short without changing what comes out:
  - `services/widen.ts`. The models are published for graphics chips, with 16-bit numbers. A processor calculates in 32 and would turn
    the weights again for every piece of the song: more than a quarter of all steps. Their plan is changed when they are opened, so that
    this happens once.
  - `how()` in `voice-process.ts`. On a server that many programs share, a thread is often held up. The others then used to wait busily
    and lost their own share by that. Now they wait calmly, and the work is cut into smaller portions.
  - `services/pace.ts`. How many threads are worth it shows only on the server itself, so the first pieces of each song try 4, 8 and 16,
    if it has so many processors. The log says what was best (`"voice":"separate"`, with the threads and the time for each piece).
- While such work runs, the page says how long it will still take, judging by how far it came (`timeLeft`).
- A split from elsewhere (`services/intake.ts`, several files or a ZIP) has to be from the same take. `src/shared/take.ts` compares whole songs,
  finds the offset to a fraction of a millisecond, and refuses another take, even one of the same song at the same tempo.
- `services/models.ts` names the exact files of the four models. The image brings them along; otherwise they are fetched at first use.
  A file with another checksum is never used.
- Music without its singer is softer by what the voice brought along, often by 3 to 5 dB. `src/shared/level.ts` raises it to the loudness of the
  version with the singer: by 6 dB at most, not at all below half a decibel, and with a look-ahead limiter that keeps peaks under -1 dB
  true peak. It moves no sound in time, so the words still fit. MP3 and lossless file get the same gain, and the quality report names it.

## Re-producing a song

The other way round: ACE Music plays the recording again without a singer, and the recording's own singer goes on top. There is no style,
no row in `prompts`, and no order to ACE Music from here. The user puts the song through **Idea** on ACE Music's website with one fixed
prompt (`src/web/pages/reproduce.tsx`), because the connector makes songs from words and scores only, never from a sound file, and the terms
of the site do not allow a program to use it.

ACE Music v1.1 writes the song down as a score and plays that. So the new music keeps the melody and the harmonies, but it may leave out an
opening or a break, run a few percent faster, end differently, or stand in another key, whatever the prompt asks for. Forcing it back
onto the recording would mean cutting it up. **The music therefore stays the file that came, and everything that belongs to the recording
moves onto it.**

| Job | What it does |
|---|---|
| `separate` | Takes the singer out of the recording. Music and singer are kept in full quality (`parts`) and add up to the recording. With `for`, it takes out the singer alone, on whom given words are timed for that version |
| `words` | Writes the words down, if the song has none |
| `fit`, for each file | Compares it with the whole recording, moves the singer, mixes, and writes the quality report. A file that is another song, or in which somebody sings, is refused with the reason |

- **Finding every passage** (`src/shared/way.ts`). Other instruments play, so the sound itself cannot be compared. But beats and notes begin at
  the same moments, and the chords follow each other in the same order. For every second of the recording both are searched in the whole new
  file, for the likeliest pace and key, and the best way through all seconds gives the passages, exact to about 10 ms. It compares with the whole song, not
  with its music alone, because the new music plays the tune that the singer sings. The score says how much speaks for it: the same music had 1.7 to
  3.2, other songs 0.1 to 1.2 (1.55 when brought to the same tempo), and the limit is 1.5. It looks for a pace within about 15 % first, and
  for one between 0.7 and 1.4 times as fast if the beats say so. Music that far off could otherwise be patched together from bits that happen to fit.
- **Moving the singer** (`src/shared/carry.ts`). Where the pace differs, whole swings of the voice are left out or repeated, so the pitch stays.
  Between two passages it leaps in a pause. What the new music leaves out is not sung.
- **Checks** (`quality.ts`): same parts, same tempo, whether the singer fits the harmonies, and whether nobody sings in the file. What differs
  is a warning with its times, because ACE Music promises no more. Less than half of the recording is a failure, and so is a pace more than 15 % off,
  at which the stretched singer does not sound natural.
- **Which version is used.** `closest()` weighs parts, tempo and key. `goOnWith()` chooses again after each comparison, and `nextStep()` waits while another
  file is still being compared, also for a song that runs on its own. An approved version stays until the user picks another. If a file cannot be
  used, the song goes back to the closest of the others.
- **After that** it is a version like any other: its `voice` is the singer as moved, so the same timer puts words and markers on the clock of the
  new music. `settings.videoSound` says whether the video plays the mix or the music alone.
- Files can be added from the moment the recording is analyzed. They wait until it is split.

## Words from the singing

`src/shared/dictate.ts` writes down what a singer sings, in the same child process: Whisper large-v3-turbo in 4 bits, up to 2.4 GB. It reads
half a minute at a time, cut in pauses, in one or two languages for each song, and takes smaller pieces where it was not sure. Then the word
timer listens to the same singer. Phrases it cannot find were made up by the model and are left out, and pauses, held words and capitals show where
lines end. Measured on four covers that ACE Music had sung, against their own words: 99 and 91 % right in English, 72 and 69 % where English and
Tagalog are mixed, in one to three minutes on four cores. So the words are always a draft, `source: 'heard'`, until a person has read them.
What a person, Claude or a file brings is never replaced by it. ACE Music reads the words of every upload too, and Claude can bring those over.
They come with remarks on the music in brackets, which `withoutRemarks()` leaves out, because a marker in the video is made of every such line.

## Lyric synchronization

With a singer, `src/shared/align.ts` times the words on the separated voice: a recognizer says which letter is heard in each fiftieth of a
second, and the best path through the written words gives every word its place. Lines that this version does not sing are left out and
named. Ten seconds or more without singing become a marker (`cue`), called as in the lyrics or by where it stands. When only the music
was split off elsewhere, `singerOf()` in `take.ts` makes the voice: whatever the song has more than its music, frequency by frequency.

An instrumental that came without a singer has no voice to align to. If the same passages are found in it and in its recording, the words are
timed on the recording's singer, moved along that way (`timeAlong` in `services/voice.ts`). If nobody has taken that singer out yet, that is
done first, also for words that somebody pasted before there was a version (`takeOut` in `src/shared/next-step.ts`). If nobody sings there
either, or the version goes its own way, the engine (`src/shared/sync.ts`) works in two steps:

1. Time the lyrics on the **source**: from LRC timestamps if supplied, else from the vocal-melody
   MIDI of ACE `score_transcribe` if the detailed analysis was bought, else from estimated vocal activity.
2. Map source time onto **generated** time with dynamic time warping over chroma (harmony),
   transposition-aware, then snap line starts to beats of the generated track.

Each line carries a confidence and its origin. Estimated timing is labelled as such, and the editor has
tap-to-time, drag, split, merge, shift and stretch for the rest.

## Database

See `src/server/migrations/001_init.sql`. Everything hangs off `users`; every query is scoped by `user_id`.
Covers are append-only versions; approving one never changes another. Sync data belongs to a *cover*,
not to a project, because each version has its own timing. The two halves of a recording (`parts`) belong to its file, so a new recording
never meets the old singer. Editable documents carry a `version`
number, and a stale save from a second device is refused with 409 instead of overwriting.

## External services

| Service | Needed for | Configure | Without it |
|---|---|---|---|
| ACE Music API | Covers | `ACE_API_KEY`, or per user in Settings | No covers; the app says so |
| Claude API | Written arrangements, in-app assistant | `ANTHROPIC_API_KEY` | Rule-based arranger; assistant off |
| iTunes Search, MusicBrainz, oEmbed | Discovery, and the details of a song | nothing | n/a |
| Spotify Web API | Artist and duration for Spotify links | `SPOTIFY_CLIENT_ID/SECRET` | Title only, then iTunes match |
| Google (Drive, YouTube, sign-in) | Storage, publishing, login | `GOOGLE_CLIENT_ID/SECRET` | Hidden or shown as not configured |
| Dropbox / Microsoft / Meta | Storage, publishing | `DROPBOX_*`, `MICROSOFT_*`, `META_*` | same |
| SMTP | Password reset mail | `SMTP_URL`, `MAIL_FROM` | Reset link goes to the server log |

## Risks

- **Song Cover is beta.** A retired version returns `beta_ended`; the app reports it and the header is configurable.
- **Cover concurrency is 2.** 100 songs are limited by ACE, not by this app.
- **Automatic sync is an estimate** when a version came without its singer and no timestamps are supplied. Expect to touch it up.
- **How clean the instrumental sounds** cannot be proven by a program. The studio counts words that can still be heard, takes a split from elsewhere, and asks a person to listen.
- **The cover is another performance.** ACE Music follows the score of the recording, so length and melody stay close, but it promises neither the same length nor the same voice.
- **Re-producing finds its way by beats and chords.** A song that repeats the same few bars all the time looks the same in many places, so a missing repeat can go unnoticed. Another song at exactly the same tempo can come close to the limit; then the check of the harmonies fails. The singer is not moved to another key.
- **Words written down by a model** can be wrong, above all with mixed languages, screams and whispers. Nothing goes into a video before a person has read them.
- **YouTube** keeps uploads from unaudited API projects private. **Meta** needs app review for page publishing.
- **Rights.** A new arrangement does not clear the composition. With the original singer in it, the result also needs the rights to that recording. Rights are recorded per project and again at publishing.

## Assistant

The assistant runs inside the API process on the Claude Messages API. Its tools call the app's own HTTP routes with
the user's session, so it has exactly that user's permissions and every check applies. It has no tools for confirming rights,
approving an instrumental or publishing. The conversation is stored byte for byte (`json`, not `jsonb`), because earlier turns
have to be sent back unchanged.

## Covers from Claude

`/mcp` is a stateless MCP server (official library, both the 2025 and 2026-07-28 protocols) with OAuth 2.1 sign-in in
`routes/apps.ts`. Its tools call the ordinary routes as the signed-in user, like the assistant's do. Without an ACE API key
the pipeline stops at `awaiting_cover` instead of ordering. A delivery becomes a `covers` row with `origin='import'` and runs
through the same `cover` job, then through `split`, so quality checks, naming, retries and approval are shared. ACE Music's connector is used by Claude
directly; the studio never talks to it. Recordings are handed over as signed links that expire after two hours.

How chats and workers share the work:

- **One chat per song.** `start_cover` holds a song for 30 minutes (`projects.making_until`) and is the only tool that hands out
  the recording. A second chat is told that the song is taken, so credits are spent once. `report_problem`, a delivery, the user,
  or the end of the 30 minutes frees it.
- **One worker per job.** Workers claim jobs with `FOR UPDATE SKIP LOCKED` and a one-minute lease. If a worker dies, another one
  takes the job again and first removes files the dead one left behind.
- **The chat hears the result.** `deliver_cover` waits up to 50 seconds for the workers and reports each file, and says so when
  no worker is running. A failed file never blocks a good one, and its link can be tried again from the song page.
- **Nothing expires in the queue.** Delivered links are fetched at once, also for a paused song.
- Claude apps may shorten or hide a connector's instructions, so each tool's answer also says what comes next.

Claude can also start without the user. `jobs/auto.ts` calls a task in the user's own Claude account (Claude Code's "routines" with an
API trigger, a research preview read on 2027-01-02), and the chat that opens fetches its work with the tool `next_task`:

- **The prompt of the task never changes.** It only says: call `next_task` until nothing is left. What to do with a song comes from the
  studio, song by song, so an update of the studio needs no change in Claude.
- **What is handed out, in this order:** research and covers the user asked for, then songs that wait, up to `claude_work.per_day` in
  24 hours and only after the user agreed to the credits (`agreed_at`). A song is taken under a lock before the chat hears of it.
- **One chat at a time for each user.** It counts as being at work while it calls tools. The worker looks every five seconds.
- **The start call has no idempotency key.** If its outcome is unknown, it counts as started; no second chat is opened. A chat that never
  reports in is noticed after ten minutes.
- **It stops rather than tries on.** A refused token, missing credits, a missing connector, two silent chats or two lost songs in a row set
  `claude_work.problem`. Nothing starts until the user says "Go on". A cover that failed is never ordered again by itself.
- **The token** is sealed like every other secret and is only ever sent to `api.anthropic.com`. No route returns it, and no log has it.

`tests/auto.test.ts` checks all of this against a stand-in for the start call.

`tests/agents.test.ts` runs several chats and workers at once and kills a worker half-way. `npm run test:agents` does it with real
Claude agents and a stand-in ACE Music; it needs the `claude` command and uses your Claude plan.

## Inside Claude

`src/artifact` is the same studio as one static page, for people without a server. The pages of `src/web` are not copied: they talk to
`/api/…` through `src/web/api.ts`, and there the artifact plugs in `studio.ts`, which answers the same routes from the browser's own storage.

| On a server | In the artifact |
|---|---|
| PostgreSQL | IndexedDB (`store.ts`), shared by all tabs |
| `nextStep()` and the worker | The same `nextStep()` (`rules.ts`) and one worker for all tabs, held by a browser lock (`jobs.ts`). If its tab closes, another one takes over |
| FFmpeg | Mediabunny and WebCodecs in two web workers (`analysis.worker.ts`, `video.worker.ts`). Of a video given as the recording, `src/shared/unwrap.ts` copies the sound out, without decoding the picture. Newer phones store spatial sound as a second track that other programs cannot read, so both versions take the track that they can |
| The model that takes the singer out | None. The user adds the files of ACE Music's own split, which `studio.ts` sorts and checks with `take.ts`. So songs cannot be re-produced here, and the pages do not offer it (`platform.local`) |
| The model that writes the words down | None. They come with the cover, or the user puts them in |
| The model that hears the words | A smaller one (wav2vec2, 95 MB) in `timer.worker.ts`. Claude does not serve model files as part of a page, so the user downloads it and adds it, once on each device. Its size and checksum are checked. Without it, times are estimated by `sync.ts` |
| Claude API for arrangements | `claude.sample`, which uses the reader's own plan and asks them first. Without it: the same rule-based arranger |
| S3 and backups | Files stay in the browser. `backup.ts` writes and reads a ZIP with everything |
| Accounts | None. `cloud.ts` keeps a second copy of each song's text under `data/users/<id>/`, which only that person can read |

Analysis, arranging, timing, names, file formats and the frame renderer live in `src/shared` and are the same code in both. What a browser
cannot do is missing here: batches, cloud storage, publishing, and covers ordered without the user. The page loads nothing from other
sites. `vite.artifact.config.ts` builds it with relative addresses, because Claude serves it from a folder.

## Web app

`src/web`. One shell renders either the desktop or the phone layout around the same mounted page, so turning a phone
never loses a form. Live updates invalidate queries; nothing polls. Saves carry the version they started from.

A recording may be a video. Its sound is taken out in the browser (`sendRecording` in `api.ts`), because a film can be a hundred times
bigger than its sound and would not fit through the upload limit. What the browser cannot open goes to the server as it is, and
`soundOf()` in `services/media.ts` does the same with FFmpeg.
