/** Child process: takes the singer out of a song, lays the files of other programs onto it, moves the original singer onto new music, writes down the words of a singer, or times them on one. The models need up to three gigabytes of memory, which are given back when this process ends. */
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { readFile } from 'node:fs/promises';
import { availableParallelism, cpus, setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import { listen, LISTEN_RATE, timeOnVoice, timeWords, type Recognizer } from '../../shared/align.ts';
import { carried, stretchesOf } from '../../shared/carry.ts';
import { alphabetOf, BANDS, dictate, layOut, type Writer } from '../../shared/dictate.ts';
import { liftFor, raise } from '../../shared/level.ts';
import { readLyrics } from '../../shared/lyrics.ts';
import { integratedLoudness, truePeak } from '../../shared/measure.ts';
import { COMPARE_RATE, sortFiles } from '../../shared/parts.ts';
import { HASTY, split, SPLIT_RATE, STRONG, type Stereo } from '../../shared/split.ts';
import type { Fitting } from '../../shared/quality.ts';
import { compareTakes, shifted, singerOf } from '../../shared/take.ts';
import { differences, inTune, piecesOf, WAY_RATE, wayOf } from '../../shared/way.ts';
import { decode, encode, probe } from './media.ts';
import { paced } from './pace.ts';
import { openWide } from './widen.ts';

/** A file, and how many seconds it lies behind the song. */
export interface Laid { file: string; late: number }
export interface Listening { models: { split: string; listen: string; letters: string; /** The first file of the model that writes. The others lie beside it. */ write?: string }; threads: number; /** The same for the splitter, which finds out by itself what is worth it. What listens afterwards gets as many. */ tries: number[] }
export interface Sorting { task: 'sort'; files: { name: string; file: string }[]; versions: { no: number; file: string }[]; only?: number }
/** Does `made` follow the recording, `song`? */
export interface Following { task: 'follow'; song: string; made: string }
export interface Splitting { task: 'split'; song: string; dir: string; /** Words came with it, so somebody most likely sings them. */ words?: boolean }
export interface Laying { task: 'stems'; music: Laid; voice?: Laid; song?: string; dir: string }
export interface Timing { task: 'time'; voice: string; /** Set if `voice` is the whole song: its music alone, in step with it. */ music?: string; /** Set if `voice` sings in the recording, `song`, and the words are for a version without a singer, `made`. */ along?: { song: string; made: string }; lyrics: string; duration: number }
export interface Separating { task: 'separate'; song: string; dir: string; /** Nothing but the words of the singer is wanted. Then the quick model does, and the music is not kept. */ words?: boolean }
export interface Remaking { task: 'remake'; /** Music that was made again from `song`. */ made: string; song: string; /** The two halves of the song. */ music: string; voice: string; dir: string }
export interface Dictating { task: 'dictate'; /** The singer alone. */ voice: string }
export type VoiceJob = Sorting | Following | (Listening & (Splitting | Laying | Timing | Separating | Remaking | Dictating));

process.once('message', async (j: VoiceJob) => {
  const tell = (p: number) => process.send?.({ progress: p });
  try { if (j.task !== 'sort') setPriority(10); process.send?.({ done: await (j.task === 'sort' ? sort(j) : j.task === 'follow' ? wayTo(j).then(Boolean) : j.task === 'split' ? apart(j, tell) : j.task === 'stems' ? lay(j, tell) : j.task === 'separate' ? separate(j, tell) : j.task === 'remake' ? remake(j, tell) : j.task === 'dictate' ? dictated(j, tell) : time(j, tell)) }, () => process.exit(0)); } catch (e) { process.send?.({ error: (e as Error).message }, () => process.exit(1)); }
});
/** How the models run. Without the two settings about memory they keep several gigabytes. Where other programs want the same processors, as on most servers, threads that are ready first must not use up their share by waiting busily for the others, and no thread may hold up the rest with a large portion of the work: that saves up to a third of the time there, and costs nothing on a computer that is idle. */
const how = (threads: number): InferenceSession.SessionOptions => ({ intraOpNumThreads: threads, interOpNumThreads: 1, executionMode: 'sequential', enableCpuMemArena: false, enableMemPattern: false, extra: { session: { dynamic_block_base: '4', intra_op: { spin_duration_us: '50' } } } }), open = (file: string, threads: number) => InferenceSession.create(file, how(threads));
/** Runs a model and hands out a copy of its answer, so that the memory of the answer itself can go at once. */
async function ask(s: InferenceSession, x: Float32Array, shape: number[]) { const o = (await s.run({ [s.inputNames[0]]: new Tensor('float32', x, shape) }))[s.outputNames[0]], data = (o.data as Float32Array).slice(), width = o.dims.at(-1)!; o.dispose(); return { data, width }; }
async function recognizer(j: Listening): Promise<Recognizer & { close(): Promise<void> }> { const s = await open(j.models.listen, j.threads); return { vocab: JSON.parse(await readFile(j.models.letters, 'utf8')), blank: 0, gap: 4, scale: false, run: (x) => ask(s, x, [1, x.length]), close: () => s.release() }; }
/** The model that writes: one part listens to a passage, the other finds the next piece of text. It works out what it heard only once, and wants that back every time, together with how far it has come. */
async function writer(j: Listening): Promise<Writer & { close(): Promise<void> }> {
  const file = (n: string) => join(dirname(j.models.write!), n), json = async (n: string) => JSON.parse(await readFile(file(n), 'utf8')), ear = await open(j.models.write!, j.threads), hand = await open(file('write-next.onnx'), Math.min(4, j.threads)), kept = hand.inputMetadata.filter((m) => m.name.startsWith('past_key_values.'));
  return { alphabet: alphabetOf(await json('write-pieces.json'), await json('write-settings.json')), close: async () => { await ear.release(); await hand.release(); }, async listen(sound) {
    const heard = (await ear.run({ [ear.inputNames[0]]: new Tensor('float32', sound, [1, BANDS, sound.length / BANDS]) }))[ear.outputNames[0]];
    return { forget: () => heard.dispose(), begin: () => {
      const past: Record<string, Tensor> = Object.fromEntries(kept.map((m) => [m.name, new Tensor('float32', new Float32Array(0), (m as { shape: readonly (number | string)[] }).shape.map((n, i) => (i === 2 ? 0 : i ? Number(n) : 1)))])); let begun = false;
      return async (tokens) => {
        const r = await hand.run({ input_ids: new Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]), encoder_hidden_states: heard, use_cache_branch: new Tensor('bool', [begun], [1]), ...past }), scores = (r.logits.data as Float32Array).slice(); r.logits.dispose();
        for (const { name } of kept) { const now = r[name.replace('past_key_values', 'present')]; if (begun && name.includes('.encoder.')) now.dispose(); else { past[name].dispose(); past[name] = now; } } begun = true; return scores;
      };
    } };
  } };
}
const mono = async (file: string, rate = LISTEN_RATE) => { const x = await decode(file, rate); return x.left.map((v, i) => (v + x.right[i]) / 2); };
/** The part of a file in which letters are heard. */
async function words(file: string, j: Listening, tell: (p: number) => void) { const r = await recognizer(j), h = await listen(await mono(file), r, [], { onProgress: tell }); await r.close(); return { share: h.spoken / h.frames, seconds: h.spoken / h.fps }; }

