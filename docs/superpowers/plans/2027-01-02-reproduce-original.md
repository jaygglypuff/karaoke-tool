# Re-produce the Original: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A second way to make a song: split the original, let the user run its instrumental through ACE Music's Cover at strength 50 without any text, fit the result to the original and lay the original singer on top.

**Architecture:** The choice is a setting of the song. Two new jobs run in the existing voice lane: `separate` splits the recording once, `fit` turns a returned file into a version. A version made this way fills the same columns as today's, so approval, words, timing, video and export need no second path. Today's lines in `nextStep`, the prompts and the styles stay as they are.

**Tech Stack:** Node 22, TypeScript, Fastify, PostgreSQL, FFmpeg, ONNX Runtime, React, Vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2027-01-02-reproduce-original-design.md`

## Global Constraints

- Styles, custom prompts, the arrangement step, the Claude route and the paid API: not deleted, removed, replaced or refactored.
- No text of any kind goes to ACE Music on this way. Nothing of it is stored among the prompts.
- The clicks, in this order: ACE-Step v1.5 XL, Custom, add the file under Audio, Cover, leave Style and Lyrics empty, Advanced, Cover strength 50, Generate, MP3.
- ACE Music takes up to 8 minutes and 90 MB for a file.
- Nothing operates ACE Music's website by itself.
- Not offered where `platform.local` is set.
- New fields of `Snapshot` are optional: `src/artifact/rules.ts` builds its own.

## Names used throughout

| What | Name |
| --- | --- |
| Setting | `settings.workflow: 'arrange' \| 'reproduce'`, absent means `'arrange'` |
| Song status | `awaiting_instrumental`, "Ready for ACE Music" |
| Version status, origin | `fitting`, `reproduced` |
| Jobs | `separate`, `fit` |
| Table | `parts (source_asset_id PK, project_id, music_asset_id, voice_asset_id, created_at)` |
| Column | `covers.mixed_asset_id`: lossless, with the singer |
| Asset kinds | `original_music`, `original_voice`, `mixed`; otherwise `instrumental`, `sung`, `voice`, `import` as today |

## Review Focus

1. Two files at once, the first unusable or off-key, the second good: the song goes on with the second by itself (Task 4).
2. The recording is replaced while it is being split or a version is being fitted: nothing of the old one is used or left behind (Task 4).
3. The user drops the wrong thing: the original instrumental, the song with its singer, the same file twice, another song. Each gets its own sentence (Tasks 2, 5).
4. A file that is shorter than the song, or silent in long parts: no `NaN`, and the missing seconds are named (Tasks 1, 2).
5. The way is switched while Claude has the song, or after a version is finished: no cover is ordered twice, no second "Finished", no arrangement lost (Tasks 3, 5).

---

### Task 1: Fitting a re-made instrumental to the original

**Files:** Create `src/shared/fit.ts`, `tests/fit.test.ts`

**Interfaces:**
- Consumes: `makeFft` from `src/shared/dsp.ts`
- Produces:
  - `FIT_RATE = 8000`
  - `interface Fit { at: number[]; late: number[]; score: number; near: boolean }`: seconds of the original, and how far the new music lies behind there
  - `fitOf(original: Float32Array, made: Float32Array): Fit | 'other' | 'unclear'`: mono at `FIT_RATE`
  - `lateAt(fit: Fit, t: number): number`
  - `fitted(x: Float32Array, rate: number, fit: Fit, length: number): Float32Array`
  - `uncovered(original: Float32Array, made: number, fit: Fit): { start: number; end: number }`: seconds in which the original sounds and the new music has not begun or has ended; `made` is its length in seconds
  - `harmony(original: Float32Array, made: Float32Array, voice: Float32Array): number`: how well the singer's notes fit the new music, as a share of how well they fit the original. All three in step, mono, at `FIT_RATE`

Method, measured on covers that the open model made at strength 0.5 without text:

- 100 frames a second. Rises of log energy in 11 bands of a 256-point FFT, in 3 groups. Rises of `log(1 + energy / 2)` for each of the 12 notes, 110 to 2100 Hz, of a 2048-point FFT. Both less their average over ±0.5 s.
- Windows of 6 s every 2 s. In each, the likeness at every distance within ±5 s, less its mean, divided by its spread; windows without contrast count for nothing. Beats and notes weigh the same.
- The best straight line over all windows, tempo off by up to 0.5 %. A line within 250 ms of zero wins if it reaches 0.75 of the best. It needs a score of 4.5. Any other needs 8, and no second place above 0.8 of it, otherwise `'unclear'`.
- Around that line, the best path in steps of 2 ms, at most 150 ms away, then averaged over ±3 windows. If it stays within 8 ms of its mean, one number replaces it, and under 5 ms that number is 0.
- `fitted` reads along the curve with a 32-point windowed sinc. Under a curve of 0 the samples are copied.
- `harmony`: peaks of an 8192-point FFT every 0.25 s, 65 to 2000 Hz, folded to 12 notes. Where the singer is heard, the likeness of their notes to those of the music, averaged; the new music's figure divided by the original's. The right key gave 0.8 to 1, another key mostly under 0.3.

- [ ] **Step 1: Write the failing tests.** `played(x, late)` in the test delays by a known curve; `song(seed)` draws drums and chords with changing bars, so that no two bars are alike; `again(seed)` plays the same notes with other sounds.

```ts
it('leaves music in step as it is, to the sample')        // fitted(x) equals x
it('finds a constant shift of 0.7 s, and of -0.43 s')     // |lateAt - 0.7| < 0.01 everywhere
it('follows a tempo that is off by 0.2 %')                // < 0.03 s everywhere but the first and last 4 s
it('follows a wobble of 60 ms over two minutes')          // median < 0.015, 90 % < 0.04
it('brings music back into step')                         // fitOf(original, fitted(...)) stays within 0.02 of 0
it('knows another song')                                  // 'other', for 6 pairs
it('does not guess between equal bars')                   // every bar the same, 0.7 s cut off: 'unclear'; not cut: near zero
it('takes silence, short files and long breaks')          // no NaN; 'other' for silence and for 3 s of sound
it('tells how much is missing')                           // 12 s cut off the end: end within 0.1 of 12, start 0
it('hears whether the singer fits the new music')         // the same chords with other sounds > 0.8, three keys up < 0.35
```

- [ ] **Step 2:** `npx vitest run tests/fit.test.ts`. Expected: FAIL, the module does not exist.
- [ ] **Step 3:** Implement the functions above in `src/shared/fit.ts`.
- [ ] **Step 4:** The same command. Expected: PASS, under 30 s.
- [ ] **Step 5:** Run the module on the real covers in the scratchpad: each fits near zero, every wrong pairing gives `'other'`. Then commit.

### Task 2: Splitting the recording and making a version, in the voice process

**Files:** Modify `src/server/services/voice-process.ts`, `src/server/services/voice.ts`, `src/shared/quality.ts`, `src/server/services/media.ts` (the `about` type only). Test: `tests/reproduce.test.ts` (new), `tests/quality.test.ts` if it holds the checks, otherwise `tests/units.test.ts`

**Interfaces:**
- Consumes: Task 1; `split`, `raise`, `integratedLoudness`, `compareTakes`
- Produces:
  - `separate(song: string, dir: string, o: Options): Promise<{ music: string; voice: string; duration: number } | null>`: music FLAC 16 bit, voice FLAC 24 bit, both 44.1 kHz; `null` if nobody is heard
  - `remake(x: { made: string; music: string; voice: string }, dir: string, o: Options): Promise<{ refused: string } | Remade>`
  - `interface Remade { music: string; mp3: string; mixed: string; sung: string; voice: string; duration: number; words: number; fit: Fitting }`
  - in `quality.ts`: `interface Fitting { moved: number; evened: number; loose: boolean; short: number; harmony: number }` and `Measured.fit?: Fitting`

Values: one gain for both parts if the louder of their peaks is over 0.98. New music gets the loudness of the original music with `raise`. The mix goes through `raise(mix, rate, 0)`. MP3s are 320 kbit/s. Words: refused from 1 % of the time, a warning from 0.2 %. Missing music: refused over 3 s, a warning over 0.5 s.

Refusals, word for word:

| When | Text |
| --- | --- |
| the same sound as the original instrumental | This is the original instrumental itself. Add what ACE Music made of it. |
| `'other'` | The beat of this file does not match your recording. Is it the right song? |
| `'unclear'` | It is not clear where this file starts, because the song repeats. Add the MP3 as ACE Music made it, without cutting it. |
| words | Somebody sings in this file for about N s. The original singer goes on top, so it has to be music only. Use the other version, or generate again. |
| missing music | This file starts / ends N s after / before your recording does. Generate again at ACE Music. |

New lines in the checks: `timing`, "In step with your recording"; `harmony`, "Fits the singer": pass from 0.7, warn from 0.35, fail below. Step 3 of Task 7 compares them with covers of the XL model, which ACE Music's website uses.

- [ ] **Step 1:** Failing tests for `grade` with `fit`: pass, warn, fail of both lines and their sentences; without `fit` the result is the same as before the change.
- [ ] **Step 2:** Failing tests with the tiny models: parts add up to the song within 1e-3; a song without a singer gives `null`; a re-made file that is 0.4 s late and 6 dB softer comes back in step within 20 ms, as loud as the original music within 0.5 LU, exactly as long; the mix holds the singer at the original level; each refusal above.
- [ ] **Step 3:** Run both, see them fail. Implement. Run again: PASS. Commit.

### Task 3: Steps, storage and queue

**Files:** Create `src/server/migrations/006_reproduce.sql`. Modify `src/shared/schema.ts`, `src/shared/types.ts`, `src/shared/next-step.ts`, `src/server/jobs/queue.ts`, `src/server/jobs/pipeline.ts` (`ProjectSettings`, `snapshot`, `SAY`, `advance`). Test: `tests/units.test.ts`

**Interfaces:**
- Produces: `Snapshot.reproduce?: boolean`, `Snapshot.parts?: boolean`; `enqueueFit(p, coverId, spare, t?)` beside `enqueueSplit`; `separate` and `fit` in `LANES` ('voice'), `PIPELINE`, `ATTEMPTS` (2), `RUNNING` ('analyzing', 'generating')

- [ ] **Step 1:** Failing tests of `nextStep`, with the helper that is there:

```ts
step({ reproduce: true, analyzed: true, prompt: false })                         // analyzing, enqueue separate
step({ reproduce: true, analyzed: true, prompt: false, parts: true })            // awaiting_instrumental, 'Ready for ACE Music.'
step({ reproduce: true, parts: true, cover: failed, problem: 'x' })              // awaiting_instrumental, note 'x'
step({ reproduce: true, parts: true, cover: { status: 'fitting', … } })          // generating, enqueue fit
step({ reproduce: true, parts: true, api: true, auto: true })                    // awaiting_instrumental: never ordered
step({ reproduce: true, parts: false, cover: ready and approved, … })            // goes on as today, no separate
step({ cover: { status: 'fitting', … } })                                        // switched back: still fit
```

  Every existing `nextStep` test stays unchanged.
- [ ] **Step 2:** Run, see them fail, implement, run again, commit.

`snapshot` leaves out jobs of type `separate` while the version in use is neither failed nor missing, so that they never hold up a finished song.

### Task 4: The two jobs

**Files:** Modify `src/server/jobs/handlers.ts`, `src/server/jobs/pipeline.ts`, `src/shared/names.ts`. Create `src/server/services/reproduce.ts`. Test: `tests/reproduce.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3
- Produces:
  - `partsOf(p: Row, t?: Tx): Promise<Row | undefined>`
  - `takeRemade(p: Row, given: Upload[]): Promise<{ versions: number[] }>`
  - `handlers.separate`, `handlers.fit`
  - names: `originalMusicName(s)` "… - Original Instrumental", `originalVoiceName(s)` "… - Original Vocals", `remadeName(s, n)` "… - New Instrumental vN", `mixName(s, n)` "… - New Instrumental with Singer vN"

