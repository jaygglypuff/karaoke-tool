/** Lays music that was played again on the original. Other instruments play the same notes, so the sound itself cannot be compared, but beats and notes still begin at the same moments.
 *  The numbers here were measured on instrumentals that ACE-Step's Cover made at strength 0.5 without any text. */
import { makeFft } from './dsp.ts';

/** Both are compared in mono at this rate. */
export const FIT_RATE = 8000;
const FPS = 100, HOP = FIT_RATE / FPS;
/** The original is compared in windows of 6 s, one every 2 s, each at every distance of up to 5 s. In frames. */
const LEN = 600, STEP = 200, REACH = 500, SHARE = STEP / LEN;
/** How clearly it has to be the same music. In their place covers reached 6 to 20, other songs at most 4.7 there and 5.7 anywhere else. */
const CLEAR = 5.5, CLEAR_ELSEWHERE = 7.5;
/** ACE Music begins where the original begins (covers: within 35 ms) and ends where it ends. So a place this close to the beginning wins if it is almost as good as the best one, and if the length is right too, even when another one is better. In frames. */
const NEAR = 12, NEARLY = 0.9, NEARLY_AT_LENGTH = 0.7, LENGTH = 0.25 * FIT_RATE;
/** From here on, a second place is as good as the first. */
const TIE = 0.8;
/** Of soft music without clear beats nothing can be said this way. Then a length this close to the original's has to do. */
const ABOUT = 3 * FIT_RATE;

/** How far the new music lies behind the original: `late[i]` seconds at the original's second `at[i]`. The points are evenly spaced. */
export interface Fit { at: number[]; late: number[]; /** How clearly the two are the same music. */ score: number; /** It begins where the original does. */ near: boolean; /** False if the beats say nothing, or if other places fit as well and the length does not decide it. Somebody should listen. */ sure: boolean }

