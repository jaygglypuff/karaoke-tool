/** Takes the singer out of a cover or a recording, puts them on new music, writes down their words, and times these on them. */
import { fork } from 'node:child_process';
import { env } from '../env.ts';
import type { timeOnVoice } from '../../shared/align.ts';
import { ensureModel, LETTERS, LISTENER, QUICK, SPLITTER, WRITER } from './models.ts';
import { identifyAudio } from './media.ts';
import type { Part } from '../../shared/parts.ts';
import type { Fitting } from '../../shared/quality.ts';
import type { Dictating, Laying, Listening, Remaking, Separating, Sorting, Splitting, Timing, VoiceJob } from './voice-process.ts';

export interface Options { signal: AbortSignal; onProgress?: (p: number) => void }
export interface Apart { /** The same take without the singer, lossless and as MP3. Exactly as long as the song. */ music: string; mp3: string; /** The singer alone, as the timer needs it. */ voice: string; /** Seconds of words that can still be heard in the music. */ left: number; /** By how many dB the music was made louder, so that it is as loud as the song. */ raised: number; duration: number }
/** The same from the files of another program. `song` is both together, if the song itself was not there. */
export type Laid = Omit<Apart, 'voice'> & { voice: string | null; song: string | null };

/** A recording in two: its music, 16 bit, to compare the new music with, and its singer, 24 bit, who is mixed once more. Equally long, and equally loud to each other as they were. */
export interface Halves { music: string; voice: string; duration: number }
/** New music with the original singer on top, lossless and as MP3. All exactly as long as the new music, which is not touched. */
export interface Remade { mixed: string; sung: string; /** The singer alone, as the timer needs it. */ voice: string; /** The music as an MP3, if it came as something else. */ mp3?: string; duration: number; /** Seconds of words that are heard in the new music. */ words: number; fit: Fitting }

/** What was found to be worth it last. */
let threads = env.voiceThreads[0];
async function listening<T>(job: Splitting | Laying | Timing | Separating | Remaking | Dictating, o: Options): Promise<T> { const [split, listen, letters] = [await ensureModel(job.task === 'separate' && job.words ? QUICK : SPLITTER), await ensureModel(LISTENER), await ensureModel(LETTERS)], write = job.task === 'dictate' ? await ensureModel(WRITER) : undefined; return work({ ...job, models: { split, listen, letters, write }, threads, tries: env.voiceThreads } satisfies Listening & typeof job, o); }
function work<T>(job: VoiceJob, o: Options): Promise<T> {
  return new Promise((ok, bad) => {
    const c = fork(new URL('./voice-process.ts', import.meta.url), { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'], serialization: 'advanced' }), kill = () => c.kill('SIGKILL'); let done: { value: T } | undefined, error: Error | undefined;
    o.signal.addEventListener('abort', kill, { once: true }); if (o.signal.aborted) kill();
    c.on('message', (m: any) => { if (m.progress !== undefined) o.onProgress?.(m.progress); if (m.pace) { threads = m.pace.threads; if (!env.test) console.log(JSON.stringify({ at: new Date().toISOString(), voice: job.task, ...m.pace })); } if ('done' in m) done = { value: m.done }; if (m.error) error = new Error(m.error); }); c.on('error', (e) => { error = e; });
    c.on('close', () => { o.signal.removeEventListener('abort', kill); done ? ok(done.value) : bad(error ?? new Error(o.signal.aborted ? 'The work was stopped' : 'Taking out the singer ended unexpectedly. The server may be short of memory.')); }); c.send(job);
  });
}
/** Splits a song into the band and the singer. Null means that nobody sings words in it: then it already is an instrumental, and stays as it is. */
export async function takeApart(song: string, dir: string, o: Options & { words?: boolean }): Promise<Apart | null> {
  await identifyAudio(song); return listening<Apart | null>({ task: 'split', song, dir, words: o.words }, o);
}
/** Splits the original recording. Null means that no singer is heard in it. */
export async function separate(song: string, dir: string, o: Options): Promise<Halves | null> { await identifyAudio(song); return listening<Halves | null>({ task: 'separate', song, dir }, o); }
/** Takes out the singer alone, 24 bit, for nothing but their words: in a quarter of the time, and not as cleanly. Null means that no singer is heard. */
export async function singerAlone(song: string, dir: string, o: Options): Promise<Omit<Halves, 'music'> | null> { await identifyAudio(song); return listening<Omit<Halves, 'music'> | null>({ task: 'separate', song, dir, words: true }, o); }
/** Moves the original singer onto music that was made again. `refused` says why that is not possible. */
export async function remake(x: Omit<Remaking, 'task' | 'dir'>, dir: string, o: Options): Promise<{ refused: string } | Remade> { await identifyAudio(x.made); return listening<{ refused: string } | Remade>({ task: 'remake', ...x, dir }, o); }
/** Uses what another program made of the song instead: the music, and the singer if it is there. */
export const layStems = (x: Omit<Laying, 'task' | 'dir'>, dir: string, o: Options) => listening<Laid>({ task: 'stems', ...x, dir }, o);
/** `music` is for a whole song instead of a voice: its music alone, so that the singer can be found from the two. */
export const timeOnSinger = (voice: string, lyrics: string, duration: number, { music, ...o }: Options & { music?: string }) => listening<ReturnType<typeof timeOnVoice>>({ task: 'time', voice, music, lyrics, duration }, o);
/** The same for a version without a singer: the one of the recording, `song`, is moved into step with it, `made`. Null if that version does not follow the recording. */
export const timeAlong = (voice: string, along: { song: string; made: string }, lyrics: string, duration: number, o: Options) => listening<ReturnType<typeof timeOnVoice> | null>({ task: 'time', voice, along, lyrics, duration }, o);
/** Whether a version follows the recording, so that `timeAlong` can time words for it. */
export const follows = (song: string, made: string, o: Options) => work<boolean>({ task: 'follow', song, made }, o);
/** Writes down what a singer sings, line by line. Null means that no words can be made out. */
export const writeDown = (voice: string, o: Options) => listening<string | null>({ task: 'dictate', voice }, o);
/** Tells what files that came together are, and which version they belong to. It compares whole songs, so it has a process of its own: the web server goes on answering. */
export const sortParts = (files: Sorting['files'], versions: Sorting['versions'], only?: number) => work<Part[] | string>({ task: 'sort', files, versions, only }, { signal: AbortSignal.timeout(120_000) });
