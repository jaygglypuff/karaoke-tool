/** Taking a song apart and putting it together again, with stand-ins for the model that answer in a known way. */
import { describe, expect, test } from 'vitest';
import { HASTY, LIGHT, split, STRONG, type Splitter, type Stereo } from '../src/shared/split.ts';

const RATE = 44100, make = (seconds: number, f: (t: number) => [number, number]): Stereo => { const n = Math.round(seconds * RATE), left = new Float32Array(n), right = new Float32Array(n); for (let i = 0; i < n; i++) [left[i], right[i]] = f(i / RATE); return { left, right }; };
const db = (x: Float32Array, y?: Float32Array) => { let s = 0; for (let i = 0; i < x.length; i++) s += (x[i] - (y?.[i] ?? 0)) ** 2; return 10 * Math.log10(s / x.length + 1e-14); };
const song = (t: number): [number, number] => [0.3 * Math.sin(2 * Math.PI * 200 * t) + 0.2 * Math.sin(2 * Math.PI * 3000 * t) * (t > 1 ? 1 : 0) + 0.05, 0.25 * Math.sin(2 * Math.PI * 260 * t) + 0.1 * Math.sin(2 * Math.PI * 3000 * t)];
/** Each answers like the real model of its kind. `voice` says which frequencies belong to the singer. */
const light = (voice: (hz: number) => boolean) => async (spec: Float32Array) => { const { bins, frames } = LIGHT, size = 4 * bins * frames, out = new Float32Array(4 * size); for (let i = 0; i < size; i++) { const k = Math.floor(i / frames) % bins; out[(voice((k * RATE) / 4096) ? 3 : 2) * size + i] = spec[i]; } return out; };
const strong = (voice: (hz: number) => boolean) => async (spec: Float32Array) => { const { bins, frames } = STRONG, out = new Float32Array(spec.length); for (let k = 0; k < bins; k++) if (voice((k * RATE) / 2048)) for (let c = 0; c < 2; c++) for (let t = 0; t < frames; t++) out[((2 * k + c) * frames + t) * 2] = 1; return out; };

describe.each([['the light model', LIGHT, light], ['the strong model', STRONG, strong], ['the strong model in large steps', HASTY, strong]] as [string, Splitter, typeof light][])('splitting a song with %s', (_name, kind, model) => {
  test('nothing is lost or shifted: when everything is voice, the voice is the song and the music is silent', async () => {
    const x = make(21.3, song), r = await split(x, model(() => true), { kind }); expect(r.voice.left).toHaveLength(x.left.length); expect(r.music.right).toHaveLength(x.right.length);
    expect(db(r.voice.left, x.left)).toBeLessThan(-90); expect(db(r.voice.right, x.right)).toBeLessThan(-90); expect(db(r.music.left)).toBeLessThan(-90);
  });
  test('the voice and the music come apart, each on its own side', async () => {
    const x = make(9, song), r = await split(x, model((hz) => hz > 1000), { kind }), high = make(9, (t) => [0.2 * Math.sin(2 * Math.PI * 3000 * t) * (t > 1 ? 1 : 0), 0.1 * Math.sin(2 * Math.PI * 3000 * t)]);
    expect(db(r.voice.left, high.left)).toBeLessThan(-28); expect(db(r.voice.right, high.right)).toBeLessThan(-28); let worst = 0; for (let i = 0; i < x.left.length; i++) worst = Math.max(worst, Math.abs(r.voice.left[i] + r.music.left[i] - x.left[i])); expect(worst).toBeLessThan(1e-6);
  });
  test('a very short file and a silent one are fine', async () => {
    const x = make(0.4, song), r = await split(x, model(() => true), { kind }); expect(db(r.voice.left, x.left)).toBeLessThan(-90); const s = await split(make(3, () => [0, 0]), model(() => true), { kind }); expect(s.voice.left.some((v) => v !== 0) || s.music.left.some((v) => v !== 0)).toBe(false);
  });
  test('it tells how far it is, can work on several pieces at once, and stops when asked', async () => {
    const seen: number[] = []; let now = 0, most = 0; const slow = async (s: Float32Array) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return model(() => true)(s); }, x = make(40, song);
    const r = await split(x, slow, { kind, parallel: 3, onProgress: (p) => seen.push(p) }); expect(most).toBe(3); expect(db(r.voice.left, x.left)).toBeLessThan(-90); expect(seen.at(-1)).toBe(1); expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    const stop = new AbortController(); let n = 0; await expect(split(x, async (s) => { if (++n === 2) stop.abort(); return model(() => true)(s); }, { kind, signal: stop.signal })).rejects.toThrow(); expect(n).toBe(2);
  });
});
test('large steps leave out every fifth piece', async () => { const pieces = async (kind: Splitter) => { let n = 0; await split(make(90, song), async (s) => { n++; return new Float32Array(s.length); }, { kind }); return n; }; expect([await pieces(STRONG), await pieces(HASTY)]).toEqual([11, 9]); });
