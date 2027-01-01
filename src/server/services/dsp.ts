import type { Report, Section } from '../../shared/types.ts';
import { RATE } from './media.ts';

// ---------- FFT ----------
function makeFft(n: number) {
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r; }
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size *= 2) {
      const h = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < h; j++, k += step) {
        const a = i + j, b = a + h, tr = re[b] * cos[k] + im[b] * sin[k], ti = im[b] * cos[k] - re[b] * sin[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  };
}
function spectra(x: Float32Array, n: number, hop: number, each: (mag: Float64Array, frame: number) => void) {
  const fft = makeFft(n), win = new Float64Array(n), re = new Float64Array(n), im = new Float64Array(n), mag = new Float64Array(n / 2);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  const frames = Math.max(1, Math.floor(x.length / hop));
  for (let f = 0; f < frames; f++) {
    const s = f * hop - n / 2;
    for (let i = 0; i < n; i++) { const v = x[s + i]; re[i] = v === undefined ? 0 : v * win[i]; im[i] = 0; }
    fft(re, im);
    for (let i = 0; i < n / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
    each(mag, f);
  }
  return frames;
}

// ---------- features ----------
export const CHROMA_HOP = 2048;
export const CHROMA_FPS = RATE / CHROMA_HOP;
/** 12-bin harmony profile per frame, unit length, level-compressed. */
export function chromagram(x: Float32Array): Float32Array[] {
  const n = 8192, pc = new Int8Array(n / 2).fill(-1), out: Float32Array[] = [];
  for (let b = 1; b < n / 2; b++) { const f = (b * RATE) / n; if (f > 60 && f < 2100) pc[b] = ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12; }
  spectra(x, n, CHROMA_HOP, (m) => {
    const c = new Float32Array(12);
    for (let b = 1; b < n / 2 - 1; b++) if (pc[b] >= 0 && m[b] > m[b - 1] && m[b] >= m[b + 1]) c[pc[b]] += Math.sqrt(m[b]); // spectral peaks only: less drum noise
    const len = Math.hypot(...c);
    if (len > 1e-3) for (let i = 0; i < 12; i++) c[i] /= len;
    out.push(c);
  });
  return out;
}
export const ONSET_HOP = 512;
export const ONSET_FPS = RATE / ONSET_HOP;
function onsets(x: Float32Array) {
  const n = 2048, bands = 32, edge = Array.from({ length: bands + 1 }, (_, i) => Math.round((60 * (9000 / 60) ** (i / bands) * n) / RATE));
  const env: number[] = [], rms: number[] = [], centroid: number[] = [];
  let prev = new Float64Array(bands);
  spectra(x, n, ONSET_HOP, (m) => {
    const cur = new Float64Array(bands); let flux = 0, e = 0, c = 0, tot = 0;
    for (let b = 0; b < bands; b++) { let s = 0; for (let i = edge[b]; i < Math.max(edge[b] + 1, edge[b + 1]); i++) s += m[i]; cur[b] = Math.log1p(s); flux += Math.max(0, cur[b] - prev[b]); }
    for (let i = 1; i < m.length; i++) { e += m[i] * m[i]; c += m[i] * i; tot += m[i]; }
    env.push(flux / bands); rms.push(Math.sqrt(e) / n); centroid.push(tot > 1e-6 ? (c / tot) * (RATE / n) : 0);
    prev = cur;
  });
  const w = Math.round(ONSET_FPS / 2); // remove the local average so quiet passages still count
  const flat = env.map((v, i) => { let s = 0, k = 0; for (let j = Math.max(0, i - w); j < Math.min(env.length, i + w); j++) { s += env[j]; k++; } return Math.max(0, v - s / k); });
  return { env: flat, raw: env, rms, centroid };
}

function tempoOf(env: number[]) {
  const ac = (lag: number) => { let s = 0; for (let i = lag; i < env.length; i++) s += env[i] * env[i - lag]; return s / Math.max(1, env.length - lag); };
  const zero = ac(0) || 1;
  const at = (bpm: number) => { const lag = (60 * ONSET_FPS) / bpm, lo = Math.floor(lag), f = lag - lo; return ac(lo) * (1 - f) + ac(lo + 1) * f; };
  let best = 120, top = -1;
  for (let bpm = 50; bpm <= 200; bpm += 0.5) {
    const score = (at(bpm) + 0.5 * at(bpm / 2)) * Math.exp(-0.5 * (Math.log2(bpm / 105) / 0.85) ** 2);
    if (score > top) { top = score; best = bpm; }
  }
  return { bpm: best, confidence: Math.max(0, Math.min(1, at(best) / zero)) };
}
/** Dynamic-programming beat tracker (Ellis 2007). Returns beat times in seconds. */
function beatTrack(env: number[], bpm: number): number[] {
  const period = (60 * ONSET_FPS) / bpm, n = env.length, score = new Float64Array(n), back = new Int32Array(n).fill(-1);
  const sd = Math.sqrt(env.reduce((s, v) => s + v * v, 0) / n) || 1;
  for (let i = 0; i < n; i++) {
    let b = 0, arg = -1;
    for (let j = Math.max(0, Math.round(i - 2 * period)); j <= i - period / 2; j++) { const s = score[j] - 100 * Math.log((i - j) / period) ** 2; if (arg < 0 || s > b) { b = s; arg = j; } }
    score[i] = env[i] / sd + Math.max(0, b); back[i] = b > 0 ? arg : -1;
  }
  let i = n - 1;
  for (let j = Math.max(0, n - Math.round(period)); j < n; j++) if (score[j] > score[i]) i = j;
  const beats: number[] = [];
  while (i >= 0) { beats.push(i / ONSET_FPS); i = back[i]; }
  return beats.reverse();
}

export const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const corr = (a: ArrayLike<number>, b: number[], shift: number) => {
  let ma = 0, mb = 0; for (let i = 0; i < 12; i++) { ma += a[i] / 12; mb += b[i] / 12; }
  let n = 0, da = 0, db = 0; for (let i = 0; i < 12; i++) { const x = a[(i + shift) % 12] - ma, y = b[i] - mb; n += x * y; da += x * x; db += y * y; }
  return n / (Math.sqrt(da * db) || 1);
};
function keyOf(chroma: Float32Array[]) {
  const mean = new Float64Array(12);
  for (const c of chroma) for (let i = 0; i < 12; i++) mean[i] += c[i];
  const all = NOTES.flatMap((n, i) => [{ key: `${n} major`, r: corr(mean, MAJ, i) }, { key: `${n} minor`, r: corr(mean, MIN, i) }]).sort((a, b) => b.r - a.r);
  return { key: all[0].key, confidence: Math.max(0, Math.min(1, (all[0].r - all[1].r) * 5 + all[0].r * 0.4)) };
}

function chordsOf(chroma: Float32Array[], beats: number[], dur: number) {
  const grid = beats.length > 8 ? [0, ...beats.filter((b) => b > 0.1), dur] : Array.from({ length: Math.ceil(dur) + 1 }, (_, i) => Math.min(i, dur));
  const names = NOTES.flatMap((n) => [n, `${n}m`]);
  const sims = grid.slice(0, -1).map((t, i) => {
    const c = meanChroma(chroma, t, grid[i + 1]);
    return NOTES.flatMap((_, r) => [4, 3].map((third) => (c[r] + c[(r + third) % 12] + c[(r + 7) % 12]) / Math.sqrt(3) - 0.25 * c[(r + 7 - third) % 12]));
  });
  // Viterbi: staying on a chord is cheaper than moving, so single noisy beats do not flip it.
  const stay = 0.22; let cost = sims[0]?.slice() ?? []; const back: number[][] = [];
  for (let i = 1; i < sims.length; i++) {
    const best = cost.indexOf(Math.max(...cost)); const b: number[] = [];
    cost = sims[i].map((s, k) => { const move = cost[best] - stay; if (cost[k] >= move) { b.push(k); return cost[k] + s; } b.push(best); return move + s; });
    back.push(b);
  }
  let k = cost.indexOf(Math.max(...cost)); const path = [k];
  for (let i = back.length - 1; i >= 0; i--) { k = back[i][k]; path.push(k); }
  path.reverse();
  const out: Report['chords'] = [];
  path.forEach((p, i) => { const last = out.at(-1); if (last?.chord === names[p]) last.end = grid[i + 1]; else out.push({ start: grid[i], end: grid[i + 1], chord: names[p] }); });
  return out.map((c) => ({ ...c, start: r2(c.start), end: r2(c.end) }));
}
const meanChroma = (ch: Float32Array[], a: number, b: number) => {
  const c = new Float64Array(12), lo = Math.floor(a * CHROMA_FPS), hi = Math.max(lo + 1, Math.ceil(b * CHROMA_FPS));
  for (let f = lo; f < Math.min(hi, ch.length); f++) for (let i = 0; i < 12; i++) c[i] += ch[f][i];
  const len = Math.hypot(...c) || 1; return c.map((v) => v / len);
};
/** The four-chord loop heard most often. */
function progressionOf(chords: Report['chords']) {
  const seq = chords.map((c) => c.chord), count = new Map<string, number>();
  for (let i = 0; i + 4 <= seq.length; i++) { const g = seq.slice(i, i + 4).join(' '); count.set(g, (count.get(g) ?? 0) + 1); }
  const top = [...count].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] > 1 ? top[0].split(' ') : seq.slice(0, 4);
}

