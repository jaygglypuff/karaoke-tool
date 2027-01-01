/** The sound files of a ZIP that somebody uploads. */
import { afterAll, describe, expect, test } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yazl from 'yazl';

const dir = mkdtempSync(join(tmpdir(), 'kcs-zip-')); process.env.MAX_UPLOAD_MB = '1'; afterAll(() => rmSync(dir, { recursive: true, force: true }));
const { isZip, unpackSound } = await import('../src/server/services/unpack.ts'); let n = 0;
const zip = async (add: (z: yazl.ZipFile) => void) => { const z = new yazl.ZipFile(), f = join(dir, `${++n}.zip`); add(z); z.end(); writeFileSync(f, await buffer(z.outputStream)); return f; }, into = () => { const d = join(dir, `out${++n}`); mkdirSync(d); return d; };

describe('a ZIP', () => {
  test('gives its sound files with their names, packed or not, and nothing else', async () => {
    const a = randomBytes(3000), b = Buffer.alloc(50_000, 'ab'), f = await zip((z) => { z.addEmptyDirectory('Ang Awit'); z.addBuffer(a, 'Ang Awit/Ang Awit ni Niño (Vocal).mp3', { compress: false }); z.addBuffer(b, 'Ang Awit/Ang Awit ni Niño (Instrumental).WAV'); z.addBuffer(Buffer.from('x'), '__MACOSX/Ang Awit/._x.mp3'); z.addBuffer(Buffer.from('hi'), 'readme.txt'); z.addBuffer(Buffer.from('hi'), '.hidden.mp3'); });
    expect(await isZip(f)).toBe(true); const d = into(), r = await unpackSound(f, d); expect(r.map((x) => x.name)).toEqual(['Ang Awit ni Niño (Vocal).mp3', 'Ang Awit ni Niño (Instrumental).WAV'].map((x) => x.normalize('NFC'))); expect(readFileSync(r[0].file).equals(a)).toBe(true); expect(readFileSync(r[1].file).equals(b)).toBe(true); expect(r.every((x) => x.file.startsWith(d))).toBe(true);
  });
  test('cannot write outside its folder, whatever the names in it say', async () => { const f = await zip((z) => z.addBuffer(Buffer.from('12345678'), 'aa/bb/evil.mp3')), raw = readFileSync(f), at = (x: string) => { for (let i = raw.indexOf(x); i >= 0; i = raw.indexOf(x, i + 1)) raw.write('../../', i); }; at('aa/bb/'); writeFileSync(f, raw); const d = into(), r = await unpackSound(f, d); expect(r).toHaveLength(1); expect(r[0].file.startsWith(d)).toBe(true); expect(readdirSync(d)).toHaveLength(1); });
  test('that unpacks to far more than is allowed is stopped', async () => { const f = await zip((z) => z.addBuffer(Buffer.alloc(3 * 2 ** 20), 'bomb.wav')); await expect(unpackSound(f, into())).rejects.toThrow(/too large/); });
  test('without sound files, or that is broken, says so', async () => {
    await expect(unpackSound(await zip((z) => z.addBuffer(Buffer.from('hi'), 'readme.txt')), into())).rejects.toThrow(/no sound files/); const f = await zip((z) => z.addBuffer(randomBytes(5000), 'a.mp3')); writeFileSync(f, readFileSync(f).subarray(0, 3000)); await expect(unpackSound(f, into())).rejects.toThrow(/ZIP/); const no = join(dir, 'no'); writeFileSync(no, 'RIFF'); expect(await isZip(no)).toBe(false);
  });
});
