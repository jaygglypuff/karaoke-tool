/** Tells whether two files are the same take, such as a sung song and its music alone, brings them into step, and finds the singer from the two. */
import { makeFft } from './dsp.ts';
import type { Stereo } from './split.ts';

export interface Match { /** Seconds that the second file lies behind the first. */ late: number; /** The waves lie on each other, so one can be subtracted from the other. */ exact: boolean; /** Nothing was taken out: it is the same file again. */ same: boolean }

const fftOf = new Map<number, ReturnType<typeof makeFft>>(), fft = (n: number) => fftOf.get(n) ?? fftOf.set(n, makeFft(n)).get(n)!;
/** Where a piece fits best into a longer stretch, and how well, from 0 to 1. */
function fit(long: Float32Array, piece: Float32Array): { at: number; like: number } {
  const n = 2 ** Math.ceil(Math.log2(long.length + piece.length)), ar = new Float64Array(n), ai = new Float64Array(n), run = fft(n); ar.set(long); for (let i = 0; i < piece.length; i++) ai[i] = piece[i];
  run(ar, ai); const cr = new Float64Array(n), ci = new Float64Array(n); // one transform for both, then the product of the one with the mirrored other
  for (let k = 0; k < n; k++) { const j = (n - k) % n, xr = (ar[k] + ar[j]) / 2, xi = (ai[k] - ai[j]) / 2, yr = (ai[k] + ai[j]) / 2, yi = (ar[j] - ar[k]) / 2; cr[k] = xr * yr + xi * yi; ci[k] = xi * yr - xr * yi; }
  run(ci, cr); let own = 0, here = 0, at = 0, like = -1; for (const v of piece) own += v * v; for (let i = 0; i < piece.length; i++) here += long[i] ** 2;
  for (let s = 0; s + piece.length <= long.length; s++) { const c = cr[s] / n / Math.sqrt(own * here + 1e-12); if (c > like) { like = c; at = s; } here += (long[s + piece.length] ?? 0) ** 2 - long[s] ** 2; }
  return { at, like };
}
/** Looks at pieces all over the song. It is the same take only if most of them fit, and all at the same distance. */
function agree(a: Float32Array, b: Float32Array, rate: number, o: { piece: number; most: number; count: number; within: number; like: number }) {
  const len = Math.round(o.piece * rate), reach = Math.round(o.most * rate), all: { late: number; like: number }[] = [], energy = (s: number) => { let e = 0; for (let i = s; i < s + len; i++) e += b[i] ** 2; return e; };
  const starts = Array.from({ length: o.count }, (_, k) => Math.round(reach + ((b.length - len - 2 * reach) * k) / (o.count - 1))).filter((s) => s >= 0 && s + len <= b.length), loud = Math.max(...starts.map(energy), 0);
  for (const s of starts) { if (energy(s) < loud * 1e-3 || loud < 1e-6) continue; const from = Math.max(0, s - reach), f = fit(a.subarray(from, Math.min(a.length, s + len + reach)), b.subarray(s, s + len)); all.push({ late: (s - from - f.at) / rate, like: f.like }); }
  if (all.length < 3) return null; const near = (x: { late: number }) => all.filter((y) => Math.abs(y.late - x.late) <= o.within && y.like >= o.like), best = all.map(near).reduce((x, y) => (y.length > x.length ? y : x)); if (best.length < Math.max(3, all.length * 0.6)) return null;
  const lates = best.map((x) => x.late).sort((x, y) => x - y); return { late: lates[lates.length >> 1], least: Math.min(...all.map((x) => x.like)) };
}
/** How much louder every moment is than the one before, in steps of 5 ms, summed over the frequencies: the beats, whatever the sound is. */
function beats(x: Float32Array, rate: number): Float32Array {
  const n = 256, hop = Math.round(rate / 200), run = fft(n), re = new Float64Array(n), im = new Float64Array(n), edges = [1, 2, 3, 5, 8, 12, 18, 27, 40, 60, 90, 127], bands = edges.length - 1, out = new Float32Array(Math.floor(x.length / hop)); let before = new Float64Array(bands), seen = 0;
  for (let f = 0; f < out.length; f++) { for (let i = 0; i < n; i++) { re[i] = (x[f * hop + i - n / 2] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)); im[i] = 0; } run(re, im); const now = new Float64Array(bands); for (let b = 0; b < bands; b++) { let e = 1e-4; for (let k = edges[b]; k < edges[b + 1]; k++) e += re[k] ** 2 + im[k] ** 2; now[b] = Math.log(e); if (seen) out[f] += Math.max(0, now[b] - before[b]); } before = now; seen = 1; }
  const wide = 40, y = new Float32Array(out.length); let sum = 0; for (let i = 0; i < Math.min(wide, out.length); i++) sum += out[i]; for (let i = 0; i < out.length; i++) { y[i] = out[i] - sum / (Math.min(out.length, i + wide) - Math.max(0, i - wide)); sum += (out[i + wide] ?? 0) - (out[i - wide] ?? 0); } return y; // without the slow part
}
/** The second file against the first, both mono. Null means that it is another take. */
export function compareTakes(a: Float32Array, b: Float32Array, rate: number): Match | null {
  const bright = (x: Float32Array) => { const y = new Float32Array(x.length); for (let i = 1; i < x.length; i++) y[i] = x[i] - 0.95 * x[i - 1]; return y; }; // less bass, so that the peaks are sharp
  const w = agree(bright(a), bright(b), rate, { piece: 5, most: 2.5, count: 12, within: 0.0015, like: 0.2 }); if (w) return { late: w.late, exact: true, same: w.least > 0.985 };
  const e = agree(beats(a, rate), beats(b, rate), 200, { piece: 16, most: 2.5, count: 12, within: 0.011, like: 0.3 }); return e && { late: e.late, exact: false, same: false };
}
/** Starts a file `by` samples earlier, or later if that is negative, and gives it the wanted length. */
export function shifted(x: Stereo, by: number, length: number): Stereo { const move = (c: Float32Array) => { const y = new Float32Array(length), from = Math.max(0, by), to = Math.max(0, -by); y.set(c.subarray(from, from + Math.max(0, length - to)), to); return y; }; return { left: move(x.left), right: move(x.right) }; }