Rules: a job whose song has another recording by then throws its files away. The first file becomes the version in use unless an approved one is; the others are `spare`. When a version is done, it takes the place of one that is not approved and did not pass its checks, if it did better. After a refusal the version carries the reason and the song waits for another file. The delivered file is deleted once its version is done.

- [ ] **Step 1:** Failing end-to-end test with real jobs: create with `workflow: 'reproduce'`, wait for `awaiting_instrumental`, deliver, approve, add words, reach a video; the sound of the video contains the singer; no row in `prompts`; no `cover`, `arrange` or `split` job.
- [ ] **Step 2:** Failing tests for Review Focus 1, 2 and 5.
- [ ] **Step 3:** Run, see them fail, implement, run again, commit.

`render` takes `mixed_asset_id`, then `lossless_asset_id`, then `mp3_asset_id`. `filesOf`, `attachSource`, `restartCover` and `onJobFailed` learn the new files and the new job.

### Task 5: Handing files in, and what the other ways answer

**Files:** Modify `src/server/routes/projects.ts`, `src/server/routes/mcp.ts`, `src/server/jobs/auto.ts`, `src/server/services/song.ts`, `src/shared/package.ts`, `src/server/jobs/handlers.ts` (`projectFiles`). Test: `tests/reproduce.test.ts`, `tests/units.test.ts` (`layout`)

