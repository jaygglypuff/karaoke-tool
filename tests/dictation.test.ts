/** Writing down the words of a singer in the separate process, with very small models in the form of the real ones. */
import { afterAll, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { phrase } from './support/singer.ts';
import { writeWav } from './support/synth.ts';
import { tinyModels, writeSung } from './support/tiny-models.ts';

const dir = mkdtempSync(join(tmpdir(), 'kcs-words-')); process.env.MODELS_DIR = tinyModels(join(dir, 'models')); process.env.DATA_DIR = join(dir, 'data');
const { writeDown } = await import('../src/server/services/voice.ts');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const never = new AbortController().signal;

describe('the words of a singer', () => {
  test('come line by line, as the singer parts them, and verse by verse', async () => {
    const seen: number[] = [], voice = writeSung(join(dir, 'voice.wav'), 72, [...phrase(6, 'morning light is moving'), ...phrase(8.9, 'over silver water'), ...phrase(24, 'golden rivers find home'), ...phrase(62, 'nobody knows me here')], { music: 0 });
    expect(await writeDown(voice, { signal: never, onProgress: (p) => seen.push(p) })).toBe('Morning light is moving\nOver silver water\n\nGolden rivers find home\n\nNobody knows me here'); expect(seen.length).toBeGreaterThan(2); expect(seen.at(-1)).toBeCloseTo(1); expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });
  test('are none if nobody sings', async () => { const f = join(dir, 'silence.wav'); writeWav(f, new Float32Array(44100 * 12), new Float32Array(44100 * 12)); expect(await writeDown(f, { signal: never })).toBeNull(); });
});