const ffts = new Map<number, ReturnType<typeof makeFft>>(), fft = (n: number) => { let f = ffts.get(n); if (!f) ffts.set(n, (f = makeFft(n))); return f; };
const hann = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
/** The spectrum around every frame. Two real signals go through one transform. */
function spectra(x: Float32Array, n: number, each: (frame: number, power: Float64Array) => void) {
  const run = fft(n), w = hann(n), re = new Float64Array(n), im = new Float64Array(n), p = new Float64Array(n / 2), q = new Float64Array(n / 2), frames = Math.floor(x.length / HOP);
  for (let f = 0; f < frames; f += 2) {
    for (let i = 0; i < n; i++) { const at = f * HOP + i - n / 2; re[i] = (x[at] ?? 0) * w[i]; im[i] = (x[at + HOP] ?? 0) * w[i]; } run(re, im);
    for (let k = 0; k < n / 2; k++) { const j = (n - k) % n, a = re[k] + re[j], b = im[k] - im[j], c = im[k] + im[j], d = re[j] - re[k]; p[k] = (a * a + b * b) / 4; q[k] = (c * c + d * d) / 4; }
    each(f, p); if (f + 1 < frames) each(f + 1, q);
  }
}
/** Less its own average over a second, so that loud parts do not weigh more than soft ones. */
function level(x: Float32Array): Float32Array {
  const half = FPS / 2, y = new Float32Array(x.length); let sum = 0; for (let i = 0; i < Math.min(half, x.length); i++) sum += x[i];
  for (let i = 0; i < x.length; i++) { y[i] = x[i] - sum / (Math.min(x.length, i + half) - Math.max(0, i - half)); sum += (x[i + half] ?? 0) - (x[i - half] ?? 0); } return y;
}
/** Bands for the beats, in bins of a 256-point spectrum, and the group each belongs to: bass, middle, treble. */
const EDGES = [1, 2, 3, 5, 8, 12, 18, 27, 40, 60, 90, 127], GROUP = [0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2];
interface Traces { beats: Float32Array[]; notes: Float32Array[]; frames: number }
/** Where beats begin in three ranges, and where each of the twelve notes does. */
function traces(x: Float32Array): Traces {
  const frames = Math.floor(x.length / HOP), blank = (n: number) => Array.from({ length: n }, () => new Float32Array(frames)), beats = blank(3), notes = blank(12);
  let was = new Float64Array(GROUP.length); spectra(x, 256, (f, p) => { const now = was.map((_, b) => { let e = 1e-4; for (let k = EDGES[b]; k < EDGES[b + 1]; k++) e += p[k]; return Math.log(e); }); if (f) now.forEach((v, b) => { if (v > was[b]) beats[GROUP[b]][f] += v - was[b]; }); was = now; });
  const n = 2048, key = Array.from({ length: n / 2 }, (_, k) => { const f = (k * FIT_RATE) / n; return f > 110 && f < 2100 ? Math.round(69 + 12 * Math.log2(f / 440)) : -1; });
  let old = new Float64Array(128); spectra(x, n, (f, p) => { const now = new Float64Array(128); for (let k = 0; k < n / 2; k++) if (key[k] >= 0) now[key[k]] += p[k]; for (let m = 0; m < 128; m++) { now[m] = Math.log(1 + 0.5 * now[m]); if (f && now[m] > old[m]) notes[m % 12][f] += now[m] - old[m]; } old = now; });
  return { beats: beats.map(level), notes: notes.map(level), frames };
}
/** How alike a window of the original is to the new music at each distance, in spreads above the average of them all. Null if there is nothing to compare. */
function likeness(a: Float32Array[], b: Float32Array[], at: number): Float64Array | null {
  const size = 2 ** Math.ceil(Math.log2(2 * (LEN + REACH))), run = fft(size), sr = new Float64Array(size), si = new Float64Array(size), there = new Float64Array(2 * REACH + 1), from = at - REACH, last = b[0].length; let own = 0;
  for (let c = 0; c < a.length; c++) {
    const x = new Float64Array(size), y = new Float64Array(size); for (let i = Math.max(0, -at); i < LEN && at + i < a[c].length; i++) { y[i] = a[c][at + i]; own += y[i] ** 2; } for (let i = Math.max(0, -from); i < LEN + 2 * REACH && from + i < last; i++) x[i] = b[c][from + i];
    let e = 0; for (let i = 0; i < LEN; i++) e += x[i] ** 2; for (let d = 0; d <= 2 * REACH; d++) { there[d] += e; e += x[d + LEN] ** 2 - x[d] ** 2; }
    run(x, y); for (let k = 0; k < size; k++) { const j = (size - k) % size, xr = x[k] + x[j], xi = y[k] - y[j], yr = y[k] + y[j], yi = x[j] - x[k]; sr[k] += xr * yr + xi * yi; si[k] += xi * yr - xr * yi; }
  }
  run(si, sr); let mean = 0, spread = 0; const z = there.map((e, d) => sr[d] / size / Math.sqrt(own * Math.max(e, 1e-3) + 1e-9)); // the transform with its two halves exchanged is the one back
  for (const v of z) mean += v / z.length; for (const v of z) spread += (v - mean) ** 2 / z.length; spread = Math.sqrt(spread); return spread > 1e-6 ? z.map((v) => (v - mean) / spread) : null;
}
interface Windows { /** The middle of each, in frames. */ at: number[]; z: (Float64Array | null)[]; middle: number }
function compare(a: Traces, b: Traces): Windows {
  const at: number[] = [], z: (Float64Array | null)[] = [];
  for (let f = 0; f < a.frames; f += STEP) { const beats = likeness(a.beats, b.beats, f - LEN / 2), notes = likeness(a.notes, b.notes, f - LEN / 2); at.push(f); z.push(beats && notes ? beats.map((v, d) => (v + notes[d]) / Math.SQRT2) : null); } return { at, z, middle: a.frames / 2 };
}
interface Straight { off: number; slope: number; score: number }
/** How much speaks for one distance with one change of tempo, over the whole song. About the square root of its length: single windows prove little. */
function speaksFor(w: Windows, off: number, slope: number): number { let sum = 0, n = 0; w.at.forEach((t, i) => { const d = Math.round(off + slope * (t - w.middle)) + REACH, z = w.z[i]; if (z && d >= 0 && d <= 2 * REACH) { sum += z[d]; n++; } }); return n ? (sum * SHARE) / Math.sqrt(n * SHARE) : 0; }

