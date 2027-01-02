/** Finds every passage of a recording in music that others played again. That music may leave parts out, play some of them twice, run faster, and be in another key.
 *  Other instruments play it, so the sound itself cannot be compared. But beats and notes still begin at the same moments, and the chords follow each other in the same order.
 *  The numbers here were measured on covers that ACE Music made in "Idea" and "Custom", and on sung covers against their own scores with bars cut out and played twice. */
import { makeFft } from './dsp.ts';

/** Both are compared in mono at this rate. */
export const WAY_RATE = 8000;
const FPS = 100, HOP = WAY_RATE / FPS, TONES = 4;
/** A stretch of the recording, in whole seconds, and for each of them the second of the new music where the same is played. */
export interface Passage { from: number; to: number; at: number[] }
export interface Way { /** In the order of both. */ passages: Passage[]; /** 1.06 is 6 % faster than the recording. */ pace: number; /** How many keys higher, 0 to 11. */ up: number; /** How much speaks for it, for each second of the recording. The same music had 1.7 and more. Other music had 0.1 to 1.2, and up to 1.55 when it was brought to the same tempo: then the singer does not fit it, which `inTune` tells. */ score: number }
export type Span = [from: number, to: number];
const SAME = 1.5, SHORTEST = 4, LEAST = 10;

const ffts = new Map<number, ReturnType<typeof makeFft>>(), fft = (n: number) => { let f = ffts.get(n); if (!f) ffts.set(n, (f = makeFft(n))); return f; };
const hann = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)), blank = (n: number, length: number) => Array.from({ length: n }, () => new Float32Array(length));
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
const EDGES = [1, 2, 3, 5, 8, 12, 18, 27, 40, 60, 90, 127], GROUP = [0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2], BEATS = 3;
/** Where beats begin, in three ranges, and after them where each of the twelve notes does. */
function beginnings(x: Float32Array): Float32Array[] {
  const frames = Math.floor(x.length / HOP), beats = blank(BEATS, frames), notes = blank(12, frames);
  let was = new Float64Array(GROUP.length); spectra(x, 256, (f, p) => { const now = was.map((_, b) => { let e = 1e-4; for (let k = EDGES[b]; k < EDGES[b + 1]; k++) e += p[k]; return Math.log(e); }); if (f) now.forEach((v, b) => { if (v > was[b]) beats[GROUP[b]][f] += v - was[b]; }); was = now; });
  const n = 2048, key = Array.from({ length: n / 2 }, (_, k) => { const f = (k * WAY_RATE) / n; return f > 110 && f < 2100 ? Math.round(69 + 12 * Math.log2(f / 440)) : -1; });
  let old = new Float64Array(128); spectra(x, n, (f, p) => { const now = new Float64Array(128); for (let k = 0; k < n / 2; k++) if (key[k] >= 0) now[key[k]] += p[k]; for (let m = 0; m < 128; m++) { now[m] = Math.log(1 + 0.5 * now[m]); if (f && now[m] > old[m]) notes[m % 12][f] += now[m] - old[m]; } old = now; });
  return [...beats, ...notes].map(level);
}
/** How strong each of the twelve notes is, four times a second. */
function tones(x: Float32Array): Float64Array[] {
  const n = 8192, run = fft(n), w = hann(n), out: Float64Array[] = [], re = new Float64Array(n), im = new Float64Array(n), m = new Float64Array(n / 2), low = Math.ceil((65 * n) / WAY_RATE), high = (2000 * n) / WAY_RATE;
  for (let c = 0; c < x.length; c += WAY_RATE / TONES) {
    for (let i = 0; i < n; i++) { re[i] = (x[c + i - n / 2] ?? 0) * w[i]; im[i] = 0; } run(re, im); for (let k = 0; k < n / 2; k++) m[k] = Math.hypot(re[k], im[k]); const notes = new Float64Array(12); let all = 0;
    for (let k = low; k < high; k++) if (m[k] > m[k - 1] && m[k] >= m[k + 1]) { const d = (m[k - 1] - m[k + 1]) / (2 * (m[k - 1] - 2 * m[k] + m[k + 1]) || 1), p = 69 + 12 * Math.log2(((k + d) * WAY_RATE) / n / 440), near = Math.round(p); notes[near % 12] += Math.sqrt(m[k]) * Math.max(0, 1 - 2 * Math.abs(p - near)); all += m[k]; } // between two keys it says little
    out.push(all > 1 ? notes : new Float64Array(12));
  }
  return out;
}
/** Less their average and equally long, so that the product of two says how alike they are: 1 is the same chord. */
const chords = (h: Float64Array[]) => h.map((a) => { let m = 0, s = 0; for (const v of a) m += v / 12; for (const v of a) s += (v - m) ** 2; s = Math.sqrt(s); return s > 1e-9 ? a.map((v) => (v - m) / s) : new Float64Array(12); });

