import { describe, expect, it } from 'vitest';
import { differences, inTune, piecesOf, placeIn, timeAt, WAY_RATE as RATE, wayOf, type Passage, type Way } from '../src/shared/way.ts';
import { play, recut, score, type Note, type Way as Playing } from './support/band.ts';

/** A recording is a band and its singer. Others play the song again, and one of them plays what the singer sang. */
const record = (notes: Note[]) => { const band = play(notes), singer = play(notes, { singer: true }); return band.map((v, i) => v + singer[i]); }, again = (notes: Note[], o: Playing = {}) => play(notes, { again: true, tune: true, ...o });
const inside = (w: Way, t: number) => w.passages.find((p) => t >= p.from && t <= p.to), found = (a: Float32Array, b: Float32Array): Way => { const w = wayOf(a, b); if (!w) throw new Error('It says: other music'); return w; };
/** How far off the way is at every second, in seconds, away from the places where something is cut. And how many seconds have no place, or have one that they should not have. */
function judge(w: Way, seconds: number, places: (t: number) => number[], cuts: number[] = []) {
  const off: number[] = []; let lost = 0, extra = 0; for (let t = 3; t < seconds - 3; t++) { if (cuts.some((c) => Math.abs(c - t) < 2)) continue; const p = inside(w, t), want = places(t); if (!want.length) { if (p) extra++; } else if (!p) lost++; else off.push(Math.min(...want.map((x) => Math.abs(x - placeIn(p, t))))); }
  off.sort((a, b) => a - b); return { median: off[off.length >> 1], most: off[Math.floor(off.length * 0.95)], worst: off.at(-1)!, lost, extra };
}
const notes = score(3), recording = record(notes), BAR = 2.5;

describe('finding every passage of a recording in music that was played again', () => {
  it('stays on the line when nothing is different', () => {
    const w = found(recording, again(notes)); expect(w.passages).toHaveLength(1); expect(w.up).toBe(0); expect(w.pace).toBeCloseTo(1, 3);
    expect(judge(w, 80, (t) => [t])).toMatchObject({ lost: 0 }); expect(judge(w, 80, (t) => [t]).worst).toBeLessThan(0.015);
  });
  it('follows music that runs ahead and behind', () => {
    const late = (t: number) => 0.3 + 0.08 * Math.sin((2 * Math.PI * t) / 60), j = judge(found(recording, again(notes, { late })), 80, (t) => [t + late(t)]); expect(j.lost).toBe(0); expect(j.median).toBeLessThan(0.015); expect(j.most).toBeLessThan(0.03);
  });
  it('skips what was left out, and passes over what was played twice', () => {
    for (const [parts, cuts, leap] of [[[[0, 30], [40, 80]], [30, 40], 0], [[[0, 50], [40, 80]], [], 1]] as [[number, number][], number[], number][]) { // the leap over the second playing may be anywhere in it, and takes a second
      const cut = recut(notes, parts), w = found(recording, again(cut.notes)), j = judge(w, 80, cut.places, cuts); expect(w.passages).toHaveLength(2); expect(j.extra).toBe(0); expect(j.lost).toBeLessThanOrEqual(leap); expect(j.most).toBeLessThan(0.02);
    }
  });
  it.each([1.065, 0.93])('finds its way without the opening, with a break missing, and at %s times the pace', (pace) => {
    const cut = recut(notes, [[4 * BAR, 40], [40 + 3 * BAR, 80]], pace), w = found(recording, again(cut.notes)), j = judge(w, 80, cut.places, [4 * BAR, 40, 40 + 3 * BAR]); expect(w.pace).toBeCloseTo(pace, 2); expect(j.lost + j.extra).toBeLessThanOrEqual(1); expect(j.most).toBeLessThan(0.03);
  });
  it.each([0.72, 0.79, 1.2, 1.35])('follows music that is played far slower or faster, at %s times the pace', (pace) => {
    const cut = recut(notes, [[0, 40], [40 + 3 * BAR, 80]], pace), w = found(recording, again(cut.notes)), j = judge(w, 80, cut.places, [40, 40 + 3 * BAR]); expect(w.pace).toBeCloseTo(pace, 2); expect(w.passages).toHaveLength(2); expect(j.lost + j.extra).toBeLessThanOrEqual(1); expect(j.most).toBeLessThan(0.04);
  });
  it.each([1, 1.06, 0.95])('hears by the tune which of two parts that sound the same is missing, at %s times the pace', (pace) => {
    const loop = score(5, { loop: 'band', seconds: 90 }), cut = recut(loop, [[0, 40], [50, 90]], pace), w = found(record(loop), again(cut.notes)), j = judge(w, 88, cut.places, [40, 50]); expect(w.pace).toBeCloseTo(pace, 2); expect(j.lost + j.extra).toBeLessThanOrEqual(2); expect(j.most).toBeLessThan(0.03);
  });
  it.each([[4, 96, 1.06], [7, 120, 0.94], [9, 84, 1.08]])('is not misled by short songs whose chords go round and round (%s)', (seed, bpm, pace) => {
    const bar = 240 / bpm, loop = score(seed, { loop: 'band', seconds: 60, bpm }), cut = recut(loop, [[3 * bar, 24], [24 + 2 * bar, 60]], pace), w = found(record(loop), again(cut.notes)), j = judge(w, 58, cut.places, [3 * bar, 24, 24 + 2 * bar]); expect(w.pace).toBeCloseTo(pace, 2); expect(j.lost + j.extra).toBeLessThanOrEqual(2); expect(j.most).toBeLessThan(0.03);
  });
  it('knows when the music is in another key', () => { const w = found(recording, again(notes, { up: 2 })); expect(w.up).toBe(2); expect(judge(w, 80, (t) => [t]).most).toBeLessThan(0.03); });
  it('goes by the notes where there are no drums, and by the drums where there are no notes', () => {
    const drum = (n: Note) => ['kick', 'snare', 'hat'].includes(n.kind), soft = notes.filter((n) => !drum(n)), hard = notes.filter((n) => drum(n) || n.kind === 'voice');
    for (const [n, o] of [[soft, {}], [hard, { tune: false }]] as [Note[], Playing][]) { const cut = recut(n, [[0, 30], [40, 80]]), j = judge(found(record(n), again(cut.notes, o)), 80, cut.places, [30, 40]); expect(j.lost + j.extra).toBeLessThanOrEqual(2); expect(j.most).toBeLessThan(0.05); }
  });

  it('knows that another song is another song', () => {
    const songs = [[3, 96], [6, 88], [9, 74], [10, 101]].map(([seed, bpm]) => score(seed, { bpm, seconds: 60 })), first = songs.map(record), second = songs.map((n) => again(n));
    for (const [i, j] of [[0, 1], [0, 2], [0, 3], [1, 2], [2, 3], [3, 0]]) expect(wayOf(first[i], second[j])).toBeNull(); expect(wayOf(first[1], second[1])).not.toBeNull();
  });
  it('takes silence, scraps and long breaks', () => {
    for (const [a, b] of [[recording, new Float32Array(0)], [recording, recording.slice(0, 2 * RATE)], [recording, new Float32Array(20 * RATE)], [new Float32Array(20 * RATE), recording]]) expect(wayOf(a, b)).toBeNull();
    const pause = (n: Note) => n.t > 30 && n.t < 55, quiet = notes.filter((n) => !pause(n)), w = found(record(quiet), again(quiet, { late: () => 0.05 })); expect(w.passages.every((p) => p.at.every(Number.isFinite))).toBe(true); expect(judge(w, 80, (t) => [t + 0.05]).most).toBeLessThan(0.05);
  });
});

