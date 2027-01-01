/** Timing words on a singer, without any model: the letter probabilities are made here, so every answer is known. */
import { describe, expect, test } from 'vitest';
import { columnsFor, listen, timeWords } from '../src/shared/align.ts';
import { FPS, phrase, sing, VOCAB, type Sung } from './support/singer.ts';

describe('timing words on a singer', () => {
  test('each word starts where it is sung and lasts until the next one or until the voice stops', () => {
    const h = sing(12, [...phrase(2, 'silver rivers running'), ...phrase(6, 'golden mornings calling')]), r = timeWords(h, ['Silver rivers running,', 'Golden mornings calling!']);
    expect(r.unsung).toEqual([]); expect(r.lines.map((l) => l!.words.map((w) => w.text))).toEqual([['Silver', 'rivers', 'running,'], ['Golden', 'mornings', 'calling!']]);
    const [a, b] = r.lines; expect(a!.start).toBeCloseTo(2, 1); expect(a!.words[1].start).toBeCloseTo(2.5, 1); expect(a!.words[1].end).toBeCloseTo(2.94, 1); expect(a!.end).toBeCloseTo(3.44, 1); expect(b!.start).toBeCloseTo(6, 1); expect(b!.end).toBeCloseTo(7.44, 1);
  });
  test('a held last note keeps its word lit', () => {
    const h = sing(10, [...phrase(2, 'carry me'), ['home', 3, 3.3]], { noise: [[3, 6.5]] }), r = timeWords(h, ['Carry me home']); expect(r.lines[0]!.words[2].start).toBeCloseTo(3, 1); expect(r.lines[0]!.end).toBeCloseTo(6.5, 1);
  });
  test('a line does not reach across a long silence for its last word', () => {
    // "on" is heard weakly in its place and clearly nine seconds later, in an ad-lib
    const h = sing(20, [...phrase(2, 'we carry'), ['on', 3, 3.44], ['on', 13, 13.4]]), weak = (t: number) => { const k = Math.round(t * FPS); for (let d = 0; d < 30; d++) for (const c of 'on') { const i = (k + d) * h.width + VOCAB[c]; if (h.logp[i] > -1) { h.logp[i] = -4; h.logp[(k + d) * h.width] = -0.05; } } }; weak(3);
    const r = timeWords(h, ['We carry on']); expect(r.lines[0]!.end).toBeLessThan(5);
  });
  test('a line that is never sung is left out, and its neighbours keep their places', () => {
    const h = sing(14, [...phrase(2, 'silver rivers running'), ...phrase(8, 'golden mornings calling')]), r = timeWords(h, ['Silver rivers running', 'Paper boats beneath the bridges', 'Golden mornings calling']);
    expect(r.unsung).toEqual([1]); expect(r.lines[1]).toBeNull(); expect(r.lines[0]!.end).toBeCloseTo(3.44, 1); expect(r.lines[2]!.start).toBeCloseTo(8, 1);
  });
  test('a line that the singer replaced with other words is left out too', () => {
    const h = sing(14, [...phrase(2, 'silver rivers running'), ...phrase(4.5, 'mountains under yellow clouds', 0.45), ...phrase(8, 'golden mornings calling')]), r = timeWords(h, ['Silver rivers running', 'Why fly by my high sky', 'Golden mornings calling']);
    expect(r.unsung).toEqual([1]); expect(r.lines[0]!.end).toBeCloseTo(3.44, 1); expect(r.lines[2]!.start).toBeCloseTo(8, 1);
  });
  test('singing that is not in the lyrics is passed over', () => {
    const h = sing(16, [...phrase(2, 'silver rivers running'), ...phrase(5, 'yeah yeah oh yeah oh'), ...phrase(10, 'golden mornings calling')]), r = timeWords(h, ['Silver rivers running', 'Golden mornings calling']);
    expect(r.lines[0]!.end).toBeCloseTo(3.44, 1); expect(r.lines[1]!.start).toBeCloseTo(10, 1);
  });
  test('the start of a word goes back to where the voice begins, but never into the word before it', () => {
    const h = sing(8, [['morning', 2.1, 2.6]], { noise: [[1.94, 2.7]] }), r = timeWords(h, ['Morning']); expect(r.lines[0]!.start).toBeCloseTo(1.94, 1);
    const long = sing(8, [['morning', 3, 3.5]], { noise: [[1, 3.5]] }); expect(timeWords(long, ['Morning']).lines[0]!.start).toBeCloseTo(3, 1); // humming before it is not the word
  });
  test('an ad-lib straight after a line does not belong to its last word', () => {
    const h = sing(14, [...phrase(2, 'silver rivers running', 0.5), ['yeah', 3.5, 3.9], ['oh', 3.9, 4.3], ...phrase(10, 'golden mornings calling')], { noise: [[2, 4.4]] }), r = timeWords(h, ['Silver rivers running', 'Golden mornings calling']); expect(r.lines[0]!.end).toBeLessThan(3.75);
  });
  test('only the letters that occur are asked for, after "no letter" and the space', () => {
    const c = columnsFor(['Café, café!', "Don’t 9"], { '<pad>': 0, '|': 4, a: 5, c: 6, e: 7, f: 8, d: 9, o: 10, n: 11, t: 12, "'": 13, '9': 14 }, 0, 4); expect(c.ids).toEqual([0, 4, 6, 5, 8, 7, 9, 10, 11, 13, 12]); expect(c.letters.c).toBe(2); expect(c.letters['9']).toBeUndefined();
  });
  test('words never overlap, even when the voice dips on a last letter', () => {
    const h = sing(6, [['we', 2, 2.4], ['go', 2.4, 2.8]], { noise: [[2, 2.8]], quiet: [[2.2, 2.22]] }), [a, b] = timeWords(h, ['We go']).lines[0]!.words; expect(b.start).toBeLessThan(2.35); expect(a.end).toBeLessThanOrEqual(b.start);
  });
  test('clear words score high and doubtful ones low', () => {
    const h = sing(12, [...phrase(2, 'silver rivers running'), ...phrase(6, 'golden mornings calling')]); for (let t = Math.round(5.9 * FPS); t < 8 * FPS; t++) for (let k = 2; k < h.width; k++) if (h.logp[t * h.width + k] > -1) h.logp[t * h.width + k] = -4.2;
    const r = timeWords(h, ['Silver rivers running', 'Golden mornings calling']); expect(r.lines[0]!.confidence).toBeGreaterThan(0.8); expect(r.lines[1]!.confidence).toBeLessThan(0.5);
  });
  test('words the recognizer has no letters for still get a place between their neighbours', () => {
    const h = sing(10, [...phrase(2, 'count'), ...phrase(3, 'to'), ...phrase(4.5, 'again')], { noise: [[3.5, 4.4]] }), r = timeWords(h, ['Count to 99 again']), w = r.lines[0]!.words;
    expect(w.map((x) => x.text)).toEqual(['Count', 'to', '99', 'again']); expect(w[2].start).toBeGreaterThanOrEqual(w[1].start); expect(w[2].end).toBeLessThanOrEqual(w[3].start + 0.001); expect(w[2].end).toBeGreaterThan(w[2].start);
    expect(timeWords(h, ['你好吗', 'Count to']).unsung).toEqual([]); // a line with no known letters is not "unsung": nobody can tell
  });
  test('accents and curly quotes are understood', () => { const h = sing(8, phrase(2, "don't leave cafe")), r = timeWords(h, ['Don’t leave, café…']); expect(r.unsung).toEqual([]); expect(r.lines[0]!.words[2].start).toBeCloseTo(3, 1); });
  test('a whole song is timed quickly', () => {
    const many: Sung[] = [], lines: string[] = []; for (let i = 0; i < 60; i++) { const t = `${'silver golden hollow morning river'.split(' ')[i % 5]} light is moving over water`; lines.push(t); many.push(...phrase(4 + i * 3.8, t)); }
    const h = sing(240, many), t0 = performance.now(), r = timeWords(h, lines); expect(performance.now() - t0).toBeLessThan(4000); expect(r.lines.filter(Boolean)).toHaveLength(60); r.lines.forEach((l, i) => expect(Math.abs(l!.start - (4 + i * 3.8))).toBeLessThan(0.15));
  });
});