/** How alike the chords are around each second of the recording and each place of the new music, as an average over 6 s. */
function byChords(a: Float64Array[], b: Float64Array[], seconds: number, per: number, places: number, each: number, up: number): Float32Array[] {
  const step = TONES / per, half = 3 * per, I = (seconds - 1) * per + 1, B = Array.from({ length: places }, (_, p) => b[Math.min(b.length - 1, Math.round(p * step * each))]), cos = new Float32Array(I * places);
  for (let i = 0; i < I; i++) { const x = a[Math.min(a.length - 1, Math.round(i * step))]; for (let p = 0; p < places; p++) { const y = B[p]; let d = 0; for (let k = 0; k < 12; k++) d += x[k] * y[(k + up) % 12]; cos[i * places + p] = d; } }
  const out = blank(seconds, places); for (let g = 1 - I; g < places; g++) { // along each diagonal, with a running sum
    const i0 = Math.max(0, -g), n = Math.min(I - i0, places - Math.max(0, g)), at = (k: number) => cos[(i0 + k) * places + i0 + k + g]; let sum = 0, c = 0; for (let k = 0; k < Math.min(n, half); k++) { sum += at(k); c++; }
    for (let k = 0; k < n; k++) { if (k + half < n) { sum += at(k + half); c++; } if (k > half) { sum -= at(k - half - 1); c--; } if ((i0 + k) % per === 0 && c > half / 2) out[(i0 + k) / per][i0 + k + g] = sum / c; }
  }
  return out;
}
/** What it costs to leave the line once, and to begin or end elsewhere than both do. Every second on the line brings in what speaks for it, every second beside it nothing. */
const LEAP = 8, EDGE = 3;
/** The best way through: a place for every second, or -1. It never goes back. `per` places make a second, and from one second to the next it may be up to `most` places off, which costs. */
function through(speaks: Float32Array[], per: number, most: number, give: number): { score: number; at: Int32Array } {
  const n = speaks.length, P = speaks[0].length, BEGAN = 100, BACK = 101, step = Array.from({ length: n }, () => new Uint8Array(P)), left = Array.from({ length: n }, () => new Int32Array(P)), price = Array.from({ length: 2 * most + 1 }, (_, d) => ((d - most) / give) ** 2 / 2);
  let here = new Float64Array(P), away = new Float64Array(P).fill(-1e9); for (let p = 0; p < P; p++) { here[p] = speaks[0][p] - Math.min(EDGE, p / per); step[0][p] = BEGAN; }
  for (let w = 1; w < n; w++) {
    const now = new Float64Array(P), gone = new Float64Array(P), e = speaks[w], s = step[w], l = left[w]; let best = -1e9, who = 0;
    for (let p = 0; p < P; p++) { if (here[p] > best) { best = here[p]; who = p; } if (best - LEAP / 2 > away[p]) { gone[p] = best - LEAP / 2; l[p] = who; } else { gone[p] = away[p]; l[p] = -1; } }
    for (let p = 0; p < P; p++) {
      let v = -Math.min(EDGE, w, p / per), k = BEGAN; const back = Math.min(P - 1, p + (per >> 1)), again = p < per / 2 ? -1e9 : away[back] - LEAP / 2; if (again > v) { v = again; k = BACK; }
      for (let d = Math.max(0, p - per + most - P + 1); d <= 2 * most; d++) { const q = p - per + most - d; if (q < 0) break; const c = here[q] - price[d]; if (c > v) { v = c; k = d; } } now[p] = v + e[p]; s[p] = k;
    }
    here = now; away = gone;
  }
  let top = -1e9, p = 0, off = false; for (let q = 0; q < P; q++) { const v = here[q] - Math.min(EDGE, (P - 1 - q) / per); if (v > top) { top = v; p = q; off = false; } if (away[q] + LEAP / 2 - EDGE > top) { top = away[q] + LEAP / 2 - EDGE; p = q; off = true; } }
  const at = new Int32Array(n).fill(-1); for (let w = n - 1; w >= 0; ) {
    if (off) { const g = left[w][p]; w--; if (g >= 0) { p = g; off = false; } continue; }
    at[w] = p; const k = step[w][p]; w--; if (k === BEGAN) break; if (k === BACK) { off = true; p = Math.min(P - 1, p + (per >> 1)); } else p = p - per + most - k;
  }
  return { score: top / n, at };
}
/** Seconds that follow each other without a leap. */
function runs(at: ArrayLike<number>, per: number, most: number): [from: number, to: number][] { const out: [number, number][] = []; for (let w = 0; w < at.length; w++) { if (at[w] < 0) continue; const l = out.at(-1); if (l && l[1] === w - 1 && Math.abs(at[w] - at[w - 1] - per) <= most) l[1] = w; else out.push([w, w]); } return out; }

