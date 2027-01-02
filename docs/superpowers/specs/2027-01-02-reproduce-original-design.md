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
4. **Finding every passage.** For every second of the recording the studio looks for the same place in the new music, by chords, beats and the beginnings of notes. The order is kept. Parts may be missing or added, and tempo and key may differ. More than 15 % faster or slower is a failed check: the words still fit, but the original singer does not sound natural any more. It compares with the whole song, because the new music plays the tune that the singer sings: without the tune, a part that sounds like the next one is taken for it.
5. **Moving.** The singer follows the new music, faster or slower without a change of pitch, cut only in a pause. What the new music leaves out is left out. The existing timer then times the words on that singer, so words, cues and video have one clock: the new music's.
6. **The closest version.** ACE Music makes two. The studio uses the one that has more of the recording in its order, and says what is different: a missing opening, another tempo, another ending, another key, somebody singing. The song waits until every file that was added has been compared, also when it runs on its own. A version that the user has approved stays in use until they pick another.
7. **Listening, video and export** go on as before. The video can play the new music alone or with the original singer on top, and the user can switch between the two.

## Limits

- Idea is used on the website only, by the user. ACE Music's terms forbid automated use of it.
- A cover with ACE Music v1.1 costs 4 credits for two versions, takes a song of up to 7 min 20 s, and the download needs a paid plan.
- ACE Music promises neither the length nor the same arrangement, whatever the prompt says.
- Automatic words can be wrong. They count as unchecked until the user has confirmed them.
- The singer is not moved to another key. If the new music stands in another key, the page says that they do not fit.
- In a song that repeats the same few bars all the time, a missing repeat can go unnoticed, because it sounds the same in many places.
- The video with the original singer needs rights to that recording as well.

## Decisions made while building

Nobody was asked about these. Each says what it costs if it was the wrong call. Where nothing is said, it costs nothing or is undone with a click.

**The new music**

- It stays exactly as ACE Music made it. Cost: a version is not as long as the recording, and lines whose part is missing have no place in it.
- It is compared with the whole song, not with its instrumental. With the instrumental alone, the search slid by a whole 14 s loop in one of the user's songs.
- The tempo is read from how beats and notes repeat. Chords decide only where that is unclear.
- Shorter music, a missing opening or missing parts are reported, not refused. Cost: a poor file becomes a version that has to be passed over. The check "Length" only finds files under 25 s.
- More than 15 % faster or slower is taken too, as a failed check. Cost: the singer sounds stretched on it. Such a version is used only if there is no better one, and it is never approved by itself.
- The singer is not moved to another key. "Fits the singer" then fails, whatever the singer's own measure says. Cost: that version can only be used as music alone, and the mode that runs by itself stops and asks.
- If hardly anybody sings, "Fits the singer" says that it cannot tell, and asks somebody to listen.
- The recording itself, or a file that was downloaded from the song's page, is refused at once. The same music in another format is found when it is compared.
- A file that cannot be used is thrown away at once. After a technical failure it is kept, so that trying again needs no second upload. Cost: a few MB until then.
- A file that is neither MP3, WAV nor FLAC becomes an MP3, and the file itself is not kept.

**Which version is used**

- The song goes on, and calls the user, only when every file that was added has been compared. Then the closest one is used. Cost: a minute or two with two files. Any version that is ready can be heard and approved before that.
- "Closest" weighs what speaks for a version, less 0.1 for each percent of tempo, 1 for another key, a 60th for each added second and a 20th for each second of singing without a place. Of two that are equal the first stays. Cost: the other one is a click away.
- A version made in the other way, or from another recording, gives way to new music, unless it was approved. They cannot be compared.
- Files that are handed in early are kept and wait until the singer has been taken out. If that fails, another file starts it again.

**The words**

