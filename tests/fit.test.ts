import { describe, expect, it } from 'vitest';
import { FIT_RATE as RATE, fitOf, fitted, harmony, lateAt, uncovered, type Fit } from '../src/shared/fit.ts';
import { play, score, type Note, type Way } from './support/band.ts';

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
