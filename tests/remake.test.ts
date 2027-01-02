/** Splitting a recording into music and singer, and laying music that was made again under that singer. Real processes, very small models. */
import { afterAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { integratedLoudness } from '../src/shared/measure.ts';
import { compareTakes } from '../src/shared/take.ts';
import { play, score, type Way } from './support/band.ts';
import { phrase, type Sung } from './support/singer.ts';
import { writeWav } from './support/synth.ts';
import { sungSong, tinyModels } from './support/tiny-models.ts';

const dir = mkdtempSync(join(tmpdir(), 'kcs-remake-')); process.env.MODELS_DIR = tinyModels(join(dir, 'models')); process.env.DATA_DIR = join(dir, 'data');
const { remake, separate } = await import('../src/server/services/voice.ts');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const RATE = 44100, never = new AbortController().signal, WORDS: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(10, 'over silver water'), ...phrase(24, 'golden rivers carry home')]; let n = 0;
const fresh = () => { const d = join(dir, `out${++n}`); mkdirSync(d); return d; }, save = (name: string, L: Float32Array, R = L) => { const f = join(dir, name); writeWav(f, L, R); return f; };
const pcm = (file: string, rate = RATE, ch = 0) => { const o = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-af', `pan=mono|c0=c${ch}`, '-ar', String(rate), '-f', 'f32le', '-'], { maxBuffer: 2 ** 28 }); return new Float32Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.length)); };
const mp3 = (wav: string) => { const f = wav.replace(/\.wav$/, '.mp3'); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', wav, '-ar', '48000', '-b:a', '192k', f]); return f; }; // as ACE Music hands it out
const times = (x: Float32Array, k: number) => x.map((v) => v * k), sum = (a: Float32Array, b: Float32Array) => a.map((v, i) => v + (b[i] ?? 0)), loud = (file: string) => integratedLoudness([pcm(file), pcm(file, RATE, 1)], RATE);
/** How loud one tone is, in dB. */
const tone = (x: Float32Array, hz: number, from: number, to: number) => { let a = 0, b = 0; for (let i = Math.round(from * RATE); i < to * RATE; i++) { a += x[i] * Math.sin((2 * Math.PI * hz * i) / RATE); b += x[i] * Math.cos((2 * Math.PI * hz * i) / RATE); } return 20 * Math.log10((2 * Math.hypot(a, b)) / ((to - from) * RATE) + 1e-9); }, sung = (x: Float32Array) => tone(x, 1000 + 100 * 12, 7.52, 7.56); // the letter m of "moving"
const notes = score(3, { seconds: 41 }), band = (o: Way = {}) => times(play(notes, { low: true, rate: RATE, ...o }), 0.35), music = band(), SECONDS = music.length / RATE, singer = sungSong(SECONDS, WORDS, { music: 0 }).L, song = save('song.wav', sum(music, singer));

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
});

describe('music that was made again', () => {
  const parts = (() => { let p: Promise<{ music: string; voice: string }>; return () => (p ??= separate(song, fresh(), { signal: never }).then((r) => r!)); })(), make = async (made: string) => remake({ made, ...(await parts()) }, fresh(), { signal: never });
  test('is brought into step, made as loud as the original music, and gets the original singer', async () => {
    const p = await parts(), r = await make(mp3(save('late.wav', times(band({ again: true, late: () => 0.4 }), 0.5)))); if ('refused' in r) throw new Error(r.refused); const m = pcm(r.music), x = pcm(r.mixed), down = (y: Float32Array) => y.filter((_, i) => i % 5 === 0).slice(0, 40 * 8820);
    expect([m.length, x.length]).toEqual([music.length, music.length]); expect(r.duration).toBeCloseTo(SECONDS, 2); expect(Math.abs(compareTakes(down(band({ again: true })), down(m), 8820)!.late)).toBeLessThan(0.01); expect(Math.abs(loud(r.music) - loud(p.music))).toBeLessThan(0.5);
    const v = pcm(p.voice); for (let i = 0; i < x.length; i += 31) expect(Math.abs(x[i] - m[i] - v[i])).toBeLessThan(2e-3); expect(Math.abs(sung(x) - sung(pcm(song)))).toBeLessThan(0.3); expect(sung(m)).toBeLessThan(-40);
    expect(r).toMatchObject({ words: 0, fit: { sure: true, short: 0 } }); expect(Math.abs(r.fit.moved - 0.4)).toBeLessThan(0.02); expect(r.fit.evened).toBeLessThan(0.02); for (const f of [r.mp3, r.sung]) expect(Math.abs(pcm(f).length / RATE - SECONDS)).toBeLessThan(0.1); expect(Math.abs(pcm(r.voice, 16000).length / 16000 - SECONDS)).toBeLessThan(0.01);
  });
  test.each<[string, () => Float32Array, RegExp]>([
    ['your own music', () => times(music, 0.7), /your own recording again.*MP3 that ACE Music made/], ['another song', () => play(score(6, { bpm: 88, seconds: 30 }), { low: true, again: true, rate: RATE }), /beat of this file does not match your recording/],
    ['music with a voice in it', () => sum(band({ again: true }), singer), /Somebody sings in this file for about \d+ s.*music only/], ['music that ends too soon', () => band({ again: true }).slice(0, 30 * RATE), /ends 1[01] s before your recording does.*Generate again/], ['music without its beginning', () => band({ again: true }).slice(4.4 * RATE), /starts 4 s after your recording does/],
  ])('is turned away if it is %s', async (_, x, why) => { const r = await make(mp3(save(`no${++n}.wav`, x()))); expect('refused' in r && r.refused).toMatch(why); });
  test('is turned away if nobody could tell where it starts', async () => {
    const loop = score(4, { loop: true, seconds: 41 }), at = (o: Way) => times(play(loop, { low: true, rate: RATE, ...o }), 0.35), r = (await separate(save('loop.wav', sum(at({}), singer)), fresh(), { signal: never }))!, x = await remake({ ...r, made: mp3(save('cut.wav', at({ again: true }).slice(1.1 * RATE))) }, fresh(), { signal: never }); expect('refused' in x && x.refused).toMatch(/not clear where this file starts.*repeats.*without cutting/);
  });
  test('stops at once when it is called off', async () => { const p = await parts(), stop = new AbortController(), t0 = Date.now(), r = remake({ made: save('stop.wav', band({ again: true })), ...p }, fresh(), { signal: stop.signal }); setTimeout(() => stop.abort(), 150); await expect(r).rejects.toThrow(/stopped/i); expect(Date.now() - t0).toBeLessThan(2000); });
});