describe('listening to the singer in pieces', () => {
  // A recognizer that says "a" wherever a tone sounds: 20 ms frames, a few columns more than needed, raw scores instead of logarithms.
  const vocab = { '<pad>': 0, '|': 4, a: 7, b: 8 }, seen: number[] = [], run = async (x: Float32Array) => {
    seen.push(x.length); const width = 9, n = Math.floor((x.length - 400) / 320) + 1, data = new Float32Array(n * width); for (let f = 0; f < n; f++) { let e = 0; for (let i = f * 320; i < f * 320 + 320; i++) e += x[i] ** 2; data[f * width + (e > 1 ? 7 : 0)] = 12; } return { data, width };
  };
  const tone = (seconds: number, on: [number, number][]) => { const x = new Float32Array(seconds * 16000); for (const [a, b] of on) for (let i = a * 16000; i < b * 16000; i++) x[i] = 0.3 * Math.sin(i * 0.15); return x; };
  test('every frame is heard once, at its own time, across the joins', async () => {
    const h = await listen(tone(27, [[3, 4], [9.5, 10.5], [26, 27]]), { run, vocab, blank: 0, gap: 4, scale: false }, ['a a a']), at = (t: number) => h.logp[Math.round(t * h.fps) * h.width + h.letters.a]; expect(h.fps).toBe(50); expect(h.frames).toBe(27 * 50); expect(Math.max(...seen)).toBeLessThanOrEqual(14 * 16000);
    for (const t of [3.1, 3.9, 9.6, 9.98, 10.02, 10.4, 26.5]) expect(at(t), `${t}`).toBeGreaterThan(-0.1); for (const t of [2.9, 4.1, 9.4, 10.6, 20]) expect(at(t), `${t}`).toBeLessThan(-5);
    expect(h.level[3.5 * 50]).toBeCloseTo(20 * Math.log10(0.3 / Math.SQRT2), 0); expect(h.level[20 * 50]).toBeLessThan(-100); expect(h.spoken).toBeGreaterThan(140); expect(h.spoken).toBeLessThan(160);
  });
  test('a model that wants even loudness gets it, and stopping stops', async () => {
    let peak = 0; await listen(tone(5, [[1, 4]]).map((v) => v * 0.01), { run: async (x) => { peak = Math.max(...x); return run(x); }, vocab, blank: 0, gap: 4, scale: true }, ['a']); expect(peak).toBeGreaterThan(1);
    const stop = new AbortController(); let n = 0; await expect(listen(tone(60, []), { run: async (x) => { if (++n === 2) stop.abort(); return run(x); }, vocab, blank: 0, gap: 4, scale: false }, ['a'], { signal: stop.signal })).rejects.toThrow(); expect(n).toBe(2);
  });
});