/** The best place of all, and the best one that begins where the original begins. There the tempo may be a little off, if the length is off by as much. `longer` is in frames. */
function places(w: Windows, longer: number): { near: Straight; top: Straight; best: Float64Array } {
  const best = new Float64Array(2 * REACH + 1), none: Straight = { off: 0, slope: 0, score: 0 }, close = (x: number) => Math.abs(x) <= NEAR; let top = none, near = none;
  for (let off = -REACH; off <= REACH; off++) { best[off + REACH] = speaksFor(w, off, 0); if (best[off + REACH] > top.score) top = { off, slope: 0, score: best[off + REACH] }; }
  for (let k = -20; k <= 20; k++) for (let off = -REACH; off <= REACH; off++) { const slope = k * 0.00025, end = off + slope * w.middle; if (!close(off - slope * w.middle) || !(close(end) || close(end - longer))) continue; const score = k ? speaksFor(w, off, slope) : best[off + REACH]; if (score > near.score) near = { off, slope, score }; }
  return { near, top, best };
}
/** Finds the new music's place on the original. `other`: it is not the same music. `unclear`: several places fit equally well, and it does not begin where the original does. */
export function fitOf(original: Float32Array, made: Float32Array): Fit | 'other' | 'unclear' {
  if (made.length < (LEN * HOP) / 2 || original.length < (LEN * HOP) / 2) return 'other';
  const w = compare(traces(original), traces(made)), longer = made.length - original.length, apart = Math.abs(longer), { near, top, best } = places(w, longer / HOP);
  const others = (than: Straight, share: number) => best.some((score, i) => Math.abs(i - REACH - than.off) > 15 && score > share * than.score), elsewhere = top.score >= CLEAR_ELSEWHERE;
  if (near.score >= CLEAR && near.score >= (apart <= LENGTH ? NEARLY_AT_LENGTH : NEARLY) * top.score) return { ...follow(w, near), score: near.score, near: true, sure: apart <= LENGTH || !others(near, NEARLY) };
  if (elsewhere && !others(top, TIE)) return { ...follow(w, top), score: top.score, near: false, sure: true };
  if (apart <= (elsewhere ? LENGTH : ABOUT)) return { at: [0, original.length / FIT_RATE], late: [0, 0], score: near.score, near: true, sure: false }; return elsewhere ? 'unclear' : 'other';
}
/** Around the straight line, the way that fits best without jumping. In steps of 2 ms, and at most 150 ms away from the line. */
function follow({ at, z, middle }: Windows, line: Straight): Pick<Fit, 'at' | 'late'> {
  const MS = 2, SIDE = 75, GIVE = 12, most = (0.005 * (STEP / FPS) * 1000) / MS, wide = 2 * SIDE + 1, straight = at.map((t) => line.off + line.slope * (t - middle));
  const value = (i: number, l: number) => { const y = z[i], d = straight[i] + ((l - SIDE) * MS * FPS) / 1000 + REACH, k = Math.floor(d); return y && k >= 0 && k < 2 * REACH ? (y[k] + (y[k + 1] - y[k]) * (d - k)) * SHARE : 0; };
  let sum = new Float64Array(wide); const from = at.map(() => new Int16Array(wide));
  at.forEach((_, i) => { const next = new Float64Array(wide); for (let l = 0; l < wide; l++) { let m = i ? -Infinity : 0; if (i) for (let q = Math.max(0, l - most); q <= Math.min(wide - 1, l + most); q++) { const v = sum[q] - (((l - q) * MS) / GIVE) ** 2; if (v > m) { m = v; from[i][l] = q; } } next[l] = m + value(i, l); } sum = next; });
  let l = sum.indexOf(Math.max(...sum)); const way = new Array<number>(at.length); for (let i = at.length - 1; i >= 0; i--) { way[i] = straight[i] / FPS + ((l - SIDE) * MS) / 1000; l = from[i][l]; }
  const late = way.map((_, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - 3); j <= Math.min(way.length - 1, i + 3); j++) { const g = 4 - Math.abs(j - i); s += g * way[j]; n += g; } return s / n; }), mean = late.reduce((s, v) => s + v, 0) / late.length;
  const even = late.every((v) => Math.abs(v - mean) <= 0.008); return { at: at.map((t) => t / FPS), late: even ? late.map(() => (Math.abs(mean) < 0.005 ? 0 : mean)) : late }; // nobody hears less, and untouched music stays as good as it is
}
export function lateAt({ at, late }: Pick<Fit, 'at' | 'late'>, t: number): number {
  const p = at.length > 1 ? (t - at[0]) / (at[1] - at[0]) : 0, i = Math.min(at.length - 2, Math.floor(p)); return p <= 0 ? late[0] : p >= at.length - 1 ? late[at.length - 1] : late[i] + (late[i + 1] - late[i]) * (p - i);
}

