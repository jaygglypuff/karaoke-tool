/** Synthetic songs with known answers: tempo, key, chords, sections and when each line is sung. */
import { writeFileSync } from 'node:fs';
const SR = 44100;
export interface SongSpec { bpm: number; stretch?: number; lead?: 'voice' | 'keys' | 'none'; offset?: number; seed?: number; short?: boolean }
const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
// C major, I–V–vi–IV in verses and vi–IV–I–V in choruses
const VERSE = [[48, 52, 55], [43, 47, 50], [45, 48, 52], [41, 45, 48]], CHORUS = [[45, 48, 52], [41, 45, 48], [48, 52, 55], [43, 47, 50]];
const TUNE_V = [64, 64, 62, 60, 62, 64, 67, 0], TUNE_C = [72, 71, 69, 67, 69, 72, 74, 0];
export function form(short = false) { return short ? ['intro', 'verse', 'chorus'] : ['intro', 'verse', 'chorus', 'verse', 'chorus', 'outro']; }
export function makeSong(s: SongSpec) {
  const stretch = s.stretch ?? 1, beat = (60 / s.bpm) * stretch, bars = form(s.short).flatMap((f) => Array.from({ length: f === 'intro' || f === 'outro' ? 4 : 8 }, (_, i) => ({ f, i }))), off = s.offset ?? 0, dur = off + bars.length * 4 * beat + 1, n = Math.ceil(dur * SR), L = new Float32Array(n), R = new Float32Array(n);
  let rnd = s.seed ?? 7; const noise = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647) * 2 - 1; const lines: { start: number; end: number }[] = [];
  const add = (t: number, d: number, amp: number, pan: number, f: (x: number) => number, a = 0.008, r = 0.06) => { const i0 = Math.floor(t * SR), i1 = Math.min(n, Math.floor((t + d) * SR)); for (let i = i0; i < i1; i++) { const x = (i - i0) / SR, e = Math.min(1, x / a) * Math.min(1, (d - x) / r), v = f(x) * e * amp; L[i] += v * (1 - Math.max(0, pan)); R[i] += v * (1 + Math.min(0, pan)); } };
  bars.forEach(({ f, i }, b) => {
    const t = off + b * 4 * beat, loud = f === 'chorus' ? 1 : f === 'verse' ? 0.55 : 0.35, ch = (f === 'chorus' ? CHORUS : VERSE)[i % 4];
    for (const [k, m] of ch.entries()) add(t, 4 * beat, 0.09 * loud, k % 2 ? 0.5 : -0.5, (x) => Math.sin(2 * Math.PI * hz(m + 12) * x) + 0.4 * Math.sin(4 * Math.PI * hz(m + 12) * x), 0.02);
    add(t, 2 * beat, 0.16 * loud, 0, (x) => Math.sin(2 * Math.PI * hz(ch[0] - 12) * x)); add(t + 2 * beat, 2 * beat, 0.16 * loud, 0, (x) => Math.sin(2 * Math.PI * hz(ch[0] - 12) * x));
    if (f !== 'intro') for (let q = 0; q < 4; q++) { add(t + q * beat, 0.12, 0.4 * loud, 0, (x) => Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-x * 40)) * x) * Math.exp(-x * 25), 0.001); add(t + (q + 0.5) * beat, 0.04, 0.1 * loud, 0.3, (x) => noise() * Math.exp(-x * 90), 0.0005, 0.005); if (q % 2) add(t + q * beat, 0.1, 0.16 * loud, -0.1, (x) => noise() * Math.exp(-x * 35), 0.001); }
    if ((f === 'verse' || f === 'chorus') && i % 2 === 0) { // one sung line every two bars
      const tune = f === 'chorus' ? TUNE_C : TUNE_V; lines.push({ start: t, end: t + 7 * beat });
      if (s.lead !== 'none') tune.forEach((m, k) => { if (!m) return; const tt = t + k * beat, f0 = hz(m);
        if (s.lead === 'keys') add(tt, beat * 0.95, 0.2 * loud, 0.1, (x) => (Math.sin(2 * Math.PI * f0 * x) + 0.3 * Math.sin(4 * Math.PI * f0 * x)) * Math.exp(-x * 2));
        else add(tt, beat * 0.92, 0.2, 0, (x) => { const ph = 2 * Math.PI * f0 * x + 0.25 * Math.sin(2 * Math.PI * 5.5 * x); let v = 0; for (let h = 1; h <= 10; h++) { const fr = f0 * h; v += (Math.exp(-(((fr - 700) / 300) ** 2)) + 0.7 * Math.exp(-(((fr - 1200) / 400) ** 2)) + 0.4 * Math.exp(-(((fr - 2600) / 500) ** 2)) + 0.05) * Math.sin(ph * h); } return v * 0.6; }, 0.04, 0.08); });
    }
  });
  let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i])); const g = 0.8 / pk; for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
  return { L, R, duration: dur, lines, beat };
}
export function writeWav(file: string, L: Float32Array, R: Float32Array) {
  const b = Buffer.alloc(44 + L.length * 4); b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(L.length * 4, 40);
  for (let i = 0; i < L.length; i++) { b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 4); b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), 46 + i * 4); } writeFileSync(file, b);
}
export const words = (n: number) => Array.from({ length: n }, (_, i) => `${['Morning', 'Lanterns', 'Rivers', 'Hollow', 'Silver', 'Golden'][i % 6]} light is moving over water ${['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen'][i % 16]}`);
