import { describe, expect, it } from 'vitest';
import { FIT_RATE as RATE, fitOf, fitted, harmony, lateAt, uncovered, type Fit } from '../src/shared/fit.ts';

const hz = (m: number) => 440 * 2 ** ((m - 69) / 12), dice = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
interface Note { t: number; kind: 'kick' | 'snare' | 'hat' | 'bass' | 'chord' | 'tune' | 'voice'; midi: number; long: number; loud: number }
/** What a band plays, drawn by `seed`. No two bars are alike, unless it is a `loop`. */
function score(seed: number, { seconds = 80, bpm = 96, loop = false } = {}): Note[] {
  const out: Note[] = [], beat = 60 / bpm, key = 48 + (seed * 5) % 12, scale = [0, 2, 4, 5, 7, 9, 11]; let r = dice(seed * 7919 + 1);
  for (let bar = 0; (bar + 1) * 4 * beat < seconds; bar++) {
    if (loop) r = dice(seed * 7919 + 1); const t = bar * 4 * beat, root = Math.floor(r() * 6), tone = (k: number) => key + 12 * Math.floor((root + k) / 7) + scale[(root + k) % 7];
    const add = (at: number, kind: Note['kind'], midi: number, long: number, loud = 0.7 + 0.3 * r()) => out.push({ t: t + at, kind, midi, long, loud });
    for (let i = 0; i < 16; i++) { const at = (i * beat) / 4; if (r() < (i % 8 ? 0.15 : 0.95)) add(at, 'kick', 0, 0.15); if (r() < (i % 8 === 4 ? 0.95 : 0.08)) add(at, 'snare', 0, 0.12); if (r() < 0.55) add(at, 'hat', 0, 0.04); if (r() < 0.3) add(at, 'bass', tone(0) - 12, beat / 2); }
    for (const k of [0, 2, 4]) { add(0, 'chord', tone(k) + 12, 2 * beat); add((r() < 0.5 ? 2 : 2.5) * beat, 'chord', tone(k) + 12, 1.5 * beat); }
    for (let i = 0; i < 8; i++) if (r() < 0.5) add((i * beat) / 2, 'tune', tone([0, 2, 4, 7, 9][Math.floor(r() * 5)]) + 24, beat / 2);
    for (let i = 0; i < 4; i++) if (r() < 0.75) add(i * beat, 'voice', tone(r() < 0.8 ? [0, 2, 4][Math.floor(r() * 3)] : 1) + 12, beat * 0.9);
  }
  return out;
}
interface Way { /** Seconds by which each note comes late. */ late?: (t: number) => number; /** Other instruments, and not every note the same. */ again?: boolean; up?: number; /** Notes that are left out. */ skip?: (n: Note) => boolean; singer?: boolean }
/** Plays it. */
function play(notes: Note[], { late = () => 0, again = false, up = 0, skip = () => false, singer = false }: Way = {}): Float32Array {
  const end = Math.max(...notes.map((n) => n.t + n.long + late(n.t))) + 0.5, x = new Float32Array(Math.ceil(end * RATE)), r = dice(again ? 99 : 7);
  for (const n of notes) {
    if ((n.kind === 'voice') !== singer || skip(n)) continue; const drum = ['kick', 'snare', 'hat'].includes(n.kind); if (again && r() < 0.08) continue;
    const f = hz(n.midi + up), from = Math.round((n.t + late(n.t)) * RATE), len = Math.round(n.long * (again && drum ? 1.6 : 1) * RATE), loud = n.loud * (again ? 0.6 + 0.6 * r() : 1), soft = again ? 0.006 : 0.003; let low = 0;
    for (let i = Math.max(0, -from); i < len && from + i < x.length; i++) {
      const t = i / RATE, up = Math.min(1, t / soft) * Math.min(1, (len - i) / (0.02 * RATE)), tone = (k: number) => Math.sin(2 * Math.PI * f * k * t);
      const v = n.kind === 'kick' ? 0.8 * Math.sin(2 * Math.PI * (again ? 75 : 55) * t) * Math.exp(-t * 20) : n.kind === 'snare' ? 0.35 * (low = again ? 0.5 * low + (r() - 0.5) : r() * 2 - 1) * Math.exp(-t * 25) : n.kind === 'hat' ? 0.12 * (r() * 2 - 1) * Math.exp(-t * (again ? 40 : 90))
        : n.kind === 'bass' ? 0.3 * (tone(1) + (again ? 0.5 * tone(2) + 0.3 * tone(3) : 0)) : n.kind === 'chord' ? 0.1 * (again ? tone(1) + 0.6 * tone(2) + 0.4 * tone(3) + 0.2 * tone(4) : tone(1) + 0.3 * tone(2)) * Math.exp(-t * (again ? 0.5 : 1.5)) : 0.12 * (tone(1) + (again ? 0.2 * tone(3) : 0.5 * tone(2)));
      x[from + i] += v * up * loud;
    }
  }
  return x;
}
const every = (f: Fit, seconds: number, late: (t: number) => number, margin = 4) => { const e: number[] = []; for (let t = margin; t < seconds - margin; t++) e.push(Math.abs(lateAt(f, t) - late(t))); return e.sort((a, b) => a - b); };
const found = (a: Float32Array, b: Float32Array): Fit => { const f = fitOf(a, b); if (typeof f === 'string') throw new Error(`It says: ${f}`); return f; };
const notes = score(3), original = play(notes);

