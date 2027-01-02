/** Whether two files are the same take, and how far one lies behind the other. The sounds are made here, so the answers are known. */
import { describe, expect, test } from 'vitest';
import { makeFft } from '../src/shared/dsp.ts';
import { compareTakes, looksLikeVoice, shifted, singerOf, stemRole } from '../src/shared/take.ts';

const RATE = 8000, rnd = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
/** A band: drums, bass and chords, with the small differences in time and strength that make each take its own. */
function band(seconds: number, seed: number, tempo = 100) {
  const x = new Float32Array(Math.round(seconds * RATE)), r = rnd(seed), beat = 60 / tempo, roots = [55, 41.2, 49, 36.7];
  for (let k = 0; k * beat < seconds; k++) {
    const at = k * beat + (r() - 0.5) * 0.02, root = roots[(k >> 2) % 4], loud = 0.5 + 0.5 * r();
    for (let i = Math.max(0, Math.round(at * RATE)), n = 0; n < 0.3 * RATE && i < x.length; i++, n++) { const t = n / RATE; x[i] += loud * (0.5 * Math.sin(2 * Math.PI * 60 * t) * Math.exp(-t * 18) + 0.25 * (r() - 0.5) * Math.exp(-t * 40)); }
    for (let i = Math.max(0, Math.round(at * RATE)), n = 0; n < beat * RATE && i < x.length; i++, n++) { const t = n / RATE, e = Math.min(1, t / 0.01) * Math.exp(-t * 2); x[i] += 0.16 * e * (Math.sin(2 * Math.PI * root * t) + 0.7 * Math.sin(2 * Math.PI * root * 2 * t) + 0.4 * Math.sin(2 * Math.PI * root * 3 * t + r() * 0.1) + 0.3 * Math.sin(2 * Math.PI * root * 5.04 * t)); }
  }
  return x;
}
/** A singer: notes with overtones between 180 and 1,500 Hz, with pauses. */
function singer(seconds: number, seed: number) {
  const x = new Float32Array(Math.round(seconds * RATE)), r = rnd(seed); let t = 2;
  while (t < seconds - 1) { const long = 0.2 + 0.6 * r(), f = 180 * 2 ** (Math.floor(r() * 12) / 12); for (let i = Math.round(t * RATE), n = 0; n < long * RATE && i < x.length; i++, n++) { const s = n / RATE, e = Math.min(1, s / 0.03, (long - s) / 0.05); for (let h = 1; h < 7; h++) x[i] += (0.22 / h) * e * Math.sin(2 * Math.PI * f * h * (s + 0.0006 * Math.sin(2 * Math.PI * 5.5 * s))); } t += long + (r() < 0.2 ? 2.5 : 0.05); }
  return x;
}
const mix = (...xs: Float32Array[]) => Float32Array.from(xs[0], (_, i) => xs.reduce((s, x) => s + (x[i] ?? 0), 0)), late = (x: Float32Array, s: number) => { const n = Math.round(s * RATE), y = new Float32Array(x.length); for (let i = 0; i < y.length; i++) y[i] = x[i - n] ?? 0; return y; }, louder = (x: Float32Array, k: number) => x.map((v) => v * k);
/** Another make of the same take: every moment sounds the same, but the waves no longer lie on each other. */
function remade(x: Float32Array) {
  const n = 128, fft = makeFft(n), r = rnd(9), out = new Float32Array(x.length), re = new Float64Array(n), im = new Float64Array(n), w = (i: number) => Math.sin((Math.PI * (i + 0.5)) / n);
  for (let a = -n / 2; a < x.length; a += n / 4) {
    for (let i = 0; i < n; i++) { re[i] = (x[a + i] ?? 0) * w(i); im[i] = 0; } fft(re, im);
    for (let k = 1; k < n / 2; k++) { const m = Math.hypot(re[k], im[k]), p = 2 * Math.PI * r(); re[k] = re[n - k] = m * Math.cos(p); im[k] = m * Math.sin(p); im[n - k] = -im[k]; }
    fft(im, re); for (let i = 0; i < n; i++) if (a + i >= 0 && a + i < out.length) out[a + i] += (re[i] / n) * w(i);
  }
  return out;
}
const A = band(80, 1), V = singer(80, 2), SUNG = mix(A, V);

