import { describe, expect, it } from 'vitest';
import { carried, stretchesOf, type Stretch } from '../src/shared/carry.ts';
import { placeIn, type Passage, type Way } from '../src/shared/way.ts';

const RATE = 16000, line = (from: number, to: number, at: number, each = 1): Passage => ({ from, to, at: Array.from({ length: to - from + 1 }, (_, i) => at + i * each) }), way = (...passages: Passage[]): Way => ({ passages, pace: 1, up: 0, score: 3 });
/** Somebody who sings from one second to another, with overtones, as a voice has them. */
const sing = (seconds: number, parts: [from: number, to: number][], hz = 220) => Float32Array.from({ length: seconds * RATE }, (_, i) => { const t = i / RATE, p = parts.find(([a, b]) => t >= a && t < b); if (!p) return 0; const edge = Math.min(1, (t - p[0]) / 0.02, (p[1] - t) / 0.02); return 0.3 * edge * [1, 2, 3, 4].reduce((s, k) => s + Math.sin(2 * Math.PI * hz * k * t) / k, 0); });
const level = (x: Float32Array, from: number, to: number) => { let s = 0; const a = Math.max(0, Math.round(from * RATE)), b = Math.min(x.length, Math.round(to * RATE)); for (let i = a; i < b; i++) s += x[i] ** 2; return Math.sqrt(s / Math.max(1, b - a)); };
/** From when to when it is loud. */
const heard = (x: Float32Array) => { const out: [number, number][] = []; for (let t = 0; t < x.length / RATE; t += 0.005) { if (level(x, t, t + 0.005) < 0.03) continue; const l = out.at(-1); if (l && t - l[1] < 0.05) l[1] = t + 0.005; else out.push([t, t + 0.005]); } return out; };
const pitch = (x: Float32Array, from: number, to: number, near: number) => { let best = 0, hz = 0; for (let f = near * 0.97; f <= near * 1.03; f *= 1.0002) { let a = 0, b = 0; for (let i = Math.round(from * RATE); i < to * RATE; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - from * RATE)) / ((to - from) * RATE)); a += w * x[i] * Math.sin((2 * Math.PI * f * i) / RATE); b += w * x[i] * Math.cos((2 * Math.PI * f * i) / RATE); } if (a * a + b * b > best) { best = a * a + b * b; hz = f; } } return hz; };
const move = (x: Float32Array, w: Way, made: number) => { const s = stretchesOf(x, RATE, w, made); return { ...s, y: carried([x], RATE, s.keep, Math.round(made * RATE))[0] }; };
const apart = (keep: Stretch[]) => { for (let i = 1; i < keep.length; i++) { expect(keep[i].from).toBeGreaterThanOrEqual(keep[i - 1].to - 1e-6); expect(placeIn(keep[i].passage, keep[i].from)).toBeGreaterThanOrEqual(placeIn(keep[i - 1].passage, keep[i - 1].to) - 1e-6); } };

