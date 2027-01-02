/** Splitting a recording into music and singer, and moving that singer onto music that was made again. Real processes, very small models. */
import { afterAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { integratedLoudness } from '../src/shared/measure.ts';
import { play, score, session } from './support/band.ts';
import { phrase, type Sung } from './support/singer.ts';
import { writeWav } from './support/synth.ts';
import { QUICK, tinyModels } from './support/tiny-models.ts';

const dir = mkdtempSync(join(tmpdir(), 'kcs-remake-')); process.env.MODELS_DIR = tinyModels(join(dir, 'models')); process.env.DATA_DIR = join(dir, 'data'); process.env.VOICE_THREADS = '1,2'; // so that the splitter is opened anew between the first pieces
const { remake, separate, singerAlone } = await import('../src/server/services/voice.ts');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const RATE = 44100, never = new AbortController().signal, WORDS: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(10, 'over silver water'), ...phrase(16.5, 'nobody hears this'), ...phrase(24, 'golden rivers carry home')]; let n = 0;
const fresh = () => { const d = join(dir, `out${++n}`); mkdirSync(d); return d; }, save = (name: string, L: Float32Array, R = L) => { const f = join(dir, name); writeWav(f, L, R); return f; };
const pcm = (file: string, rate = RATE, ch = 0) => { const o = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-af', `pan=mono|c0=c${ch}`, '-ar', String(rate), '-f', 'f32le', '-'], { maxBuffer: 2 ** 28 }); return new Float32Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.length)); };
const mp3 = (wav: string) => { const f = wav.replace(/\.wav$/, '.mp3'); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', wav, '-ar', '48000', '-b:a', '192k', f]); return f; }; // as ACE Music hands it out
const times = (x: Float32Array, k: number) => x.map((v) => v * k), sum = (a: Float32Array, b: Float32Array) => a.map((v, i) => v + (b[i] ?? 0)), loud = (file: string) => integratedLoudness([pcm(file), pcm(file, RATE, 1)], RATE);
/** How loud one tone is, in dB. */
const tone = (x: Float32Array, hz: number, from: number, to: number) => { let a = 0, b = 0; for (let i = Math.round(from * RATE); i < to * RATE; i++) { a += x[i] * Math.sin((2 * Math.PI * hz * i) / RATE); b += x[i] * Math.cos((2 * Math.PI * hz * i) / RATE); } return 20 * Math.log10((2 * Math.hypot(a, b)) / ((to - from) * RATE) + 1e-9); }, M = 1000 + 100 * 12, sung = (x: Float32Array, at = 7.52) => tone(x, M, at, at + 0.04); // the letter m of "moving"
const { band, music, singer, seconds: SECONDS, song: whole } = session(WORDS), song = save('song.wav', whole);

describe('splitting a recording', () => {
  test('gives the music and the singer in full quality, and together they are the recording', async () => {
    const r = (await separate(song, fresh(), { signal: never }))!, a = pcm(song), m = pcm(r.music), v = pcm(r.voice); expect([m.length, v.length]).toEqual([a.length, a.length]); expect(r.duration).toBeCloseTo(SECONDS, 2);
    for (let i = 0; i < a.length; i += 31) expect(Math.abs(m[i] + v[i] - a[i])).toBeLessThan(1e-3); expect(sung(a)).toBeGreaterThan(-16); expect(sung(m)).toBeLessThan(-40); expect(Math.abs(sung(v) - sung(a))).toBeLessThan(0.5);
  });
  test('turns both down alike if one of them would be cut off', async () => {
    const r = (await separate(save('loud.wav', times(sum(music, times(singer, 2)), 0.9 / 0.6)), fresh(), { signal: never }))!, m = pcm(r.music), v = pcm(r.voice), peak = (x: Float32Array) => x.reduce((p, y) => Math.max(p, Math.abs(y)), 0); expect(Math.max(peak(m), peak(v))).toBeLessThan(0.99); // the singer alone goes up to 0.9, the file holds no more than 1
    expect(Math.abs(tone(v, 2200, 7.52, 7.56) - tone(pcm(song), 2200, 7.52, 7.56) - (tone(m, 110, 1, 5) - tone(music, 110, 1, 5)) - 20 * Math.log10(2))).toBeLessThan(0.5);
  });
  test('says so if nobody sings in it', async () => expect(await separate(save('band.wav', music), fresh(), { signal: never })).toBeNull());
  test('gives the singer alone, from a quicker model, if nothing but their words are wanted', async () => {
    const at = fresh(), r = (await singerAlone(song, at, { signal: never }))!, v = pcm(r.voice); expect(readdirSync(at)).toEqual(['voice.flac']); expect(v.length).toBe(pcm(song).length); expect(r.duration).toBeCloseTo(SECONDS, 2);
    expect(sung(v) - sung(pcm(song))).toBeCloseTo(20 * Math.log10(QUICK), 1); expect(await singerAlone(save('only the band.wav', music), fresh(), { signal: never })).toBeNull();
  });
});

describe('music that was made again', () => {
  const parts = (() => { let p: Promise<{ music: string; voice: string }>; return () => (p ??= separate(song, fresh(), { signal: never }).then((r) => r!)); })(), make = async (made: string) => remake({ made, song, ...(await parts()) }, fresh(), { signal: never }), made = async (file: string) => { const r = await make(file); if ('refused' in r) throw new Error(r.refused); return r; };
  const added = (mixed: string, file: string) => { const x = pcm(mixed), m = pcm(file); expect(Math.abs(x.length - m.length)).toBeLessThan(0.05 * RATE); return x.map((v, i) => v - (m[i] ?? 0)); };
  test('stays as it is, and the singer on top is as loud to it as to the old music', async () => {
    const p = await parts(), file = mp3(save('again.wav', times(band({ again: true }), 0.5))), r = await made(file), v = added(r.mixed, file), louder = loud(file) - loud(p.music); expect(r.mp3).toBeUndefined(); expect(r.duration).toBeCloseTo(pcm(file).length / RATE, 1);
    expect(louder).toBeLessThan(-2); expect(Math.abs(sung(v) - sung(pcm(p.voice)) - louder)).toBeLessThan(1); for (const f of [r.sung, r.voice]) expect(Math.abs(pcm(f).length / RATE - r.duration)).toBeLessThan(0.1);
    expect(r).toMatchObject({ words: 0, fit: { up: 0, left: [], added: [], unsung: 0 } }); expect(r.fit.pace).toBeCloseTo(1, 2); expect(r.fit.found).toBeGreaterThan(0.95); expect(r.fit.score).toBeGreaterThan(2); expect(r.fit.harmony === null || r.fit.harmony > 0.5).toBe(true);
  });
  test('comes as an MP3 too if it was another kind of file, no louder and no softer', async () => { const file = save('again2.wav', times(band({ again: true }), 0.5)), r = await made(file); expect(Math.abs(loud(r.mp3!) - loud(file))).toBeLessThan(0.3); expect(Math.abs(pcm(r.mp3!).length - pcm(file).length)).toBeLessThan(0.05 * RATE); });
  test('takes the singer along where a part is missing and the tempo is another one', async () => {
    const file = mp3(save('cut.wav', band({ again: true }, [[0, 15], [20, 41]], 1.06))), r = await made(file), v = added(r.mixed, file), { left, ...fit } = r.fit; expect(left).toHaveLength(1); expect(Math.abs(left[0][0] - 15)).toBeLessThan(1.5); expect(Math.abs(left[0][1] - 20)).toBeLessThan(1.5);
    expect(fit.added).toEqual([]); expect(fit.pace).toBeCloseTo(1.06, 2); expect(fit.same).toHaveLength(2); for (const [from, to, there, until] of fit.same!) for (const [t, x] of [[from, there], [to, until]]) expect(Math.abs(x - (t > 17.5 ? t - 5 : t) / 1.06)).toBeLessThan(0.3); // where each stretch is found in it expect(Math.abs(fit.found - 0.87)).toBeLessThan(0.05); expect(Math.abs(fit.unsung - 1.3)).toBeLessThan(0.3); // "nobody hears this"
    expect(sung(v, 7.54 / 1.06 - 0.02)).toBeGreaterThan(sung(pcm((await parts()).voice)) - 3); const loudest = (x: Float32Array, a: number, b: number) => { let m = 0; for (let i = Math.round(a * RATE); i < b * RATE; i++) m = Math.max(m, Math.abs(x[i])); return m; }; expect(loudest(v, 12, 17.5)).toBeLessThan(0.05 * loudest(v, 17.9, 19)); expect(loudest(pcm(r.voice), 17.95, 19)).toBeGreaterThan(0.1); // "golden rivers" begins at (24 - 5) / 1.06
  });
  test('takes the singer along, and tells the way in straight pieces, where the tempo is far slower and drifts', async () => {
    const late = (t: number) => 0.15 * Math.sin((Math.PI * t) / SECONDS), file = mp3(save('slow.wav', band({ again: true, late }, [[0, 41]], 0.79))), r = await made(file), v = added(r.mixed, file), { same, pace, found } = r.fit; expect(pace).toBeCloseTo(0.79, 2); expect(found).toBeGreaterThan(0.95); const place = (t: number) => { const [a, b, c, d] = same!.find((x) => t <= x[1])!; return c + ((t - a) / (b - a)) * (d - c); };
    for (let t = 2; t < 39; t++) expect(Math.abs(place(t) - t / 0.79 - late(t / 0.79))).toBeLessThan(0.08); const at = place(7.54); expect(sung(v, at)).toBeGreaterThan(sung(pcm((await parts()).voice)) - 3);
  });
  test.each<[string, () => Float32Array, RegExp]>([
    ['your own recording', () => times(whole, 0.7), /your own recording again.*MP3 that ACE Music made/], ['its own music', () => times(music, 0.7), /your own recording again/], ['another song', () => play(score(6, { bpm: 88, seconds: 30 }), { low: true, again: true, rate: RATE }), /does not follow your recording.*right song/],
    ['music with a voice in it', () => sum(band({ again: true }), session([...phrase(5, 'somebody else sings another song'), ...phrase(20, 'with other words in it')]).singer), /Somebody sings in this file for about \d+ s.*music only/],
  ])('is turned away if it is %s', async (_, x, why) => { const r = await make(mp3(save(`no${++n}.wav`, x()))); expect('refused' in r && r.refused).toMatch(why); });
  test('stops at once when it is called off', async () => { const p = await parts(), stop = new AbortController(), t0 = Date.now(), r = remake({ made: save('stop.wav', band({ again: true })), song, ...p }, fresh(), { signal: stop.signal }); setTimeout(() => stop.abort(), 150); await expect(r).rejects.toThrow(/stopped/i); expect(Date.now() - t0).toBeLessThan(2000); });
});