/** `each` is how many seconds the new music takes for one of the recording. It is mostly this near to 1, and never further from it than the second pair. */
const QUICK = 0.86, SLOW = 1.16, QUICKEST = 0.7, SLOWEST = 1.45;
/** How music repeats itself: after how many frames the same beats and notes come back, whatever the order of its parts. */
function itself(h: Float32Array[], most: number): Float64Array {
  let n = 1; while (n < h[0].length + most) n *= 2; const run = fft(n), out = new Float64Array(most + 1);
  for (const kind of [h.slice(0, BEATS), h.slice(BEATS)]) { const p = new Float64Array(n), q = new Float64Array(n); for (const x of kind) { const re = new Float64Array(n), im = new Float64Array(n); re.set(x); run(re, im); for (let k = 0; k < n; k++) p[k] += re[k] ** 2 + im[k] ** 2; } run(p, q); const all = p[0] || 1; for (let l = 0; l <= most; l++) out[l] += p[l] / all; }
  return out;
}
/** What `each` may be, the likeliest first. It is `clear` if nothing else comes near. `far` is set if something beyond the usual is likelier than all of them. */
function pacesOf(a: Float32Array[], b: Float32Array[]): { each: number[]; clear: boolean; far?: number } {
  const from = FPS / 4, to = 10 * FPS, x = itself(a, to), y = itself(b, Math.ceil(to * SLOWEST) + 1), like = (each: number) => { let sx = 0, sy = 0, xx = 0, yy = 0, xy = 0; const n = to - from + 1; for (let l = from; l <= to; l++) { const p = l * each, q = Math.floor(p), u = x[l], v = y[q] + (y[q + 1] - y[q]) * (p - q); sx += u; sy += v; xx += u * u; yy += v * v; xy += u * v; } return (xy - (sx * sy) / n) / Math.sqrt((xx - sx ** 2 / n) * (yy - sy ** 2 / n) || 1); };
  const all: { each: number; v: number }[] = []; for (let each = QUICKEST; each <= SLOWEST; each += 0.0005) all.push({ each, v: like(each) });
  const peaks = all.filter((p, i) => p.v > 0.2 && p.v >= (all[i - 1]?.v ?? 1) && p.v > (all[i + 1]?.v ?? 1)).sort((p, q) => q.v - p.v), usual = (p: { each: number }) => p.each > QUICK && p.each < SLOW, top: typeof all = []; for (const p of peaks.filter(usual)) if (top.every((t) => Math.abs(t.each - p.each) > 0.01)) top.push(p);
  return { each: top.slice(0, 2).map((p) => p.each), clear: top.length > 0 && top[0].v > 0.5 && top[0].v > 2 * (top[1]?.v ?? 0), far: peaks[0] && !usual(peaks[0]) ? peaks[0].each : undefined };
}
/** By the chords alone, twice a second: `each`, if it is not `known`, and how many keys higher. `each` is measured along the longest stretch, `rough` is in hundredths. */
function paceAndKey(a: Float64Array[], b: Float64Array[], seconds: number, length: number, known?: number): { each: number; rough: number; up: number } {
  const all = (h: Float64Array[]) => { const m = new Float64Array(12); for (const v of h) for (let i = 0; i < 12; i++) m[i] += v[i]; return m; }, ma = all(a), mb = all(b), keys = Array.from({ length: 12 }, (_, s) => ({ s, v: ma.reduce((t, v, i) => t + v * mb[(i + s) % 12], 0) })).sort((p, q) => q.v - p.v).slice(0, 3);
  let best: { score: number; each: number; up: number; at: Int32Array } = { score: -Infinity, each: 1, up: 0, at: new Int32Array() }; for (const { s: up } of keys) for (let k = -14; k <= 14; k++) {
    if (known && k) continue; const each = known ?? 1 + k / 100, places = Math.floor((length / each) * 2); if (places < 8) continue; const e = byChords(a, b, seconds, 2, places, each, up); for (const row of e) for (let p = 0; p < places; p++) row[p] = 5 * (row[p] - 0.4);
    const r = through(e, 2, 1, 1); if (r.score > best.score) best = { ...r, each, up };
  }
  const [from, to] = runs(best.at, 2, 1).sort((p, q) => q[1] - q[0] - (p[1] - p[0]))[0] ?? [0, 0], rough = best.each; if (known || to - from < 20) return { each: rough, rough, up: best.up };
  const mt = (from + to) / 2; let mp = 0, u = 0, v = 0; for (let t = from; t <= to; t++) mp += best.at[t] / 2 / (to - from + 1); for (let t = from; t <= to; t++) { u += (t - mt) * (best.at[t] / 2 - mp); v += (t - mt) ** 2; } const each = (u / v) * rough; return { each: each > QUICK && each < SLOW ? each : rough, rough, up: best.up };
}