describe('moving the singer onto new music', () => {
  it('leaves them as they are, to the sample, where the music keeps its pace', () => {
    const x = sing(30, [[1, 5], [7, 12], [20, 28]]), { y, unsung } = move(x, way(line(0, 30, 0.5)), 31); expect(y.length).toBe(31 * RATE); expect(unsung).toBe(0); for (let i = RATE; i < 29 * RATE; i++) if (y[i + RATE / 2] !== x[i]) throw new Error(`Another sample at ${i / RATE} s`);
  });
  it.each([1.065, 0.94, 0.79, 1.3])('follows music at %s times the pace, and keeps every note at its pitch', (pace) => {
    const parts: [number, number][] = Array.from({ length: 14 }, (_, i) => [1 + 2 * i, 2.5 + 2 * i]), x = sing(30, parts), { y, unsung } = move(x, way(line(0, 30, 0.3, 1 / pace)), 0.3 + 30 / pace), got = heard(y); expect(unsung).toBe(0); expect(got).toHaveLength(parts.length);
    got.forEach(([a, b], i) => { expect(Math.abs(a - (0.3 + parts[i][0] / pace))).toBeLessThan(0.02); expect(Math.abs(b - (0.3 + parts[i][1] / pace))).toBeLessThan(0.02); });
    for (const hz of [95, 220, 440, 800]) { const z = move(sing(12, [[0, 12]], hz), way(line(0, 12, 0, 1 / pace)), 12 / pace).y; expect(Math.abs(1200 * Math.log2(pitch(z, 1, 9, hz) / hz))).toBeLessThan(3); for (let t = 1; t < Math.min(10, 12 / pace - 0.3); t += 0.05) expect(Math.abs(20 * Math.log10(level(z, t, t + 0.05) / level(x, 1.5, 2)))).toBeLessThan(1.5); } // and no holes in it
  });
  it('cuts between two phrases, not through one, where a part is missing', () => {
    const { y, keep, unsung } = move(sing(40, [[2, 4], [8.2, 10.9], [13, 14.2], [17.1, 19], [30, 32]]), way(line(0, 10, 0), line(16, 40, 10)), 34), got = heard(y); apart(keep); expect(keep).toHaveLength(2); expect(unsung).toBeCloseTo(1.2, 1);
    expect(got.map((p) => p.map((v) => Math.round(v * 20) / 20))).toEqual([[2, 4], [8.2, 10.9], [11.1, 13], [24, 26]]);
  });
  it('sings nothing twice, and nothing into a part that was added', () => {
    const { y, keep, unsung } = move(sing(40, [[2, 4], [9.5, 11.2], [12, 14], [30, 32]]), way(line(0, 10, 0), line(12, 40, 24)), 52), got = heard(y); apart(keep); expect(unsung).toBe(0); expect(got.map((p) => p.map((v) => Math.round(v * 20) / 20))).toEqual([[2, 4], [9.5, 11.2], [24, 26], [42, 44]]);
  });
  it('fades where somebody sings right through a leap', () => {
    const { y, keep } = move(sing(40, [[1, 39]], 200), way(line(0, 15, 0), line(20, 40, 15)), 35); apart(keep); let step = 0; for (let i = 2 * RATE; i < 33 * RATE; i++) step = Math.max(step, Math.abs(y[i] - y[i - 1])); let own = 0; const x = sing(4, [[0, 4]], 200); for (let i = RATE; i < 3 * RATE; i++) own = Math.max(own, Math.abs(x[i] - x[i - 1])); expect(step).toBeLessThan(own * 1.1); // no click
    for (let t = 1.5; t < 33; t += 0.25) expect(level(y, t, t + 0.25)).toBeGreaterThan(0.1);
  });
  it('leaves out what comes before and after the new music, and says how much that is', () => {
    const x = sing(40, [[1, 4], [9, 12], [20, 22], [36, 39]]), { y, unsung } = move(x, way(line(8, 34, 0.2)), 27.2), got = heard(y); expect(unsung).toBeCloseTo(6, 1); expect(got.map((p) => p.map((v) => Math.round(v * 20) / 20))).toEqual([[1.2, 4.2], [12.2, 14.2]]);
    expect(move(x, way(line(3, 38, 3.4)), 41).unsung).toBe(0); // the first and the last seconds are only hard to compare
  });
  it('moves both channels alike', () => { const x = sing(20, [[1, 19]], 330), w = way(line(0, 20, 0, 0.95)), { keep } = stretchesOf(x, RATE, w, 19), [l, r] = carried([x, x.map((v) => v / 2)], RATE, keep, 19 * RATE); for (let i = 0; i < l.length; i += 7) expect(r[i]).toBeCloseTo(l[i] / 2, 6); });
  it('takes a silent singer, and a way of a few seconds', () => { const x = new Float32Array(20 * RATE), { y, unsung } = move(x, way(line(0, 20, 0)), 20); expect(unsung).toBe(0); expect(y.every((v) => v === 0)).toBe(true); expect(move(sing(20, [[1, 19]]), way(line(5, 9, 5)), 20).y.every(Number.isFinite)).toBe(true); });
});