- They are written down without asking first, for every song that has none, also for songs with a new arrangement. For that the singer is taken out of the recording if the version has none of its own. Cost: several minutes of computing for a song whose words the user would have pasted.
- The model is Whisper large-v3-turbo in 4 bits, the best of seven on the user's own covers. Cost: 760 MB more in the server image and about 2 GB of memory while it writes. Several models together would have reached 81 to 86 % instead of 69 to 72 % on mixed songs, for twice the download and the time.
- At most two languages for each song. Where the model is not sure, it writes both and the likelier text wins. Cost: up to twice the time. Without it, a mixed song fell from 69 % to 34 %.
- Line breaks come from the model's own marks, pauses, held words and capitals, at most 44 letters a line. Cost: now and then a line breaks in an odd place, and the user joins or splits it.
- A line that the word timer cannot find in the singing is left out. Cost: now and then a badly heard line is missing, and the user types it.
- Words in the recording's own file are used if there are at least 4 lines and 15 words. They count as unread.
- Words that nobody has read go when the recording is exchanged. Words that somebody has read stay.
- Words that the studio heard and nobody has read are not given to ACE Music to sing. It hears the recording itself, and better.
- ACE Music's remarks on the music are told by their small first letter and left out of the words that Claude brings. "[Solo: guitar]" becomes "[Solo]". Cost: a marker can lose an addition that somebody dictated.
- Words that arrive while somebody types never take the place of theirs. A button puts them in.
- Corrected words still need the tick that they may be used. Words confirmed without a change need one click.
- Writing words runs beside everything else and never stops a song. Singers are worked on in this order: what somebody waits for, words and spare versions, singers that are taken out in advance. Cost: a song that nobody has taken to ACE Music yet is split later.
- A version without a singer of its own is timed on the recording's singer, moved along the way. That singer is taken out for it if nobody has done so yet, also for words that were there before the version was. Cost: the song waits for that. By the estimate that was used before, the words of a short test song were up to 0.36 s off, on the singer 0.03 s.

**Speed**

The user, on the same day: "why is it slow? Is there any optimization needed". The first live song of 4 min 37 s needed 38 minutes for its words, and almost all of that went into taking out the singer.

- Where nobody will hear the singer, a smaller model takes them out: for words, and for the times of words. Measured on four covers against their own words: 803 of 951 were right, and 793 with the big model. In three of them 98 or 99 % of the words began within a tenth of a second of where the big one puts them, in the fourth 91 %. Cost: a quiet line can get lost, one of 183 here. The page names it, and it can be added.
- Wherever singer or music are heard, in covers and in songs that are re-produced, the big model stays.
- The small model works in steps of 10 s instead of 8. Cost: none was found.
- A voice for words only is kept without its music. If the song is re-produced later, the recording is split properly and that voice goes. Cost: then the work is done twice.
- The splitters are opened with 32-bit numbers, and the threads of all models wait calmly. Neither changes what comes out: the difference lies 70 dB below the song.
- How many threads are best is tried out on the server with the first pieces of each song, because nobody can tell beforehand. Cost: those pieces are a little slower. `VOICE_THREADS` with a single number turns it off.
- Not done, as the model already has the best form: another writing model. In 8 bits it writes seven times slower.
- The page names the time that is left instead of promising "a few minutes". Cost: it is an estimate that changes while one watches.

**Video, sound and files**

- The video plays the original singer, unless "Music only" is chosen. Cost: one click for a karaoke video without a singer. The choice is made when a song is created and on the page of its video.
- Such a video is called "Karaoke with Singer" and announced as a lyric video. Everything else would be untrue. Cost: two kinds of names in one folder.
- Lossless files and MP3s with the singer go into a folder "With the Singer". The library lists them too.
- The Cover tab offers "With the singer" and "Music only" as downloads. When comparing, "With the singer" is heard first, and every sound goes on at the same moment of the song.
- The song's MP3 is made when it is asked for, at 320 kbit/s. An MP3 that was uploaded is handed out as it came. Cost: a few seconds before the download of a WAV or FLAC starts.

**The pages, and changing the way**

- The Arrangement tab of an ordinary song has a panel below everything else, "Or keep the original singer", that leads to the new way.
- The tab with the words has a player for every song with a singer, because words can only be checked while one hears them.
- On narrow phones the names of the sounds wrap, long texts to copy stand under their button, and badges in lists are as wide as their words. This also changes two older pages a little.
- A finished song that changes over keeps its version and stays finished while its recording is split. Cost: a few minutes of computing if the user changes their mind twice. Changing back calls the splitting off, unless a version waits for it.
- A re-produced song needs no arrangement, and an arrangement that failed does not stop it.
- The two halves of another ACE Music song, dropped on a re-produced song, become a version of their own.

**How it was built**

- The changed direction was built from the user's direct instruction, without a separate approval of the changed design. Cost: some rework if a detail was meant differently.
- The plan was carried out without waiting for a review of it. The final review was done by its own author, which is weaker than a fresh pair of eyes.
- What the first approach decided about evening out the tempo and laying new music onto the recording went with it.
- Tests stand where they can run beside each other: the voice process, the whole way with a studio, and changing the way each have a file of their own.