/** Each second of the recording is compared by 6 s around it. In frames. */
const HALF = 3 * FPS;
/** How alike the beginnings of beats and notes are, for every second of the recording at every place of the new music, in spreads above the average of all places. */
function byBeginnings(a: Float32Array[], b: Float32Array[], seconds: number, up: number): Float32Array[] {
  const L = 2 * HALF, S = 4096, N = S / 2 + 1, V = S - L, run = fft(S), places = b[0].length, blocks = Math.ceil(places / V), C = a.length, pair = (c: number) => b[c < BEATS ? c : BEATS + ((c - BEATS + up) % 12)], energy = [new Float64Array(places), new Float64Array(places)];
  /** Of two real signals at once. */ const both = (x: Float64Array, y: Float64Array) => { run(x, y); const out = [0, 1, 2, 3].map(() => new Float64Array(N)); for (let k = 0; k < N; k++) { const j = (S - k) % S; out[0][k] = (x[k] + x[j]) / 2; out[1][k] = (y[k] - y[j]) / 2; out[2][k] = (y[k] + y[j]) / 2; out[3][k] = (x[j] - x[k]) / 2; } return out; };
  const spectrum = (read: (c: number) => (i: number) => number) => { const out: Float64Array[] = []; for (let c = 0; c < C; c += 2) { const f = read(c), g = c + 1 < C ? read(c + 1) : () => 0, x = new Float64Array(S), y = new Float64Array(S); for (let i = 0; i < S; i++) { x[i] = f(i); y[i] = g(i); } const r = both(x, y); out.push(r[0], r[1]); if (c + 1 < C) out.push(r[2], r[3]); } return out; };
  const other = Array.from({ length: blocks }, (_, k) => spectrum((c) => { const y = pair(c); return (i) => y[k * V + i - HALF] ?? 0; }));
  for (let c = 0; c < C; c++) { const y = pair(c), sum = energy[c < BEATS ? 0 : 1]; let e = 0; for (let k = 0; k < L; k++) e += (y[k - HALF] ?? 0) ** 2; for (let p = 0; p < places; p++) { sum[p] += e; e += (y[p + HALF] ?? 0) ** 2 - (y[p - HALF] ?? 0) ** 2; } }
  return Array.from({ length: seconds }, (_, w) => {
    const at = w * FPS, own = [0, 0], A = spectrum((c) => { const x = a[c]; return (i) => { const v = i < L ? x[at - HALF + i] ?? 0 : 0; own[c < BEATS ? 0 : 1] += v * v; return v; }; }), got = [new Float32Array(places), new Float32Array(places)], out = new Float32Array(places);
    for (let k = 0; k < blocks; k++) { // beats come back as the real part, notes as the imaginary one
      const re = new Float64Array(S), im = new Float64Array(S), B = other[k];
      for (let c = 0; c < C; c++) { const u = A[2 * c], v = A[2 * c + 1], x = B[2 * c], y = B[2 * c + 1], note = c >= BEATS; for (let i = 0; i < N; i++) { const r = x[i] * u[i] + y[i] * v[i], q = y[i] * u[i] - x[i] * v[i], j = S - i; if (note) { re[i] -= q; im[i] += r; if (i && j > i) { re[j] += q; im[j] += r; } } else { re[i] += r; im[i] += q; if (i && j > i) { re[j] += r; im[j] -= q; } } } }
      run(im, re); for (let i = 0; i < V && k * V + i < places; i++) { got[0][k * V + i] = re[i] / S; got[1][k * V + i] = im[i] / S; } // the transform with its two halves exchanged is the one back
    }
    let kinds = 0; got.forEach((z, kind) => { let m = 0, s = 0; for (let p = 0; p < places; p++) { z[p] /= Math.sqrt(own[kind] * Math.max(energy[kind][p], 1e-2) + 1e-9); m += z[p] / places; } for (const v of z) s += (v - m) ** 2 / places; s = Math.sqrt(s); if (s < 1e-6) return; kinds++; for (let p = 0; p < places; p++) out[p] += (z[p] - m) / s; });
    if (kinds === 2) for (let p = 0; p < places; p++) out[p] /= Math.SQRT2; return out;
  });
}
/** How much beats and notes count against chords, and from where on they speak for a place. */
const MOST = 5, GIVE = 2, join = (starts: Float32Array, chord: Float32Array) => Float32Array.from(starts, (z, p) => { const j = Math.min(chord.length - 1, (p * TONES) / FPS), q = Math.floor(j), h = chord[q] + ((chord[q + 1] ?? chord[q]) - chord[q]) * (j - q); return 0.5 * (Math.min(z, 8) - 1.5) + 5 * (h - 0.4); });
const faster = (x: Float32Array, each: number) => { const y = new Float32Array(Math.floor((x.length - 1) / each)); for (let i = 0; i < y.length; i++) { const p = i * each, q = Math.floor(p), f = p - q; y[i] = x[q] * (1 - f) + (x[q + 1] ?? 0) * f; } return y; };