- `POST /api/projects/:id/instrumentals`: 1 to 4 audio files → `{ versions }`. 400 before the split is done. The same file twice: "This file is version N already." The download itself: the first refusal of Task 2.
- `POST /api/projects/:id/parts`: starts `separate` again, for a song that has none.
- `GET /api/projects/:id`: `parts: { music: { id, duration_sec, bytes, filename }, voice: { … } } | null`, with the peaks of the music among `analyses`.
- `PATCH` with another `workflow`: clears `ask_cover_at`; to `'reproduce'` it enqueues `separate` if a finished version is in use.
- `generate`, `covers/start`, `claude` with `do: 'cover'`, and an import into a song without an arrangement: 409 "This song is re-produced from its own instrumental. That is done on ACE Music's website, without a style." What Claude began before the switch is still accepted.
- `MAKEABLE` leaves these songs out. `about` in `mcp.ts` says which way a song goes.
- Renaming a song renames the new files. ZIP and cloud hold both mixes and both instrumentals, not the split original.

- [ ] **Step 1:** Failing tests for each line above. **Step 2:** implement, run, commit.

### Task 6: The pages

**Files:** Create `src/web/pages/reproduce.tsx`. Modify `create.tsx`, `parts.tsx` (`Plan.way`, `planSettings`, `PlanForm`), `project.tsx`, `cover.tsx`, `sync.tsx`, `design.tsx`, `src/web/styles.css` if needed, `src/artifact/rules.ts` and `main.tsx` only as far as types ask for it. Test: `tests/live/web.mts`