/**
 * The singer alone: whatever a song has more than its music, frequency by frequency. It compares strengths instead of taking one wave from the other,
 * so the files need not lie on each other exactly, and the music may be louder or quieter than it is in the song. `late`: seconds it lies behind.
 */
export function singerOf(song: Float32Array, music: Float32Array, late: number, rate: number): Float32Array {
  const n = 2 ** Math.round(Math.log2(rate * 0.064)), half = n / 2, hop = n / 4, by = Math.round(late * rate), run = fft(n), w = Float64Array.from({ length: n }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / n)), re = new Float64Array(n), im = new Float64Array(n), out = new Float32Array(song.length);
  /** One transform for both: the song as the real part, the music as the imaginary one. */
  const look = (at: number, each: (k: number, re: number, im: number, song: number, music: number) => void) => { for (let i = 0; i < n; i++) { re[i] = (song[at + i] ?? 0) * w[i]; im[i] = (music[at + i + by] ?? 0) * w[i]; } run(re, im); for (let k = 0; k <= half; k++) { const j = (n - k) % n, a = (re[k] + re[j]) / 2, b = (im[k] - im[j]) / 2; each(k, a, b, Math.hypot(a, b), Math.hypot(im[k] + im[j], re[j] - re[k]) / 2); } };
  const steps = new Float64Array(121); for (let a = 0; a < song.length; a += 8 * hop) look(a, (_, _a, _b, s, m) => { const d = s > 1e-9 && m > 1e-9 ? Math.round(40 * Math.log10(s / m)) + 60 : -1; if (d >= 0 && d < steps.length) steps[d] += m * m; }); const gain = 10 ** ((steps.indexOf(Math.max(...steps)) - 60) / 40); // in steps of half a dB: how much louder most of the music is in the song
  const x = new Float64Array(n), y = new Float64Array(n); for (let at = hop - n; at < song.length; at += hop) {
    look(at, (k, a, b, s, m) => { const keep = s > 1e-9 ? Math.max(0, 1 - (gain * m) / s) : 0, j = (n - k) % n; x[k] = x[j] = a * keep; y[k] = b * keep; y[j] = -b * keep; }); y[0] = y[half] = 0;
    run(y, x); for (let i = 0; i < n; i++) if (at + i >= 0 && at + i < out.length) out[at + i] += (x[i] / n) * w[i] * 0.5; // with the parts swapped this is the way back
  }
  return out;
}

const SINGER = '(?:vocals?|vox|voice|singer|vokals?)', MUSIC = `(?:instrumentals?(?:[ _-](?:version|track|only|cover))?|inst|instr|instrum|accompaniment|backing(?:[ _-]track)?|karaoke(?:[ _-](?:version|track))?|minus[ _-]one|music[ _-]only|(?:no|without|minus|removed?)[ _-](?:the[ _-])?${SINGER}|${SINGER}[ _-](?:removed|off|out))`, VOICE = `(?:(?:lead|main|solo|isolated|only)[ _-])?(?:${SINGER}|a[ _-]?c+app?ella)(?:[ _-](?:only|track|stem))?`;
const says = (what: string) => new RegExp(`^${what}$|[-–—_()\\[\\],]\\s*${what}\\s*[)\\]]?$|^[(\\[]?${what}\\s*[-–—_()\\[\\]]|[(\\[]${what}[)\\]]`, 'i'), saysMusic = says(MUSIC), saysVoice = says(VOICE);
/** What a file is by its name: the singer alone, the music alone, or nothing that the name would tell. */
export function stemRole(name: string): 'voice' | 'music' | null { const n = name.split(/[\\/]/).pop()!.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/(?:\s*\(\d+\)|[ _-]\d{1,2})$/, '').trim(); return saysMusic.test(n) ? 'music' : saysVoice.test(n) ? 'voice' : null; }
/** A singer alone has no bass, and pauses in which nothing is heard. */
export function looksLikeVoice(x: Float32Array, rate: number): boolean {
  const k = 1 - Math.exp((-2 * Math.PI * 100) / rate); let p = 0, r = 0, low = 0, all = 0; const size = Math.round(rate / 50), level: number[] = []; for (let i = 0; i < x.length; i++) { p += k * (x[i] - p); r += k * (p - r); low += r * r; all += x[i] ** 2; if (i % size === size - 1) { let e = 0; for (let j = i - size + 1; j <= i; j++) e += x[j] ** 2; level.push(10 * Math.log10(e / size + 1e-12)); } }
  const top = [...level].sort((a, b) => a - b)[Math.floor(level.length * 0.95)] ?? 0; return all > 0 && low / all < 0.06 && level.filter((v) => v < top - 28).length > level.length * 0.05;
}