/** The way from the recording to the new music. Null if it is other music. Both are mono at `WAY_RATE`. */
export function wayOf(recording: Float32Array, made: Float32Array): Way | null {
  if (Math.min(recording.length, made.length) < LEAST * WAY_RATE) return null; const seconds = Math.floor(recording.length / WAY_RATE) + 1, a = beginnings(recording), b = beginnings(made), ta = chords(tones(recording)), tb = chords(tones(made));
  const search = (each: number, up: number) => { const y = b.map((x) => faster(x, each)), starts = byBeginnings(a, y, seconds, up), chord = byChords(ta, tb, seconds, TONES, Math.ceil((y[0].length * TONES) / FPS), each, up); return { ...through(starts.map((z, w) => join(z, chord[w])), FPS, MOST, GIVE), starts, each, up }; };
  const beat = pacesOf(a, b), known = (each?: number) => paceAndKey(ta, tb, seconds, made.length / WAY_RATE, each), g = known(beat.clear ? beat.each[0] : undefined), tries = beat.clear ? [[beat.each[0], g.up]] : [...beat.each.map((each) => [each, g.up]), [g.each, g.up], [g.rough, g.up], [1, g.up], [1, 0]]; // chords that repeat can hide a cut and look like another pace. Most music keeps its own
  if (beat.far) tries.push([beat.far, known(beat.far).up]); // music at another pace can still be patched together from bits that happen to fit, so the right pace has to be among them
  const best = tries.filter(([each, up], i) => !tries.slice(0, i).some(([e, u]) => u === up && Math.abs(e - each) < 0.002)).map(([each, up]) => search(each, up)).reduce((x, y) => (y.score > x.score ? y : x));
  const passages = runs(best.at, FPS, 2 * MOST).filter(([from, to]) => to - from >= SHORTEST).map((r) => exactly(best, r)); if (best.score < SAME || !passages.length) return null;
  let t = 0, m = 0; for (const p of passages) { t += p.to - p.from; m += p.at.at(-1)! - p.at[0]; } return { passages, pace: t / m, up: best.up, score: best.score };
}
/** Around the way that was found in hundredths of a second, the one that fits best without jumping, in steps of 2 ms. */
function exactly({ at, starts, each }: { at: Int32Array; starts: Float32Array[]; each: number }, [from, to]: [number, number]): Passage {
  const MS = 2, SIDE = 30, EASY = 12, wide = 2 * SIDE + 1, far = 20, n = to - from + 1, line = Array.from({ length: n }, (_, i) => at[from] + ((at[to] - at[from]) * i) / Math.max(1, n - 1)), near = Array.from({ length: n }, (_, i) => { let s = 0, c = 0; for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) { s += at[from + j] - line[j]; c++; } return line[i] + s / c; });
  const value = (i: number, l: number) => { const z = starts[from + i], p = near[i] + ((l - SIDE) * MS * FPS) / 1000, k = Math.floor(p); return k >= 0 && k + 1 < z.length ? (z[k] + (z[k + 1] - z[k]) * (p - k)) / 2 : 0; }, steps = Array.from({ length: n }, (_, i) => (i ? ((near[i] - near[i - 1] - (line[1] - line[0])) * 1000) / FPS / MS : 0));
  let sum = new Float64Array(wide); const came = Array.from({ length: n }, () => new Int16Array(wide)); for (let i = 0; i < n; i++) { const next = new Float64Array(wide); for (let l = 0; l < wide; l++) { let m = i ? -Infinity : 0; if (i) for (let q = Math.max(0, l - far); q <= Math.min(wide - 1, l + far); q++) { const v = sum[q] - (((l - q + steps[i]) * MS) / EASY) ** 2 / 2; if (v > m) { m = v; came[i][l] = q; } } next[l] = m + value(i, l); } sum = next; }
  let l = sum.indexOf(Math.max(...sum)); const way = new Array<number>(n); for (let i = n - 1; i >= 0; i--) { way[i] = ((near[i] + ((l - SIDE) * MS * FPS) / 1000) / FPS) * each; l = came[i][l]; }
  const straight = (i: number) => way[0] + ((way[n - 1] - way[0]) * i) / Math.max(1, n - 1), off = way.map((v, i) => v - straight(i)), even = way.map((_, i) => { let s = 0, c = 0; for (let j = -3; j <= 3; j++) { const k = i + j; if (k < 0 || k >= n) continue; const g = 4 - Math.abs(j); s += g * off[k]; c += g; } return straight(i) + s / c; });
  const first = even.reduce((s, v, i) => s + v - i, 0) / n; return { from, to, at: even.every((v, i) => Math.abs(v - i - first) <= 0.008) ? even.map((_, i) => first + i) : even }; // nobody hears less, and then the singer stays as they are
}