describe('laying music that was played again on the original', () => {
  it('leaves music that is in step as it is, to the sample', () => {
    const made = play(notes, { again: true }), f = found(original, made); expect(f.near).toBe(true); expect(Math.max(...f.late.map(Math.abs))).toBe(0);
    const y = fitted(made, RATE, f, original.length); expect(y.length).toBe(original.length); for (let i = 0; i < y.length; i += 97) expect(y[i]).toBe(made[i] ?? 0);
  });
  it.each([0.7, -0.43])('finds out that it comes %s s late', (d) => {
    const f = found(original, play(notes, { again: true, late: () => d })); expect(every(f, 78, () => d).at(-1)).toBeLessThan(0.015);
  });
  it('follows a tempo that is off by 0.2 %', () => { const late = (t: number) => 0.002 * t, f = found(original, play(notes, { again: true, late })); expect(every(f, 78, late).at(-1)).toBeLessThan(0.03); });
  it('follows music that runs ahead and behind by 60 ms, and brings it back into step', () => {
    const late = (t: number) => 0.06 * Math.sin((2 * Math.PI * t) / 120), long = score(4, { seconds: 120 }), a = play(long), b = play(long, { again: true, late }), f = found(a, b), e = every(f, 118, late);
    expect(e[e.length >> 1]).toBeLessThan(0.015); expect(e[Math.floor(e.length * 0.9)]).toBeLessThan(0.04);
    const again = found(a, fitted(b, RATE, f, a.length)); expect(every(again, 118, () => 0).at(-1)).toBeLessThan(0.02);
  });
  it('keeps every tone at its pitch while it does so', () => {
    const tone = Float32Array.from({ length: 20 * RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE)), f: Fit = { at: [0, 20], late: [0.1, 0.06], score: 9, near: true, sure: true }, y = fitted(tone, RATE, f, tone.length);
    for (let i = RATE; i < 19 * RATE; i += 131) { const t = i / RATE; expect(Math.abs(y[i] - 0.5 * Math.sin(2 * Math.PI * 1000 * (t + lateAt(f, t))))).toBeLessThan(0.002); }
  });

  it('knows that another song is another song', () => {
    const songs = [[3, 96], [6, 88], [9, 74], [10, 101]].map(([seed, bpm]) => score(seed, { bpm, seconds: 60 })), first = songs.map((n) => play(n)), again = songs.map((n) => play(n, { again: true }).slice(0, 50 * RATE));
    for (const [i, j] of [[0, 1], [0, 2], [0, 3], [1, 2], [2, 3], [3, 0]]) expect(fitOf(first[i], again[j])).toBe('other');
  });
  it('lays a file of the right length on as it is if the beats say nothing, and admits it', () => {
    const a = play(score(3, { seconds: 60 })), b = new Float32Array(a.length + 800); b.set(play(score(6, { bpm: 88, seconds: 60 }), { again: true }).subarray(0, b.length)); const f = found(a, b);
    expect(f).toMatchObject({ sure: false, near: true }); expect(f.late.every((v) => v === 0)).toBe(true); expect(found(original, play(notes, { again: true })).sure).toBe(true);
  });
  it.each([3, 4])('does not guess where a file starts that was cut, if every bar is the same (%s)', (seed) => {
    const loop = score(seed, { loop: true, seconds: 60 }), a = play(loop), b = play(loop, { again: true }); expect(every(found(a, b), 58, () => 0).at(-1)).toBeLessThan(0.01); expect(fitOf(a, b.slice(1.1 * RATE))).toBe('unclear');
    expect(found(a, b).sure).toBe(true); expect(found(a, b.slice(2.5 * RATE))).toMatchObject({ near: true, sure: false }); // whole bars may be missing at the start as well as at the end
  });
  it('takes silence, scraps and long breaks', () => {
    expect(fitOf(original, new Float32Array(0))).toBe('other'); expect(fitOf(original, original.slice(0, 2 * RATE))).toBe('other'); expect(fitOf(original, new Float32Array(20 * RATE))).toBe('other'); expect(fitOf(new Float32Array(20 * RATE), original)).toBe('other');
    const pause = (n: Note) => n.t > 30 && n.t < 55, f = found(play(notes, { skip: pause }), play(notes, { skip: pause, again: true, late: () => 0.05 })); expect(f.late.every(Number.isFinite)).toBe(true); expect(every(f, 78, () => 0.05).at(-1)).toBeLessThan(0.02);
  });

  it('tells how many seconds of the song have no new music', () => {
    const still: Fit = { at: [0, 78], late: [0, 0], score: 9, near: true, sure: true }, late: Fit = { ...still, late: [-4, -4] }, long = original.length / RATE;
    expect(uncovered(original, long, still)).toEqual({ start: 0, end: 0 }); expect(uncovered(original, long - 12, still).end).toBeCloseTo(11.5, 0); expect(uncovered(original, long, late).start).toBeCloseTo(4, 0);
    const faded = new Float32Array(original.length + 5 * RATE); faded.set(original); expect(uncovered(faded, long, still).end).toBe(0); // silence needs no music
  });

  it('hears whether the singer fits the new music', () => {
    const voice = play(notes, { singer: true }), fit = (o: Way) => harmony(original, play(notes, { again: true, ...o }), voice)!;
    expect(harmony(original, original, voice)).toBeCloseTo(1, 5); expect(fit({})).toBeGreaterThan(0.8); for (const up of [1, 3, 6]) expect(fit({ up })).toBeLessThan(0.35);
    for (const seed of [1, 2]) expect(harmony(original, play(score(seed), { again: true }), voice)).toBeLessThan(0.6); // another song at the same tempo, which the beats alone cannot tell
    expect(harmony(original, play(notes, { again: true }), new Float32Array(original.length))).toBeNull(); // nobody sings
  });
});
