/** Takes the singer out of a finished song. A model works on the spectrum of pieces of the song; this file cuts them, turns them into spectra and back, and joins them without a seam. */
import { makeFft } from './dsp.ts';

export interface Stereo { left: Float32Array; right: Float32Array }
export const SPLIT_RATE = 44100;
/** Real and imaginary part of left and right: four blocks of `bins` frequencies by `frames` moments. */
type Spectrum = Float32Array;
/** What a kind of model expects, and how its answer is to be read. */
export interface Splitter {
  size: number; hop: number; frames: number; bins: number; /** Samples in a piece, and from one piece to the next. */ piece: number; step: number; window: Float64Array; scale: number;
  /** Whether it wants every song at the same level. */ level: boolean;
  /** The shape of its input. */ shape: number[]; input(s: Spectrum): Float32Array; voice(answer: Float32Array, s: Spectrum): Spectrum;
}
export type Model = (spectrum: Float32Array) => Promise<Float32Array>;

/** Small and quick: SCNet, which also runs in a browser. It answers with four spectra: drums, bass, the rest, the voice. */
export const LIGHT: Splitter = { size: 4096, hop: 1024, frames: 338, bins: 2049, piece: 343980, step: 257985, window: new Float64Array(4096).fill(1), scale: 1 / 64, level: true, shape: [1, 4, 2049, 338], input: (s) => s, voice: (a) => a.subarray((3 * a.length) / 4) };
/** Much cleaner, and four to five times the work: a Mel-Band RoFormer. It answers with what to multiply the spectrum by to get the voice. */
export const STRONG: Splitter = {
  size: 2048, hop: 441, frames: 1100, bins: 1025, piece: 484659, step: 352800, window: Float64Array.from({ length: 2048 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 2048)), scale: 1, level: false, shape: [1, 2050, 1100, 2],
  input(s) { const { bins, frames } = this, n = bins * frames, out = new Float32Array(4 * n); for (let c = 0; c < 2; c++) for (let k = 0; k < bins; k++) for (let f = 0, o = (2 * k + c) * frames * 2, i = 2 * c * n + k * frames; f < frames; f++, o += 2, i++) { out[o] = s[i]; out[o + 1] = s[n + i]; } return out; },
  voice(a, s) { const { bins, frames } = this, n = bins * frames, out = new Float32Array(4 * n); for (let c = 0; c < 2; c++) for (let k = 0; k < bins; k++) for (let f = 0, o = (2 * k + c) * frames * 2, i = 2 * c * n + k * frames; f < frames; f++, o += 2, i++) { out[i] = s[i] * a[o] - s[n + i] * a[o + 1]; out[n + i] = s[i] * a[o + 1] + s[n + i] * a[o]; } return out; },
};

/** The same in larger steps: neighbouring pieces share one second instead of three. That does for a singer whose words are all that is wanted, and it leaves out every fifth piece. */
export const HASTY: Splitter = { ...STRONG, step: 441000 };

/** The way to the spectrum of a piece and back. Both channels go through one transform: left as the real part, right as the imaginary one. */
function transform({ size, hop, frames, bins, window, scale }: Splitter) {
  const fft = makeFft(size), re = new Float64Array(size), im = new Float64Array(size), half = size / 2, n = bins * frames, long = (frames - 1) * hop, cover = new Float64Array(long + size); for (let f = 0; f < frames; f++) for (let i = 0; i < size; i++) cover[f * hop + i] += window[i] ** 2; // how much the overlapping frames add up to at each sample
  return {
    there(l: Float32Array, r: Float32Array): Spectrum {
      const out = new Float32Array(4 * n), at = (i: number) => (i < 0 ? -i : i >= long ? 2 * (long - 1) - i : i);
      for (let f = 0; f < frames; f++) {
        for (let i = 0; i < size; i++) { const k = at(f * hop + i - half); re[i] = (l[k] ?? 0) * window[i]; im[i] = (r[k] ?? 0) * window[i]; }
        fft(re, im);
        for (let k = 0; k < bins; k++) { const j = (size - k) % size, o = k * frames + f; out[o] = ((re[k] + re[j]) / 2) * scale; out[n + o] = ((im[k] - im[j]) / 2) * scale; out[2 * n + o] = ((im[k] + im[j]) / 2) * scale; out[3 * n + o] = ((re[j] - re[k]) / 2) * scale; }
      }
      return out;
    },
    back(s: Spectrum, length: number): Stereo {
      const left = new Float32Array(length), right = new Float32Array(length);
      for (let f = 0; f < frames; f++) {
        for (let k = 0; k < bins; k++) { const o = k * frames + f, a = s[o], b = s[n + o], c = s[2 * n + o], d = s[3 * n + o], j = (size - k) % size; re[j] = a + d; im[j] = c - b; re[k] = a - d; im[k] = b + c; }
        fft(im, re); // with the parts swapped this is the way back
        for (let i = 0; i < size; i++) { const t = f * hop + i - half; if (t < 0 || t >= length) continue; const k = window[i] / (scale * size * Math.max(cover[t + half], 1e-8)); left[t] += re[i] * k; right[t] += im[i] * k; }
      }
      return { left, right };
    },
  };
}

/** The voice alone, and everything else. Added together they are exactly the song, so the music has its length, its tempo and its take. */
export async function split(x: Stereo, run: Model, o: { kind?: Splitter; parallel?: number; signal?: AbortSignal; onProgress?: (p: number) => void } = {}): Promise<{ voice: Stereo; music: Stereo }> {
  const kind = o.kind ?? LIGHT, { piece, step } = kind, { there, back } = transform(kind), L = x.left.length, voice = { left: new Float32Array(L), right: new Float32Array(L) }, weight = new Float32Array(L), starts: number[] = []; for (let a = 0; ; a += step) { starts.push(a); if (a + piece >= L) break; }
  let sum = 0, sq = 0; for (let i = 0; i < L; i++) sum += x.left[i] + x.right[i]; const middle = sum / (2 * L || 1); for (let i = 0; i < L; i++) sq += (x.left[i] - middle) ** 2 + (x.right[i] - middle) ** 2; const dev = Math.sqrt(sq / (2 * L || 1)), mean = kind.level ? middle : 0, by = kind.level ? dev : 1;
  if (dev > 1e-7) {
    let next = 0, done = 0; const fade = piece - step, cut = (c: Float32Array, a: number) => (kind.level ? Float32Array.from(c.subarray(a, a + piece), (s) => (s - mean) / by) : c.subarray(a, a + piece));
    const work = async () => {
      while (next < starts.length) {
        o.signal?.throwIfAborted(); const a = starts[next++], l = cut(x.left, a), r = cut(x.right, a), spec = there(l, r), s = back(kind.voice(await run(kind.input(spec)), spec), l.length);
        for (let i = 0; i < l.length; i++) { const w = Math.min(i + 1, piece - i, fade); voice.left[a + i] += s.left[i] * w; voice.right[a + i] += s.right[i] * w; weight[a + i] += w; } o.onProgress?.(++done / starts.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(o.parallel ?? 1, starts.length) }, work));
    for (let i = 0; i < L; i++) { voice.left[i] = (voice.left[i] / weight[i]) * by + mean; voice.right[i] = (voice.right[i] / weight[i]) * by + mean; }
  }
  return { voice, music: { left: x.left.map((v, i) => v - voice.left[i]), right: x.right.map((v, i) => v - voice.right[i]) } };
}