const peakOf = (x: Stereo) => { let p = 0; for (const c of [x.left, x.right]) for (const v of c) if (Math.abs(v) > p) p = Math.abs(v); return p; }, gain = (x: Stereo) => Math.min(1, 0.98 / (peakOf(x) || 1)), MP3 = ['-c:a', 'libmp3lame', '-b:a', '320k'], LOSSLESS = ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24'];
const loud = (x: Stereo, rate: number) => integratedLoudness([x.left, x.right], rate);
/** Writes both parts, listens once more to the music, and counts the seconds of words that are still in it. `song` is how loud the song is with its singer: without them the music would be softer, so it is raised to that. */
async function keep(music: Stereo, voice: Stereo | null, song: number, rate: number, j: Listening & { dir: string }, tell: (p: number) => void) {
  const file = (n: string) => join(j.dir, n); if (voice) await encode(voice, rate, 1, [['-ac', '1', '-ar', String(LISTEN_RATE), '-c:a', 'flac', file('voice.flac')]]);
  const both = [music.left, music.right], raised = liftFor(song, loud(music, rate), truePeak(both)); if (raised) raise(both, rate, raised);
  await encode(music, rate, raised ? 1 : gain(music), [[...LOSSLESS, file('music.flac')], [...MP3, file('music.mp3')]]);
  const left = await words(file('music.flac'), j, tell); return { music: file('music.flac'), mp3: file('music.mp3'), voice: voice && file('voice.flac'), left: left.share < NOBODY ? 0 : left.seconds, raised, duration: (await probe(file('music.flac'))).duration };
}
/** The singer, and the music without them. Tells how fast that went, which depends on the computer more than on anything else. */
async function halves(song: Stereo, j: Listening, tell: (p: number) => void, kind = STRONG) {
  const t0 = Date.now(); let pieces = 0; const m = paced(j.tries, async (threads) => { const s = await openWide(j.models.split, how(threads)); return { run: (x: Float32Array) => ask(s, x, kind.shape), close: () => s.release() }; }, { found: (threads) => { j.threads = threads; } });
  const r = await split(song, async (x) => { pieces++; return (await m.run(x)).data; }, { kind, onProgress: tell }); await m.close(); if (pieces) process.send?.({ pace: { processor: cpus()[0]?.model, processors: availableParallelism(), threads: j.threads, pieces, perPiece: Math.round((Date.now() - t0) / pieces) } }); return r;
}
/** A song counts as sung when letters are heard in this share of it. In sung covers it was 5 to 8 %, in instrumentals at most 0.2 %. */
const SUNG = 0.01, SUNG_WITH_WORDS = 0.003, NOBODY = 0.002;
async function apart(j: Listening & Splitting, tell: (p: number) => void) {
  if ((await words(j.song, j, (p) => tell(0.05 * p))).share < (j.words ? SUNG_WITH_WORDS : SUNG)) return null;
  const song = await decode(j.song, SPLIT_RATE), { voice, music } = await halves(song, j, (p) => tell(0.05 + 0.88 * p));
  return keep(music, voice, loud(song, SPLIT_RATE), SPLIT_RATE, j, (p) => tell(0.93 + 0.07 * p));
}
/** The files of another program, moved into step with the song and made as long as it. Without the song, both of them together are the song. */
async function lay(j: Listening & Laying, tell: (p: number) => void) {
  const rate = Math.min(48000, Math.max(44100, (await probe(j.music.file)).sampleRate)), laid = async (x: Laid, length?: number) => { const s = await decode(x.file, rate); return shifted(s, Math.round(x.late * rate), length ?? s.left.length); };
  const whole = j.song ? await decode(j.song, rate) : null, music = await laid(j.music, whole?.left.length), voice = j.voice ? await laid(j.voice, music.left.length) : null, both = whole ?? (voice ? { left: music.left.map((v, i) => v + voice.left[i]), right: music.right.map((v, i) => v + voice.right[i]) } : music), song = j.song || !voice ? null : join(j.dir, 'song.mp3'); tell(0.2);
  if (song) await encode(both, rate, gain(both), [[...MP3, song]]);
  return { ...(await keep(music, voice, loud(both, rate), rate, j, (p) => tell(0.3 + 0.7 * p))), song };
}
/** The music and the singer of a recording, each in full quality. Added together they are the recording. Or only the singer, for their words. Null if no words are heard from them. */
async function separate(j: Listening & Separating, tell: (p: number) => void) {
  const { voice, music } = await halves(await decode(j.song, SPLIT_RATE), j, (p) => tell(0.9 * p), j.words ? HASTY : STRONG), both = Math.min(gain(voice), gain(music)), file = (n: string) => join(j.dir, n); await encode(voice, SPLIT_RATE, both, [[...LOSSLESS, file('voice.flac')]]);
  if ((await words(file('voice.flac'), j, (p) => tell(0.9 + 0.1 * p))).share < NOBODY) return null;
  if (!j.words) await encode(music, SPLIT_RATE, both, [['-c:a', 'flac', '-sample_fmt', 's16', file('music.flac')]]); return { ...(j.words ? {} : { music: file('music.flac') }), voice: file('voice.flac'), duration: (await probe(file('voice.flac'))).duration }; // the music is only listened to and compared, so 16 bit do
}
/** Moves the singer of a recording onto music that was made again from it. That music stays as it is. Or says why it cannot be used. */
async function remake(j: Listening & Remaking, tell: (p: number) => void) {
  const refused = (why: string) => ({ refused: why }), rate = SPLIT_RATE, whole = await mono(j.song, WAY_RATE), old = await mono(j.music, WAY_RATE), made = await mono(j.made, WAY_RATE), file = (n: string) => join(j.dir, n);
  if ([whole, old].some((x) => compareTakes(x, made, WAY_RATE)?.exact)) return refused('This is your own recording again. Add the MP3 that ACE Music made from it.');
  const way = wayOf(whole, made); if (!way) return refused('This file does not follow your recording: its beats and its chords go another way. Is it the right song?'); tell(0.15);
  const heard = await words(j.made, j, (p) => tell(0.15 + 0.6 * p)); if (heard.share >= SUNG) return refused(`Somebody sings in this file for about ${Math.max(1, Math.round(heard.seconds))} s, and it has to be music only. Use the other version, or generate again.`);
  const was = loud(await decode(j.music, rate), rate), x = await decode(j.made, rate), voice = await decode(j.voice, rate), { keep, unsung } = stretchesOf(voice.left.map((v, i) => (v + voice.right[i]) / 2), rate, way, x.left.length / rate), moved = carried([voice.left, voice.right], rate, keep, x.left.length); tell(0.85);
  const louder = loud(x, rate) - was, g = Number.isFinite(louder) ? 10 ** (louder / 20) : 1, mixed = { left: x.left.map((v, i) => v + g * moved[0][i]), right: x.right.map((v, i) => v + g * moved[1][i]) }; raise([mixed.left, mixed.right], rate, 0); // as loud to the new music as to the old
  await encode(mixed, rate, 1, [[...LOSSLESS, file('mixed.flac')], [...MP3, file('sung.mp3')]]); await encode({ left: moved[0], right: moved[1] }, rate, 1, [['-ac', '1', '-ar', String(LISTEN_RATE), '-c:a', 'flac', file('voice.flac')]]); tell(0.95);
  const p = await probe(j.made), mp3 = /^mp3$/.test(p.format) ? undefined : file('music.mp3'); if (mp3) await encode(x, rate, gain(x), [[...MP3, mp3]]);
  const own = inTune(old, await mono(j.voice, WAY_RATE)), now = inTune(made, await mono(file('voice.flac'), WAY_RATE)), { left, added } = differences(way, whole.length / WAY_RATE, made.length / WAY_RATE), gone = left.reduce((s, [a, b]) => s + b - a, 0);
  const fit: Fitting = { found: 1 - gone / (whole.length / WAY_RATE), pace: way.pace, up: way.up, left, added, unsung, harmony: own === null || now === null || own < ON_NOTES ? null : now / own, score: way.score, same: way.passages.flatMap(piecesOf).map((p) => p.map((t) => Math.round(t * 100) / 100) as [number, number, number, number]) };
  return { mixed: file('mixed.flac'), sung: file('sung.mp3'), voice: file('voice.flac'), mp3, words: heard.share < NOBODY ? 0 : heard.seconds, fit, duration: p.duration };
}
/** The words of a singer, line by line. Null if none can be made out. */
async function dictated(j: Listening & Dictating, tell: (p: number) => void) {
  const x = await mono(j.voice), w = await writer(j), said = await dictate(x, w, { onProgress: (p) => tell(0.85 * p) }); await w.close(); if (!said.length) return null;
  const r = await recognizer(j), texts = said.map((s) => s.text), h = await listen(x, r, texts, { onProgress: (p) => tell(0.85 + 0.15 * p) }); await r.close(); return layOut(said, timeWords(h, texts)) || null;
}
/** Somebody who fits their own music less than this does not sing notes that could be compared. */
const ON_NOTES = 0.1;
const sort = (j: Sorting) => { const as = ({ file, ...x }: { file: string }) => ({ ...x, sound: () => mono(file, COMPARE_RATE) }); return sortFiles(j.files.map(as) as any, j.versions.map(as) as any, j.only); };
/** Where the new music plays what the recording plays. Null if it does not follow it. */
const wayTo = async (x: { song: string; made: string }) => wayOf(await mono(x.song, WAY_RATE), await mono(x.made, WAY_RATE));
async function time(j: Listening & Timing, tell: (p: number) => void) {
  let x: Float32Array = await mono(j.voice); if (j.music) x = singerOf(x, await mono(j.music), 0, LISTEN_RATE);
  if (j.along) { const way = await wayTo(j.along); if (!way) return null; [x] = carried([x], LISTEN_RATE, stretchesOf(x, LISTEN_RATE, way, j.duration).keep, Math.round(j.duration * LISTEN_RATE)); }
  const r = timeOnVoice(await listen(x, await recognizer(j), readLyrics(j.lyrics).lines.map((l) => l.text), { onProgress: tell }), j.lyrics, j.duration); return j.along ? { ...r, method: r.method.replace('the singer of this version', 'the singer of your recording, moved into step with this version') } : r;
}