function sectionsOf(chroma: Float32Array[], rms: number[], dur: number): Section[] {
  // A boundary is where the ten seconds before and the ten after differ most in level and overall harmony.
  const lv = (a: number, b: number) => avg(rms.slice(Math.floor(Math.max(0, a) * ONSET_FPS), Math.ceil(Math.min(dur, b) * ONSET_FPS)));
  const W = 10, step = 0.25, n = Math.floor(dur / step), blocks: number[] = []; for (let t = 0; t + W <= dur; t += 2) blocks.push(lv(t, t + W)); const top = Math.max(...blocks, 1e-6);
  const nov = Array.from({ length: n }, (_, i) => {
    const t = i * step; if (t < 5 || t > dur - 5) return 0; const a = Math.max(0, t - W), b = Math.min(dur, t + W), x = meanChroma(chroma, a, t), y = meanChroma(chroma, t, b);
    return (1.6 * Math.abs(lv(a, t) - lv(t, b))) / top + 1.2 * (1 - x.reduce((m, v, k) => m + v * y[k], 0));
  });
  const cuts = [0], R = 24; for (let i = 1; i < n; i++) if (nov[i] > 0.2 && nov[i] === Math.max(...nov.slice(Math.max(0, i - R), i + R + 1)) && i * step - cuts.at(-1)! >= 5) cuts.push(i * step);
  cuts.push(dur);
  const segs = cuts.slice(0, -1).map((s, i) => ({ start: s, end: cuts[i + 1], energy: r2(Math.min(1, lv(s, cuts[i + 1]) / top)), c: meanChroma(chroma, s, cuts[i + 1]) }));
  const inner = (segs.length > 3 ? segs.slice(1, -1) : segs).map((s) => s.energy), spread = Math.max(...inner) - Math.min(...inner), mid = (Math.max(...inner) + Math.min(...inner)) / 2;
  return segs.map((s, i) => {
    const len = s.end - s.start;
    const twin = segs.some((o) => o !== s && o.c.reduce((n, v, k) => n + v * s.c[k], 0) > 0.95 && Math.abs(o.energy - s.energy) < 0.15);
    const label = i === 0 && (len < 25 || s.energy < mid) && segs.length > 2 ? 'intro' : i === segs.length - 1 && segs.length > 2 && s.energy < mid * 1.05 ? 'outro' : spread > 0.1 && s.energy > mid ? 'chorus' : !twin && i > segs.length * 0.55 ? 'bridge' : 'verse';
    return { start: r2(s.start), end: r2(s.end), energy: s.energy, label };
  });
}

