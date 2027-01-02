/** Taking the singer out of a cover and timing the words on them, with the studio's own process and very small models. */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { phrase, type Sung } from './support/singer.ts';
import { writeWav } from './support/synth.ts';
import { tinyModels, withSolo, writeSung } from './support/tiny-models.ts';

const dir = mkdtempSync(join(tmpdir(), 'kcs-voice-')); process.env.MODELS_DIR = tinyModels(join(dir, 'models')); process.env.DATA_DIR = join(dir, 'data');
const { layStems, sortParts, takeApart, timeOnSinger } = await import('../src/server/services/voice.ts'), { ensureModel } = await import('../src/server/services/models.ts');
const SUNG: Sung[] = [...phrase(4, 'morning light is moving'), ...phrase(8, 'over silver water'), ...phrase(16, 'golden rivers carry home')], TEXT = '[Verse]\nMorning light is moving\nOver silver water\n\n[Instrumental]\n\n[Chorus]\nGolden rivers carry home', never = new AbortController().signal;
const pcm = (f: string, rate = 44100) => { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], { maxBuffer: 2 ** 28 }); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
/** How loud one tone is in a file, in dB. */
const tone = (x: Float32Array, hz: number, from: number, to: number, rate = 44100) => { let a = 0, b = 0; for (let i = Math.round(from * rate); i < to * rate; i++) { a += x[i] * Math.sin((2 * Math.PI * hz * i) / rate); b += x[i] * Math.cos((2 * Math.PI * hz * i) / rate); } return 20 * Math.log10((2 * Math.hypot(a, b)) / ((to - from) * rate) + 1e-9); };
beforeAll(() => { writeSung(join(dir, 'sung.wav'), 22, SUNG); writeSung(join(dir, 'band.wav'), 22, []); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('a sung cover', () => {
  test('comes apart into music of exactly the same length and the singer, and the words land on the voice', async () => {
    const out = join(dir, 'a'), seen: number[] = []; mkdirSync(out); const r = (await takeApart(join(dir, 'sung.wav'), out, { signal: never, onProgress: (p) => seen.push(p) }))!;
    expect(r.left).toBe(0); expect(seen.at(-1)).toBe(1); expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    const song = pcm(join(dir, 'sung.wav')), music = pcm(r.music); expect(music.length).toBe(song.length); expect(r.music).toMatch(/\.flac$/); expect(r.voice).toMatch(/\.flac$/);
    const m = 1000 + 100 * 12; /* the letter m of "moving" */ expect(tone(song, m, 5.5, 5.55)).toBeGreaterThan(-16); expect(tone(music, m, 5.5, 5.55)).toBeLessThan(-40); expect(r.raised).toBeGreaterThan(1); expect(Math.abs(tone(music, 131, 0.2, 1.8) - tone(song, 131, 0.2, 1.8) - r.raised)).toBeLessThan(0.5); // the band is the same, only louder
    const t = await timeOnSinger(r.voice, TEXT, 22, { signal: never }); expect(t.unsung).toEqual([]); expect(t.lines.map((l) => l.text)).toEqual(['Morning light is moving', 'Over silver water', 'Instrumental', 'Golden rivers carry home']); expect(t.lines[2]).toMatchObject({ cue: true });
    const words = t.lines.filter((l) => !l.cue).flatMap((l) => l.words); expect(words).toHaveLength(SUNG.length); words.forEach((w, i) => { expect(Math.abs(w.start! - SUNG[i][1])).toBeLessThan(0.05); }); expect(t.lines[0].origin).toBe('voice');
  });
  test('a line that is not sung in this version is reported, not squeezed in', async () => {
    const out = join(dir, 'b'); mkdirSync(out); const r = (await takeApart(join(dir, 'sung.wav'), out, { signal: never }))!, t = await timeOnSinger(r.voice, TEXT.replace('\n\n[Instrumental]', '\nNobody ever sang these words\n\n[Instrumental]'), 22, { signal: never });
    expect(t.unsung).toEqual(['Nobody ever sang these words']); expect(t.lines.some((l) => /Nobody/.test(l.text))).toBe(false);
  });
});
describe('files that another program made of the song', () => {
  const late = join(dir, 'late.wav'), singer = join(dir, 'singer.wav'); beforeAll(() => { execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, 'band.wav'), '-af', 'adelay=50:all=1', late]); writeSung(singer, 22, SUNG, { music: 0 }); });
  test('are laid onto it: in step, equally long, and with the words on the voice', async () => {
    const out = join(dir, 's1'); mkdirSync(out); const r = await layStems({ song: join(dir, 'sung.wav'), music: { file: late, late: 0.05 }, voice: { file: singer, late: 0 } }, out, { signal: never }), song = pcm(join(dir, 'sung.wav')), music = pcm(r.music), band = pcm(join(dir, 'band.wav'));
    expect(r).toMatchObject({ left: 0, song: null }); expect(music.length).toBe(song.length); let d = 0, e = 0; const louder = 10 ** (r.raised / 20); for (let i = 0; i < 20 * 44100; i++) { d += (music[i] - louder * band[i]) ** 2; e += (louder * band[i]) ** 2; } expect(r.raised).toBeGreaterThan(1); expect(10 * Math.log10(d / e)).toBeLessThan(-60); expect(r.mp3).toMatch(/\.mp3$/);
    const t = await timeOnSinger(r.voice!, TEXT, 22, { signal: never }); t.lines.filter((l) => !l.cue).flatMap((l) => l.words).forEach((w, i) => { expect(Math.abs(w.start! - SUNG[i][1])).toBeLessThan(0.05); });
  });
  test('the singer is found from the song and its music alone, also under a loud instrument', async () => {
    const x = withSolo(22, SUNG), song = join(dir, 'solo.wav'), music = join(dir, 'solo-music.wav'), furthest = (t: any) => Math.max(...t.lines.filter((l: any) => !l.cue).flatMap((l: any) => l.words).map((w: any, i: number) => Math.abs(w.start - SUNG[i][1]))); writeWav(song, x.song.L, x.song.R); writeWav(music, x.music.L, x.music.R);
    expect(furthest(await timeOnSinger(song, TEXT, 22, { signal: never })), 'in the whole song the instrument covers them').toBeGreaterThan(0.5); const t = await timeOnSinger(song, TEXT, 22, { signal: never, music }); expect(t.unsung).toEqual([]); expect(furthest(t)).toBeLessThan(0.1);
  });
  test('give the song back when it was not handed in with them', async () => { const out = join(dir, 's2'); mkdirSync(out); const r = await layStems({ music: { file: join(dir, 'band.wav'), late: 0 }, voice: { file: singer, late: 0 } }, out, { signal: never }), both = pcm(r.song!), m = 1000 + 100 * 12; expect(tone(both, m, 5.5, 5.55)).toBeGreaterThan(-16); expect(tone(both, 131, 0.2, 1.8)).toBeGreaterThan(-25); });
  test('are listened to, and words that are left in the music are counted', async () => { const out = join(dir, 's3'); mkdirSync(out); const r = await layStems({ song: join(dir, 'sung.wav'), music: { file: join(dir, 'sung.wav'), late: 0 } }, out, { signal: never }); expect(r.left).toBeGreaterThan(2); expect(r.voice).toBeNull(); });
  test('are sorted and matched with the versions of the song', async () => {
    const files = [{ name: 'Vocals.wav', file: singer }, { name: 'Instrumental.wav', file: late }], r = await sortParts(files, [{ no: 3, file: join(dir, 'sung.wav') }]) as any; expect(r).toHaveLength(1); expect(r[0]).toMatchObject({ version: 3, music: { file: 1 }, voice: { file: 0, late: 0 } }); expect(r[0].music.late).toBeCloseTo(0.05, 3);
    expect(await sortParts(files.slice(0, 1), [])).toMatch(/only the singer/);
  });
});
test('a finished instrumental is recognized and left alone', async () => { const out = join(dir, 'c'); mkdirSync(out); expect(await takeApart(join(dir, 'band.wav'), out, { signal: never })).toBeNull(); expect(readdirSync(out)).toEqual([]); });
test('the work stops at once when it is called off', async () => { const stop = new AbortController(), out = join(dir, 'd'); mkdirSync(out); const t0 = Date.now(), p = takeApart(join(dir, 'sung.wav'), out, { signal: stop.signal }); setTimeout(() => stop.abort(), 150); await expect(p).rejects.toThrow(/stopped/i); expect(Date.now() - t0).toBeLessThan(2000); });
test('a damaged file gives a reason a person can read', async () => { const f = join(dir, 'broken.wav'), out = join(dir, 'e'); mkdirSync(out); writeFileSync(f, randomBytes(4000)); await expect(takeApart(f, out, { signal: never })).rejects.toThrow(/could not be read/i); });

