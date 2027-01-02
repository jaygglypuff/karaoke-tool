/** The heavy work, apart from the rules that ask for it. The browser does it in media.ts; tests use a stand-in. */
import type { Features } from '../shared/dsp.ts';
import type { Show } from '../shared/karaoke.ts';
import type { SyncInput } from '../shared/sync.ts';
import type { Line, Qc, Report } from '../shared/types.ts';

export { Final } from '../shared/final.ts';
/** A part of this page could not be fetched. Nothing is wrong with the song: the step waits until the connection is back. */
export class Unreachable extends Error { constructor() { super('A part of this page could not be loaded. Check your connection and try again.'); } }
export interface AudioInfo { ext: string; mime: string; duration: number; codec: string; sampleRate: number; channels: number }
export interface Studied { report: Report; peaks: number[]; features: Features }
export interface VideoOrder { show: Show; audio: Blob; background: Blob | null; logo: Blob | null; preview: boolean; signal: AbortSignal; onProgress: (p: number) => void }
export interface Engine {
  /** What a file really is, whatever its name says. */
  identify(file: Blob): Promise<AudioInfo>;
  /** The sound of a video, or of sound that is wrapped like one, as an MP3. Nothing if the file is a sound file already. */
  soundOf(file: Blob): Promise<Blob | null>;
  picture(file: Blob, logo: boolean): Promise<{ mime: string; still: boolean; duration: number | null; width: number; height: number }>;
  study(file: Blob, signal: AbortSignal): Promise<Studied>;
  /** Technical checks of a finished instrumental, next to everything `study` finds. `sung` tells that its words are timed on its own singer, `raised` by how many dB it was made louder. */
  inspect(file: Blob, o: { expected: number; sung: boolean; raised?: number }, signal: AbortSignal): Promise<Studied & { qc: Qc }>;
  /** One channel at `COMPARE_RATE`, to tell whether two files are the same take, and to draw. */
  sound(file: Blob): Promise<Float32Array>;
  toMp3(file: Blob, signal: AbortSignal, onProgress: (p: number) => void): Promise<Blob>;
  /** By how many dB music has to be raised to be as loud as the song it was taken out of. `late` is null if `song` is that song. If it is the singer alone, it tells how many seconds they lie behind the music. */
  lift(music: Blob, song: { file: Blob; late: number | null }, signal: AbortSignal): Promise<number>;
  /** The same music, louder by that many dB, without cutting off any peak. `wav` is null if it came as a format that loses something anyway. */
  raise(file: Blob, dB: number, signal: AbortSignal, onProgress: (p: number) => void): Promise<{ mp3: Blob; wav: Blob | null }>;
  /** Without a singer to listen to: an estimate from the harmony. */
  synchronize(i: SyncInput, signal: AbortSignal): Promise<{ lines: Line[]; method: string; confidence: number }>;
  /** The file that timing words on a singer needs. Claude's pages do not carry files of its kind, so the user adds it once. */
  timer: { file: string; url: string; bytes: number; sha256: string };
  /** `music` is set if `voice` is the whole song: its music alone, which lies `late` seconds behind it. The singer is then found from the two. */
  time(i: { voice: Blob; music: { file: Blob; late: number } | null; timer: Blob; lyrics: string; duration: number }, signal: AbortSignal, onProgress: (p: number) => void): Promise<{ lines: Line[]; unsung: string[]; method: string; confidence: number }>;
  video(o: VideoOrder): Promise<{ file: Blob; mime: string; duration: number; thumbnail: Blob | null }>;
}