describe('what the way says', () => {
  const p: Passage = { from: 10, to: 13, at: [20, 21.1, 22.1, 23] };
  it('leads there and back, and a little beyond its ends', () => {
    expect(placeIn(p, 11)).toBe(21.1); expect(placeIn(p, 11.5)).toBeCloseTo(21.6, 6); expect(placeIn(p, 9)).toBeCloseTo(18.9, 6); expect(placeIn(p, 14)).toBeCloseTo(23.9, 6); for (const t of [8.3, 10, 11.7, 13, 14.2]) expect(timeAt(p, placeIn(p, t))).toBeCloseTo(t, 6);
  });
  it('can be told in straight pieces, as many as it takes', () => {
    const along = (at: (i: number) => number, from = 10, n = 101): Passage => ({ from, to: from + n - 1, at: Array.from({ length: n }, (_, i) => at(i)) }); expect(piecesOf(along((i) => 5 + 0.95 * i))).toEqual([[10, 110, 5, 100]]);
    const q = along((i) => 5 + i + 0.6 * Math.sin((Math.PI * i) / 100)), s = piecesOf(q); expect(s.length).toBeGreaterThan(2); expect(s.length).toBeLessThan(12); expect([s[0][0], s[0][2], s.at(-1)![1], s.at(-1)![3]]).toEqual([10, 5, 110, 105]); s.slice(1).forEach((x, i) => expect([x[0], x[2]]).toEqual([s[i][1], s[i][3]]));
    for (let t = 10; t <= 110; t += 0.5) { const [a, b, c, d] = s.find((x) => t <= x[1])!; expect(Math.abs(c + ((t - a) / (b - a)) * (d - c) - placeIn(q, t))).toBeLessThan(0.06); }
  });
  it('names what is missing and what was added', () => {
    const line = (from: number, to: number, at: number) => ({ from, to, at: Array.from({ length: to - from + 1 }, (_, i) => at + i) }), way = (...passages: Passage[]): Way => ({ passages, pace: 1, up: 0, score: 3 });
    expect(differences(way(line(0, 99, 0.2)), 100, 100.2)).toEqual({ left: [], added: [] });
    const d = differences(way(line(8, 50, 0), line(64, 100, 43), line(101, 120, 92)), 121, 125); expect(d.left.map((x) => x.map(Math.round))).toEqual([[0, 8], [51, 64]]); expect(d.added.map((x) => x.map(Math.round))).toEqual([[80, 92], [112, 125]]);
  });
  it('hears whether a singer fits the music', () => {
    const voice = play(notes, { singer: true }), own = inTune(play(notes), voice)!, fits = (o: Playing) => inTune(play(notes, { again: true, ...o }), voice)! / own;
    expect(fits({})).toBeGreaterThan(0.8); for (const up of [1, 3, 6]) expect(fits({ up })).toBeLessThan(0.35); expect(inTune(play(notes), new Float32Array(recording.length))).toBeNull();
  });
});