const avg = (a: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; };
const sd = (a: number[]) => { const m = avg(a); return Math.sqrt(avg(a.map((v) => (v - m) ** 2))); };
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Where a centred voice is probably singing, 0..1 at CHROMA_FPS. A hint, not a detector. */
function vocalActivity(l: Float32Array, r: Float32Array): number[] {
  const mid = new Float32Array(l.length), side = new Float32Array(l.length);
  for (let i = 0; i < l.length; i++) { mid[i] = (l[i] + r[i]) / 2; side[i] = (l[i] - r[i]) / 2; }
  const n = 2048, lo = Math.round((250 * n) / RATE), hi = Math.round((3500 * n) / RATE);
  const band = (x: Float32Array) => { const o: number[] = []; spectra(x, n, CHROMA_HOP, (m) => { let s = 0; for (let i = lo; i < hi; i++) s += m[i]; o.push(s); }); return o; };
  const m = band(mid), s = band(side);
  const v = m.map((x, i) => Math.max(0, x - 1.2 * s[i])), smooth = v.map((_, i) => avg(v.slice(Math.max(0, i - 2), i + 3)));
  const sorted = [...smooth].sort((a, b) => a - b), lo1 = sorted[Math.floor(sorted.length * 0.1)] ?? 0, hi1 = sorted[Math.floor(sorted.length * 0.9)] ?? 1;
  return smooth.map((x) => r2(Math.max(0, Math.min(1, (x - lo1) / (hi1 - lo1 || 1)))));
}

