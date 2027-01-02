/** Child process: takes the singer out of a song, lays the files of other programs onto it, or times words on the singer. The models need up to three gigabytes of memory, which are given back when this process ends. */
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { readFile } from 'node:fs/promises';
import { setPriority } from 'node:os';
import { join } from 'node:path';
import { listen, LISTEN_RATE, timeOnVoice, type Recognizer } from '../../shared/align.ts';
import { liftFor, raise } from '../../shared/level.ts';
import { readLyrics } from '../../shared/lyrics.ts';
import { integratedLoudness, truePeak } from '../../shared/measure.ts';
import { COMPARE_RATE, sortFiles } from '../../shared/parts.ts';
import { split, SPLIT_RATE, STRONG, type Stereo } from '../../shared/split.ts';
import { shifted, singerOf } from '../../shared/take.ts';
import { decode, encode, probe } from './media.ts';

/** A file, and how many seconds it lies behind the song. */
export interface Laid { file: string; late: number }
export interface Listening { models: { split: string; listen: string; letters: string }; threads: number }
export interface Sorting { task: 'sort'; files: { name: string; file: string }[]; versions: { no: number; file: string }[]; only?: number }
export interface Splitting { task: 'split'; song: string; dir: string; /** Words came with it, so somebody most likely sings them. */ words?: boolean }
export interface Laying { task: 'stems'; music: Laid; voice?: Laid; song?: string; dir: string }
export interface Timing { task: 'time'; voice: string; /** Set if `voice` is the whole song: its music alone, in step with it. */ music?: string; lyrics: string; duration: number }
export type VoiceJob = Sorting | (Listening & (Splitting | Laying | Timing));

process.once('message', async (j: VoiceJob) => {
  const tell = (p: number) => process.send?.({ progress: p });
  try { if (j.task !== 'sort') setPriority(10); process.send?.({ done: await (j.task === 'sort' ? sort(j) : j.task === 'split' ? apart(j, tell) : j.task === 'stems' ? lay(j, tell) : time(j, tell)) }, () => process.exit(0)); } catch (e) { process.send?.({ error: (e as Error).message }, () => process.exit(1)); }
});
const open = (file: string, threads: number) => InferenceSession.create(file, { intraOpNumThreads: threads, interOpNumThreads: 1, executionMode: 'sequential', enableCpuMemArena: false, enableMemPattern: false }); // without these two it keeps several gigabytes
/** Runs a model and hands out a copy of its answer, so that the memory of the answer itself can go at once. */
async function ask(s: InferenceSession, x: Float32Array, shape: number[]) { const o = (await s.run({ [s.inputNames[0]]: new Tensor('float32', x, shape) }))[s.outputNames[0]], data = (o.data as Float32Array).slice(), width = o.dims.at(-1)!; o.dispose(); return { data, width }; }
async function recognizer(j: Listening): Promise<Recognizer & { close(): Promise<void> }> { const s = await open(j.models.listen, j.threads); return { vocab: JSON.parse(await readFile(j.models.letters, 'utf8')), blank: 0, gap: 4, scale: false, run: (x) => ask(s, x, [1, x.length]), close: () => s.release() }; }
const mono = async (file: string, rate = LISTEN_RATE) => { const x = await decode(file, rate); return x.left.map((v, i) => (v + x.right[i]) / 2); };
/** The part of a file in which letters are heard. */
async function words(file: string, j: Listening, tell: (p: number) => void) { const r = await recognizer(j), h = await listen(await mono(file), r, [], { onProgress: tell }); await r.close(); return { share: h.spoken / h.frames, seconds: h.spoken / h.fps }; }

const peakOf = (x: Stereo) => { let p = 0; for (const c of [x.left, x.right]) for (const v of c) if (Math.abs(v) > p) p = Math.abs(v); return p; }, gain = (x: Stereo) => Math.min(1, 0.98 / (peakOf(x) || 1)), MP3 = ['-c:a', 'libmp3lame', '-b:a', '320k'];
const loud = (x: Stereo, rate: number) => integratedLoudness([x.left, x.right], rate);
/** Writes both parts, listens once more to the music, and counts the seconds of words that are still in it. `song` is how loud the song is with its singer: without them the music would be softer, so it is raised to that. */
async function keep(music: Stereo, voice: Stereo | null, song: number, rate: number, j: Listening & { dir: string }, tell: (p: number) => void) {
  const file = (n: string) => join(j.dir, n); if (voice) await encode(voice, rate, 1, [['-ac', '1', '-ar', String(LISTEN_RATE), '-c:a', 'flac', file('voice.flac')]]);
  const both = [music.left, music.right], raised = liftFor(song, loud(music, rate), truePeak(both)); if (raised) raise(both, rate, raised);
  await encode(music, rate, raised ? 1 : gain(music), [['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', file('music.flac')], [...MP3, file('music.mp3')]]);
  const left = await words(file('music.flac'), j, tell); return { music: file('music.flac'), mp3: file('music.mp3'), voice: voice && file('voice.flac'), left: left.share < 0.002 ? 0 : left.seconds, raised, duration: (await probe(file('music.flac'))).duration };
}
/** A song counts as sung when letters are heard in this share of it. In sung covers it was 5 to 8 %, in instrumentals at most 0.2 %. */
const SUNG = 0.01, SUNG_WITH_WORDS = 0.003;
async function apart(j: Listening & Splitting, tell: (p: number) => void) {
  if ((await words(j.song, j, (p) => tell(0.05 * p))).share < (j.words ? SUNG_WITH_WORDS : SUNG)) return null;
  const s = await open(j.models.split, j.threads), song = await decode(j.song, SPLIT_RATE), { voice, music } = await split(song, async (x) => (await ask(s, x, STRONG.shape)).data, { kind: STRONG, onProgress: (p) => tell(0.05 + 0.88 * p) }); await s.release();
  return keep(music, voice, loud(song, SPLIT_RATE), SPLIT_RATE, j, (p) => tell(0.93 + 0.07 * p));
}
/** The files of another program, moved into step with the song and made as long as it. Without the song, both of them together are the song. */
async function lay(j: Listening & Laying, tell: (p: number) => void) {
  const rate = Math.min(48000, Math.max(44100, (await probe(j.music.file)).sampleRate)), laid = async (x: Laid, length?: number) => { const s = await decode(x.file, rate); return shifted(s, Math.round(x.late * rate), length ?? s.left.length); };
  const whole = j.song ? await decode(j.song, rate) : null, music = await laid(j.music, whole?.left.length), voice = j.voice ? await laid(j.voice, music.left.length) : null, both = whole ?? (voice ? { left: music.left.map((v, i) => v + voice.left[i]), right: music.right.map((v, i) => v + voice.right[i]) } : music), song = j.song || !voice ? null : join(j.dir, 'song.mp3'); tell(0.2);
  if (song) await encode(both, rate, gain(both), [[...MP3, song]]);
  return { ...(await keep(music, voice, loud(both, rate), rate, j, (p) => tell(0.3 + 0.7 * p))), song };
}
const sort = (j: Sorting) => { const as = ({ file, ...x }: { file: string }) => ({ ...x, sound: () => mono(file, COMPARE_RATE) }); return sortFiles(j.files.map(as) as any, j.versions.map(as) as any, j.only); };
async function time(j: Listening & Timing, tell: (p: number) => void) {
  const x = await mono(j.voice), h = await listen(j.music ? singerOf(x, await mono(j.music), 0, LISTEN_RATE) : x, await recognizer(j), readLyrics(j.lyrics).lines.map((l) => l.text), { onProgress: tell }); return timeOnVoice(h, j.lyrics, j.duration);
}
