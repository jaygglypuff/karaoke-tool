# Re-produce the original with ACE Music

First version approved on 2 January 2027 ("Use exact settings"). Changed on the same day by the user's direct instruction: see "The new direction" below. Where the two differ, the new direction counts.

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

# The new direction

The user, on 2 January 2027: "Do a new redirection. Do not use the instrumental version anymore, use the full song uploaded or converted to mp3. Instead of using ACE Music Custom, use the IDEA and use the original mp3 full and then use this prompt: … then get the closest exact mp3 instrumental version, analyze and apply automatically the lyrics and timing compare with the original."

Two remarks from shortly before belong to it: "I don't get why it doesn't automatically suggest the lyrics and timing", and the wish that the tool matches the timing of the new music with the original, "so timing and lyrics are perfectly aligned with the new".

## What changes

| | Before | Now |
| --- | --- | --- |
| What goes to ACE Music | the instrumental of the recording | the whole song as an MP3, converted if it was something else |
| Where | Custom, Cover, strength 50 | Idea, "Cover a song" |
| Text | none | the user's own prompt, word for word, nothing added |
| What comes back | is stretched to the length of the recording | stays exactly as ACE Music made it |
| Words, cues, singer | stay where the recording has them | are moved to where the new music has the same passage |
| Which version is used | the one with the better checks | the one closest to the recording |
| The words | typed, or brought by a sung cover | written down from the recording by the studio, if there are none |

## Why the music stays as it is

Idea can switch to ACE Music v1.1, which writes the song down as a score and plays that. Measured on two songs of the user that went through Idea with this prompt:

| Song | What the new music does |
| --- | --- |
| First | leaves out the first four bars, plays 6 to 7 % faster, leaves out two bars before the last part, ends differently |
| Second | keeps the tempo, leaves out the 14 s break after the first chorus, puts 12 s more before the end |

Pushing such music back onto the recording would mean cutting it up. So it is the other way round: the music is not touched, and everything that belongs to the recording moves onto it.

## How it works now

1. **At ACE Music.** The song's page has the whole song as an MP3, the clicks for Idea and the prompt with a copy button. This is there as soon as the recording is, without waiting for the split.
2. **Split.** Meanwhile the studio takes the singer out of the recording. The singer is needed for the words, their timing and the mix, and no longer goes to ACE Music.
3. **Words.** If the song has none, the studio writes them down from that singer, with a free speech model that runs on the server. Nothing is sent anywhere. The user reads them while the song plays, corrects what was misheard, and confirms them. This works for songs with a new arrangement too, when a cover brought no words.
4. **Finding every passage.** For every second of the recording the studio looks for the same place in the new music, by chords, beats and the beginnings of notes. The order is kept. Parts may be missing or added, the tempo may differ by up to 14 %, and the key may differ. It compares with the whole song, because the new music plays the tune that the singer sings: without the tune, a part that sounds like the next one is taken for it.
5. **Moving.** The singer follows the new music, faster or slower without a change of pitch, cut only in a pause. What the new music leaves out is left out. The existing timer then times the words on that singer, so words, cues and video have one clock: the new music's.
6. **The closest version.** ACE Music makes two. The studio uses the one that has more of the recording in its order, and says what is different: a missing opening, another tempo, another ending, another key, somebody singing.
7. **Listening, video and export** go on as before. The video can play the new music alone or with the original singer on top, and the user can switch between the two.

## Limits

- Idea is used on the website only, by the user. ACE Music's terms forbid automated use of it.
- A cover with ACE Music v1.1 costs 4 credits for two versions, takes a song of up to 7 min 20 s, and the download needs a paid plan.
- ACE Music promises neither the length nor the same arrangement, whatever the prompt says.
- Automatic words can be wrong. They count as unchecked until the user has confirmed them.
- The video with the original singer needs rights to that recording as well.
