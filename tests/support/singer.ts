/** A singer made of numbers: what a recognizer would hear, with known answers. */
import type { Heard } from '../../src/shared/align.ts';

const LETTERS = "abcdefghijklmnopqrstuvwxyz'";
export const VOCAB = Object.fromEntries([...LETTERS].map((c, i) => [c, i + 2])), FPS = 50;
export type Sung = [word: string, start: number, end: number];
/** What a recognizer says about these words: each letter for a moment, spread over the word, and nothing in between. The numbers are those of real ones. */
export function sing(seconds: number, words: Sung[], o: { noise?: [number, number][]; quiet?: [number, number][] } = {}): Heard {
  const frames = Math.round(seconds * FPS), width = LETTERS.length + 2, logp = new Float32Array(frames * width).fill(-10), level = new Float32Array(frames).fill(-70), at = (t: number, k: number) => t * width + k;
  for (let t = 0; t < frames; t++) logp[at(t, 0)] = -0.01;
  const loud = (a: number, b: number) => { for (let t = Math.round(a * FPS); t < Math.min(frames, Math.round(b * FPS)); t++) level[t] = -18; };
  for (const [w, s, e] of words) {
    loud(s, e); const step = ((e - s) * FPS) / w.length;
    [...w.toLowerCase()].forEach((c, i) => { const t = Math.round(s * FPS + i * step); for (let k = 1; k < width; k++) logp[at(t, k)] = -9; logp[at(t, 0)] = -3; logp[at(t, VOCAB[c])] = -0.05; });
  }
  for (const [a, b] of o.noise ?? []) loud(a, b); // a voice, but no words
  for (const [a, b] of o.quiet ?? []) for (let t = Math.round(a * FPS); t < Math.round(b * FPS); t++) level[t] = -70;
  return { logp, width, frames, fps: FPS, level, letters: VOCAB, blank: 0, gap: 1 };
}
export const phrase = (from: number, text: string, each = 0.5): Sung[] => text.split(' ').map((w, i) => [w, from + i * each, from + (i + 1) * each - 0.06]);
