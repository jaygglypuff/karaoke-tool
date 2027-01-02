# Re-produce the original with ACE Music's Cover

Approved on 2 January 2027 ("Use exact settings").

## Intent

Let ACE Music make a slightly different instrumental out of the original one, without words pushing it in a new musical direction. The original instrumental is the only instruction. The original singer is then laid on top, and the song goes on as usual: words, timing, video, export.

Today the studio works the other way round. The whole recording goes to ACE Music with a written style, ACE Music sings a cover, and the studio takes that singer out. That way stays exactly as it is.

## Goals

1. Each song goes one of two ways: today's, with all its styles and prompts, or "Re-produce the original", which has no style box at all.
2. The studio splits the original recording right away and keeps the instrumental and the singer in full quality.
3. The song's page has a download button for the instrumental, with the exact clicks for ACE Music beside it: Cover, strength 50, nothing else changed, no text.
4. The MP3 that comes back is lined up with the original instrumental, and stretched slightly where it drifted. If the beat cannot be matched, or ACE Music added a voice, the studio says so instead of mixing it.
5. The new instrumental gets the loudness of the original one, and the original singer is laid on top. Both files are kept: music only, and music with the singer.
6. The words are timed on the original singer. Listening, lyrics, video and export go on as now. The video plays the version with the singer.

## Not goals

- No change to styles, custom prompts, the arrangement step, the Claude route or the paid API.
- No text of any kind to ACE Music on this way, not even a neutral one.
- Nothing that operates ACE Music's website by itself.
- Not in the version that runs inside Claude: it has no splitter of its own.

## Constraints

- ACE Music takes a cover strength only on its website. The website needs the user's sign-in, and ACE Music's terms forbid automated use of it. So the cover itself is a few clicks by the user for each song.
- "Style strength 50%" is the **Cover strength** slider of the ACE-Step model, under Advanced. No slider has the name "Style strength".
- ACE Music takes a recording of up to 8 minutes and 90 MB, as MP3, WAV, M4A, FLAC or OGG. Uploads count against the plan's upload minutes.
- ACE-Step makes two songs for each request, and hands them out as MP3.
- ACE Music promises neither the exact length, nor the same arrangement, nor that no voice appears.
- The finished song contains the original singer's recording, so publishing it needs the rights to that recording as well.

## Approaches

| Way | What it trades off |
| --- | --- |
| **The website, a few clicks per song** (picked) | The exact settings: Cover, strength 50, no text. Free. The user clicks once per song. |
| ACE Music's paid API | Runs by itself. But it refuses a cover without a style text, and it has no strength setting, so two of the four settings cannot be met. |
| The same open model at another host (DeepInfra) | Runs by itself with strength 0.5. But it needs at least one character of text, it costs about $0.001 per second, and it is not ACE Music. |

The user picked the first one: the exact settings matter more than running hands-free.

## How it works

1. **Choosing.** The new-song page asks how the instrumental is made. Today's way is the default. The song's settings can switch it later.
2. **Splitting.** After the measuring, a new step takes the singer out of the recording with the existing splitter. Instrumental and singer add up to the recording exactly.
3. **ACE Music.** The song then waits for the user, with the download, the clicks and a place to drop what comes back. One or two files, each becomes a version.
4. **Fitting.** The studio compares the beats and harmonies of both instrumentals along the whole song, finds out how far the new one is ahead or behind at each moment, and evens that out without changing the pitch. Then it has the length of the original to the sample.
5. **Checks.** A file whose beat cannot be followed is refused, and so is one in which somebody sings. Both with a reason in plain words, and the song waits for another file.
6. **Mixing.** Same loudness as the original instrumental, the singer on top, peaks held below the limit.
7. **From there on** it is the existing way: listen and approve, words, timing, video, export.

## Left to the builder

- How the fitting is done, as long as it is tested on covers made by the model itself.
- Names and storage of the new steps. Nothing may be stored among the prompts.
- The wording on the pages, in the tone of the app.