describe('fetching a model', () => {
  const data = randomBytes(300_000), sha = createHash('sha256').update(data).digest('hex'); let n = 0, answer = data, broken = false, url = '', srv: ReturnType<typeof createServer>;
  beforeAll(async () => { srv = createServer((q, r) => { n++; r.writeHead(200, { 'content-length': data.length }); if (broken) { r.write(answer.subarray(0, 1000)); setTimeout(() => r.destroy(), 20); } else r.end(answer); }); await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(srv.address() as any).port}/m.onnx`; });
  afterAll(() => srv.close()); const spec = (file: string) => ({ file, url, bytes: data.length, sha256: sha });
  test('happens once, also when two jobs need it at the same time, and is checked', async () => {
    const [a, b] = await Promise.all([ensureModel(spec('x.bin')), ensureModel(spec('x.bin'))]); expect(a).toBe(b); expect(readFileSync(a).equals(data)).toBe(true); expect(n).toBe(1); await ensureModel(spec('x.bin')); expect(n).toBe(1);
  });
  test('a changed or broken-off file is never used', async () => {
    answer = Buffer.from(data); answer[5] ^= 1; await expect(ensureModel(spec('y.bin'), 1)).rejects.toThrow(/not the expected file/); answer = data; broken = true; await expect(ensureModel(spec('y.bin'), 1)).rejects.toThrow(/could not be downloaded/); broken = false;
    expect(existsSync(join(dir, 'data', 'models')) && readdirSync(join(dir, 'data', 'models')).some((f) => f.startsWith('y'))).toBe(false); await ensureModel(spec('y.bin'), 1);
  });
  test('a model that came with the installation is used without asking anybody', async () => { const before = n; expect(await ensureModel({ ...spec('listen.onnx') })).toBe(join(process.env.MODELS_DIR!, 'listen.onnx')); expect(n).toBe(before); });
  test('a model in two files is only used from a place where both are', async () => { writeFileSync(join(process.env.MODELS_DIR!, 'half.onnx'), 'x'); const before = n, at = await ensureModel([spec('half.onnx'), spec('half.onnx.data')]); expect(at).toBe(join(dir, 'data', 'models', 'half.onnx')); expect(readFileSync(`${at}.data`).equals(data)).toBe(true); expect(n).toBe(before + 2); });
});