- New song: "How the music is made", with "New cover in a style" and "Re-produce the original". The second hides style and melody and says what it does, that it takes a few clicks for each song, and that the rights to the recording itself are needed.
- Cover tab: download button, the clicks as numbered steps, the place to drop files, before the first version open and afterwards under "Make another version". While the recording is split, and after that failed, it says so.
- Arrangement tab: says that this song uses no style, and offers the other way.
- Song settings: the same choice. Versions that are there stay.
- Comparing: Original, Original instrumental, With the singer, New instrumental. Timing editor and video preview play the version with the singer. `Cleaner` and "Change the arrangement" are not shown for these versions.
- Files: also "With the singer, lossless".

- [ ] **Step 1:** Extend the browser run with the new way, see it fail. **Step 2:** implement. **Step 3:** run it, look at the pictures of each page on a wide and a narrow screen, `npm run build`, `npm run build:artifact`. Commit.

### Task 7: Documents and the whole

**Files:** Modify `README.md`, `docs/ARCHITECTURE.md`, and the spec where building it taught something

- [ ] **Step 1:** Describe the way, its settings and its limits. **Step 2:** all tests, both builds, the browser run; the tests that were there before pass unchanged. **Step 3:** run the real models once over a real song and a cover of its instrumental. **Step 4:** commit, push.
