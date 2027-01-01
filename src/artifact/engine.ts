/** The heavy work, apart from the rules that ask for it. The browser does it in media.ts; tests use a stand-in. */
import type { Features } from '../shared/dsp.ts';
import type { Show } from '../shared/karaoke.ts';
import type { SyncInput } from '../shared/sync.ts';
import type { Line, Qc, Report } from '../shared/types.ts';

/** A problem that trying again cannot solve. Its message is meant for the user. */
export class Final extends Error {}
/** A part of this page could not be fetched. Nothing is wrong with the song: the step waits until the connection is back. */
export class Unreachable extends Error { constructor() { super('A part of this page could not be loaded. Check your connection and try again.'); } }
export interface AudioInfo { ext: string; mime: string; duration: number; codec: string; sampleRate: number; channels: number }
export interface Studied { report: Report; peaks: number[]; features: Features }
export interface VideoOrder { show: Show; audio: Blob; background: Blob | null; logo: Blob | null; preview: boolean; signal: AbortSignal; onProgress: (p: number) => void }
export interface Engine {
  /** What a file really is, whatever its name says. */
  identify(file: Blob): Promise<AudioInfo>;
  picture(file: Blob, logo: boolean): Promise<{ mime: string; still: boolean; duration: number | null; width: number; height: number }>;
  study(file: Blob, signal: AbortSignal): Promise<Studied>;
  /** Technical checks of a finished instrumental, next to everything `study` finds. */
  inspect(file: Blob, expected: number, signal: AbortSignal): Promise<Studied & { qc: Qc }>;
  toMp3(file: Blob, signal: AbortSignal, onProgress: (p: number) => void): Promise<Blob>;
  synchronize(i: SyncInput, signal: AbortSignal): Promise<{ lines: Line[]; method: string; confidence: number }>;
  video(o: VideoOrder): Promise<{ file: Blob; mime: string; duration: number; thumbnail: Blob | null }>;
}