describe('the singer alone, from a song and its music', () => {
  /** 1 if two sounds are the same but for their loudness. */
  const like = (a: Float32Array, b: Float32Array) => { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; } return ab / Math.sqrt(aa * bb); }, power = (x: Float32Array, from: number, to: number) => { let e = 0; for (let i = Math.round(from * RATE); i < to * RATE; i++) e += x[i] ** 2; return e; };
  test.each<[string, Float32Array, number]>([['as it is in the song', A, 0], ['much quieter', louder(A, 0.4), 0], ['louder, and 40 ms behind', late(louder(A, 1.7), 0.04), 0.04], ['a little early', late(A, -0.0261), -0.0261]])('the music is %s', (_, music, by) => {
    const x = singerOf(SUNG, music, by, RATE); expect(x).toHaveLength(SUNG.length); expect(like(x, V)).toBeGreaterThan(0.96); expect(power(x, 0.2, 1.8) / power(SUNG, 0.2, 1.8), 'before the singer starts, hardly anything is left').toBeLessThan(0.01); // a file that starts too late lacks the very first beat
  });
  test('the waves need not lie on each other exactly', () => { const x = singerOf(SUNG, late(A, 0.002), 0, RATE); expect(like(x, V)).toBeGreaterThan(0.9); expect(like(SUNG, V), 'for comparison').toBeLessThan(0.8); });
  test('a shorter file, and silence, do no harm', () => { const x = singerOf(SUNG, A.subarray(0, 40 * RATE), 0, RATE); expect(like(x.subarray(0, 39 * RATE), V.subarray(0, 39 * RATE))).toBeGreaterThan(0.96); expect(singerOf(new Float32Array(RATE * 5), new Float32Array(RATE * 5), 0, RATE).every((v) => v === 0)).toBe(true); });
});

describe('the same take', () => {
  test.each([0, 0.0261, -0.05, 1.2])('the music of a sung version is recognized, %s s late', (by) => { const c = compareTakes(SUNG, late(louder(A, 0.6), by), RATE)!; expect(c).not.toBeNull(); expect(Math.abs(c.late - by)).toBeLessThan(0.001); });
  test('so is the singer alone', () => { const c = compareTakes(SUNG, late(V, 0.1), RATE)!; expect(Math.abs(c.late - 0.1)).toBeLessThan(0.002); });
  test('so is one that was put together anew, sound by sound', () => { const c = compareTakes(SUNG, late(remade(A), 0.04), RATE)!; expect(c).not.toBeNull(); expect(Math.abs(c.late - 0.04)).toBeLessThan(0.025); });
  test('a file that still has the singer in it is told apart from the music', () => { expect(compareTakes(SUNG, louder(SUNG, 0.8), RATE)!.same).toBe(true); expect(compareTakes(SUNG, A, RATE)!.same).toBe(false); });
});
describe('another take', () => {
  test('of the same chords at the same tempo is refused', () => { for (const seed of [3, 4, 5]) expect(compareTakes(SUNG, band(80, seed), RATE)).toBeNull(); });
  test('at another tempo is refused, also when it is only a little slower', () => { expect(compareTakes(SUNG, band(80, 1, 104), RATE)).toBeNull(); const slow = Float32Array.from({ length: A.length }, (_, i) => { const p = i * 0.99, k = Math.floor(p); return A[k] + (A[k + 1] - A[k]) * (p - k); }); expect(compareTakes(SUNG, slow, RATE)).toBeNull(); });
  test('silence is no take at all', () => { expect(compareTakes(SUNG, new Float32Array(SUNG.length), RATE)).toBeNull(); expect(compareTakes(SUNG, A.subarray(0, 4000), RATE)).toBeNull(); });
});
test('a file is moved into step and gets the length of the other', () => {
  const x = { left: Float32Array.from([1, 2, 3, 4, 5]), right: Float32Array.from([6, 7, 8, 9, 10]) };
  expect([...shifted(x, 2, 4).left]).toEqual([3, 4, 5, 0]); expect([...shifted(x, -2, 6).right]).toEqual([0, 0, 6, 7, 8, 9]); expect(shifted(x, 0, 5)).toEqual(x);
});
test('which file is the singer and which the music: by name, and by sound when the name says nothing', () => {
  for (const n of ['My Song (Vocal).wav', 'my_song_vocals.mp3', 'Voice.flac', 'song - Acapella.wav', 'song_acappella.mp3', 'Lead Vocals.wav']) expect(stemRole(n), n).toBe('voice');
  for (const n of ['My Song (Instrumental).wav', 'instrumental.mp3', 'song_no_vocals.wav', 'Song - no vocal.mp3', 'song-accompaniment.wav', 'Backing Track.mp3', 'karaoke.mp3', 'without vocals.wav', 'vocals removed.mp3', 'My Song (Voice removed).mp3', 'inst.wav']) expect(stemRole(n), n).toBe('music');
  for (const n of ['My Song.mp3', 'My Song (1).wav', 'The Voice Within.mp3', 'Instant Crush.mp3', 'Karaoke Night.mp3']) expect(stemRole(n), n).toBeNull();
  for (const n of ['song_melroformer_instrum.wav', '1_Song_(Instrumental)_model_bs_roformer.wav', 'River - Stems/River - Instrumental.wav']) expect(stemRole(n), n).toBe('music'); for (const n of ['1_Song_(Vocals)_model_bs_roformer.wav', 'song_mdx23c_vocals.wav']) expect(stemRole(n), n).toBe('voice'); expect(stemRole('The End (Vocal Mix).mp3')).toBeNull(); // as other programs name them
  expect(stemRole('The Voice Within (Instrumental).mp3')).toBe('music'); expect(stemRole('The Voice Within - Vocal.mp3')).toBe('voice');
  expect(looksLikeVoice(V, RATE)).toBe(true); expect(looksLikeVoice(A, RATE)).toBe(false); expect(looksLikeVoice(SUNG, RATE)).toBe(false);
});
