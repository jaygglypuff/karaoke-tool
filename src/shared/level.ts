/** Without the voice, the music of a song is softer than the song was. This raises it to the same loudness. */
import { between } from './measure.ts';

/** No peak gets louder than this, in dBTP. It leaves a little room for what an MP3 adds. */
export const CEILING = -1;
const MOST = 6, HELD = 4, LEAST = 0.5;
/** By how many dB to raise the music so that it is as loud as the song with its singer. Peaks are held back by 4 dB at the most, so that it does not sound squeezed. Zero means: leave it as it is. */
export function liftFor(song: number, music: number, peak: number): number { const db = Math.min(song - music, MOST, CEILING - peak + HELD); return Number.isFinite(song - music) && db >= LEAST ? Math.round(db * 10) / 10 : 0; }

/** Makes the sound louder by that many dB, in place. Where a peak would go over the ceiling, all channels are turned down together for a few thousandths of a second, so nothing is cut off and nothing moves. */
export function raise(ch: readonly Float32Array[], rate: number, db: number): void {
  const n = ch[0].length, gain = 10 ** (db / 20), top = 10 ** (CEILING / 20) / gain, ahead = Math.max(1, Math.round(rate * 0.005)), back = 1 - Math.exp(-1 / (rate * 0.12)), allowed = new Float32Array(n).fill(1);
  for (const x of ch) between(x, top * 0.5, (i, v) => { if (v <= top) return; const a = top / v; if (a < allowed[i]) allowed[i] = a; if (i + 1 < n && a < allowed[i + 1]) allowed[i + 1] = a; });
  // what the loudest peak of the next 5 ms allows, reached in time, kept, and given back slowly
  const size = 2 ** Math.ceil(Math.log2(ahead + 1)), low = new Int32Array(size), at = (k: number) => k & (size - 1); let first = 0, end = 0, now = 1, sum = 0; const past = new Float32Array(ahead);
  for (let i = 0, j = 0; i < n; i++) {
    for (; j < n && j < i + ahead; j++) { while (end > first && allowed[low[at(end - 1)]] >= allowed[j]) end--; low[at(end++)] = j; }
    while (low[at(first)] < i) first++; const least = allowed[low[at(first)]];
    if (!i) { now = least; past.fill(now); sum = now * ahead; }
    now = least < now ? least : now + (least - now) * back; sum += now - past[i % ahead]; past[i % ahead] = now; const g = (gain * sum) / ahead; for (const x of ch) x[i] *= g;
  }
}