/** Weights to read a sound between two samples, for 512 places between them. */
const TAPS = 32, FINE = 512;
let weights: Float32Array | undefined;
function between(): Float32Array {
  if (weights) return weights; const w = new Float32Array((FINE + 1) * TAPS);
  for (let p = 0; p <= FINE; p++) { const row = w.subarray(p * TAPS, (p + 1) * TAPS); let sum = 0; for (let k = 0; k < TAPS; k++) { const d = k - TAPS / 2 + 1 - p / FINE, a = (2 * Math.PI * d) / TAPS; row[k] = Math.abs(d) >= TAPS / 2 ? 0 : (d ? Math.sin(Math.PI * d) / (Math.PI * d) : 1) * (0.42 + 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a)); sum += row[k]; } for (let k = 0; k < TAPS; k++) row[k] /= sum; }
  return (weights = w);
}
/** Plays one channel of the new music in step with the original, and makes it exactly `length` samples long. What is missing at either end is silent. */
export function fitted(x: Float32Array, rate: number, fit: Pick<Fit, 'at' | 'late'>, length: number): Float32Array {
  const y = new Float32Array(length);
  if (fit.late.every((v) => v === fit.late[0])) { const d = Math.round(fit.late[0] * rate), part = x.subarray(Math.max(0, d), Math.max(0, d + length)); if (-d < length) y.set(part.subarray(0, length - Math.max(0, -d)), Math.max(0, -d)); return y; }
  const w = between(), block = Math.round(rate / 50); let now = lateAt(fit, 0) * rate; // the curve is straight within a fiftieth of a second
  for (let i = 0; i < length; i += block) {
    const next = lateAt(fit, (i + block) / rate) * rate, step = (next - now) / block;
    for (let j = 0; j < block && i + j < length; j++) { const p = i + j + now + step * j, a = Math.floor(p), row = Math.round((p - a) * FINE) * TAPS, s = a - TAPS / 2 + 1; let v = 0; for (let k = Math.max(0, -s), end = Math.min(TAPS, x.length - s); k < end; k++) v += x[s + k] * w[row + k]; y[i + j] = v; }
    now = next;
  }
  return y;
}
/** Seconds at either end in which the original can be heard but the new music, which is `made` seconds long, has not begun yet or is over already. */
export function uncovered(original: Float32Array, made: number, fit: Pick<Fit, 'at' | 'late'>): { start: number; end: number } {
  const size = FIT_RATE / 20, loud: number[] = []; for (let i = 0; i + size <= original.length; i += size) { let e = 0; for (let k = i; k < i + size; k++) e += original[k] ** 2; loud.push(Math.sqrt(e / size)); }
  const heard = Math.max(1e-4, 0.01 * ([...loud].sort((a, b) => b - a)[Math.floor(loud.length / 20)] ?? 0)); let start = 0, end = 0;
  loud.forEach((v, i) => { if (v < heard) return; const t = (i + 0.5) / 20, p = t + lateAt(fit, t); if (p < 0) start++; else if (p > made) end++; }); return { start: start / 20, end: end / 20 };
}

/** How strong each of the twelve notes is, four times a second. */
function tones(x: Float32Array): Float64Array[] {
  const n = 8192, run = fft(n), w = hann(n), out: Float64Array[] = [], re = new Float64Array(n), im = new Float64Array(n), m = new Float64Array(n / 2), low = Math.ceil((65 * n) / FIT_RATE), high = (2000 * n) / FIT_RATE;
  for (let c = 0; c < x.length; c += FIT_RATE / 4) {
    for (let i = 0; i < n; i++) { re[i] = (x[c + i - n / 2] ?? 0) * w[i]; im[i] = 0; } run(re, im); for (let k = 0; k < n / 2; k++) m[k] = Math.hypot(re[k], im[k]); const notes = new Float64Array(12); let all = 0;
    for (let k = low; k < high; k++) if (m[k] > m[k - 1] && m[k] >= m[k + 1]) { const d = (m[k - 1] - m[k + 1]) / (2 * (m[k - 1] - 2 * m[k] + m[k + 1]) || 1), p = 69 + 12 * Math.log2(((k + d) * FIT_RATE) / n / 440), near = Math.round(p); notes[near % 12] += Math.sqrt(m[k]) * Math.max(0, 1 - 2 * Math.abs(p - near)); all += m[k]; } // between two keys it says little
    out.push(all > 1 ? notes : new Float64Array(12));
  }
  return out;
}
function alike(a: Float64Array, b: Float64Array): number { let ma = 0, mb = 0; for (let i = 0; i < 12; i++) { ma += a[i] / 12; mb += b[i] / 12; } let s = 0, p = 0, q = 0; for (let i = 0; i < 12; i++) { const u = a[i] - ma, v = b[i] - mb; s += u * v; p += u * u; q += v * v; } return p > 1e-9 && q > 1e-9 ? s / Math.sqrt(p * q) : 0; }
/** How well the singer fits the new music, as a share of how well they fit the original: near 1 in the same harmonies, mostly under 0.3 in another key. All three lie in step. Null if too little is sung, or not on notes. */
export function harmony(original: Float32Array, made: Float32Array, voice: Float32Array): number | null {
  const sung = tones(voice), loud = sung.map((h) => h.reduce((s, v) => s + v, 0)), top = [...loud].sort((a, b) => b - a)[Math.floor(loud.length / 10)] ?? 0, when = loud.flatMap((v, i) => (v > top / 4 && v > 0 ? [i] : [])); if (when.length < 20) return null;
  const fits = (x: Float32Array) => { const music = tones(x); return when.reduce((s, i) => s + (music[i] ? alike(sung[i], music[i]) : 0), 0) / when.length; }, own = fits(original); return own < 0.1 ? null : fits(made) / own;
}