/** Where a second of the recording is in the new music. Beyond the ends of the passage it goes on at the same pace. */
export function placeIn({ from, at }: Passage, t: number): number { const i = Math.max(0, Math.min(at.length - 2, Math.floor(t - from))); return at[i] + (at[i + 1] - at[i]) * (t - from - i); }
/** The way through a passage in straight pieces, none of them more than a twentieth of a second beside it: from, to, and the same two in the new music. People who play do not keep their tempo to the hundredth. */
export function piecesOf({ from, at }: Passage): [from: number, to: number, there: number, until: number][] {
  const cut = (i: number, j: number): number[] => { let far = 0.05, k = 0; for (let m = i + 1; m < j; m++) { const d = Math.abs(at[m] - at[i] - ((at[j] - at[i]) * (m - i)) / (j - i)); if (d > far) { far = d; k = m; } } return k ? [...cut(i, k), ...cut(k, j)] : [i]; }, ends = [...cut(0, at.length - 1), at.length - 1];
  return ends.slice(1).map((j, m) => [from + ends[m], from + j, at[ends[m]], at[j]]);
}
/** And back. */
export function timeAt({ from, at }: Passage, place: number): number { let i = 0, j = at.length - 2; while (i < j) { const m = (i + j + 1) >> 1; if (at[m] <= place) i = m; else j = m - 1; } return from + i + (place - at[i]) / (at[i + 1] - at[i]); }
/** What the new music leaves out, in seconds of the recording, and what it has more, in seconds of its own. Both are as long as given here. */
export function differences({ passages }: Way, recording: number, made: number): { left: Span[]; added: Span[] } {
  const left: Span[] = [], added: Span[] = [], note = (to: Span[], a: number, b: number) => { if (b - a > 1) to.push([Math.max(0, a), b]); }, first = passages[0], last = passages.at(-1)!, CLOSE = 4, end = last.at.at(-1)!;
  if (Math.min(first.from, first.at[0]) < CLOSE) { note(left, 0, timeAt(first, 0)); note(added, 0, placeIn(first, 0)); } else { note(left, 0, first.from); note(added, 0, first.at[0]); }
  passages.slice(1).forEach((b, i) => {
    const a = passages[i], out = b.from - a.to - 1, more = b.at[0] - a.at.at(-1)! - 1, t = (a.to + b.from) / 2, x = (a.at.at(-1)! + b.at[0]) / 2;
    if (out < 2) note(added, placeIn(a, t), placeIn(b, t)); else if (more < 1) note(left, timeAt(a, x), timeAt(b, x)); else { note(left, a.to, b.from); note(added, a.at.at(-1)!, b.at[0]); }
  });
  if (Math.min(recording - last.to, made - end) < CLOSE) { note(left, timeAt(last, made), recording); note(added, placeIn(last, recording), made); } else { note(left, last.to, recording); note(added, end, made); } return { left, added };
}
function alike(a: Float64Array, b: Float64Array): number { let ma = 0, mb = 0; for (let i = 0; i < 12; i++) { ma += a[i] / 12; mb += b[i] / 12; } let s = 0, p = 0, q = 0; for (let i = 0; i < 12; i++) { const u = a[i] - ma, v = b[i] - mb; s += u * v; p += u * u; q += v * v; } return p > 1e-9 && q > 1e-9 ? s / Math.sqrt(p * q) : 0; }
/** How well a singer fits the music under them. It says something only beside the same of other music. Null if too little is sung, or not on notes. */
export function inTune(music: Float32Array, voice: Float32Array): number | null {
  const sung = tones(voice), loud = sung.map((h) => h.reduce((s, v) => s + v, 0)), top = [...loud].sort((a, b) => b - a)[Math.floor(loud.length / 10)] ?? 0, when = loud.flatMap((v, i) => (v > top / 4 && v > 0 ? [i] : [])); if (when.length < 20) return null;
  const notes = tones(music); return when.reduce((s, i) => s + (notes[i] ? alike(sung[i], notes[i]) : 0), 0) / when.length;
}