export interface Features { chroma: number[][]; beats: number[]; vocal: number[]; peaks: number[] }

export function analyze(ch: { left: Float32Array; right: Float32Array }): { report: Omit<Report, 'loudness'>; features: Omit<Features, 'peaks'> } {
  const mono = new Float32Array(ch.left.length);
  for (let i = 0; i < mono.length; i++) mono[i] = (ch.left[i] + ch.right[i]) / 2;
  const dur = mono.length / RATE, chroma = chromagram(mono), on = onsets(mono), t = tempoOf(on.env), beats = beatTrack(on.env, t.bpm);
  const key = keyOf(chroma), chords = chordsOf(chroma, beats, dur), sections = sectionsOf(chroma, on.rms, dur), vocal = vocalActivity(ch.left, ch.right);
  const top = Math.max(...on.rms.map((_, i) => (i % 8 ? 0 : avg(on.rms.slice(i, i + 40)))), 1e-6);
  const energy = Array.from({ length: 48 }, (_, i) => r2(Math.min(1, avg(on.rms.slice(Math.floor((i * on.rms.length) / 48), Math.floor(((i + 1) * on.rms.length) / 48))) / top)));
  const body = energy.slice(1, -1), sorted = [...body].sort((a, b) => a - b), dynamicRange = r2(sorted[Math.floor(sorted.length * 0.9)] - sorted[Math.floor(sorted.length * 0.1)]);
  const brightness = r2(Math.min(1, avg(on.centroid.filter((c) => c > 0)) / 4000)), percussiveness = r2(Math.min(1, (avg(on.env) / (avg(on.raw) || 1)) * 1.6));
  const minor = key.key.endsWith('minor'), slow = t.bpm < 88, fast = t.bpm > 122, loud = avg(body) > 0.62;
  const mood = [minor ? (slow ? 'melancholic' : 'restless') : slow ? 'tender' : 'hopeful', brightness < 0.35 ? 'warm' : brightness > 0.6 ? 'bright' : 'balanced', fast && loud ? 'energetic' : slow && !loud ? 'intimate' : dynamicRange > 0.35 ? 'dramatic' : 'steady'];
  const thirds = [0, 1, 2].map((i) => avg(energy.slice(i * 16, (i + 1) * 16))), peakAt = energy.indexOf(Math.max(...energy)) / 48;
  const arc = thirds[2] > thirds[0] * 1.25 ? `builds steadily and peaks ${Math.round(peakAt * 100)}% of the way through` : thirds[1] > thirds[0] * 1.15 && thirds[1] > thirds[2] * 1.15 ? 'rises to a middle peak, then settles' : dynamicRange > 0.35 ? 'alternates between held-back and full sections' : 'holds an even level throughout';
  return {
    report: {
      durationSec: r2(dur), tempo: Math.round(t.bpm), tempoConfidence: r2(t.confidence), feel: t.confidence < 0.12 ? 'free or loosely timed' : percussiveness > 0.6 ? 'strongly rhythmic' : 'gentle pulse',
      key: key.key, keyConfidence: r2(key.confidence), chords, progression: progressionOf(chords), sections, energy, dynamicRange, brightness, percussiveness, mood, arc, vocalShare: r2(vocal.filter((v) => v > 0.45).length / (vocal.length || 1)),
    },
    features: { chroma: chroma.map((c) => Array.from(c, (v) => Math.round(v * 100) / 100)), beats: beats.map(r2), vocal },
  };
}
