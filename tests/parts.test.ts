/** What becomes of files that are handed in together: the song, the same without its singer, and the singer alone. */
import { describe, expect, test } from 'vitest';
import { COMPARE_RATE, sortFiles, type Given } from '../src/shared/parts.ts';
import { phrase, type Sung } from './support/singer.ts';
import { sungSong } from './support/tiny-models.ts';

const SECONDS = 40, WORDS: Sung[] = [...phrase(4, 'morning light is moving'), ...phrase(8, 'over silver water'), ...phrase(14, 'golden rivers carry home'), ...phrase(20, 'morning light is moving'), ...phrase(27, 'over silver water'), ...phrase(33, 'golden rivers carry')];
const sound = (words: Sung[], o = {}, late = 0) => { const s = sungSong(SECONDS, words, o), x = new Float32Array(SECONDS * COMPARE_RATE); for (let i = 0; i < x.length; i++) { const at = ((i / COMPARE_RATE - late) * 44100), a = Math.floor(at); x[i] = a < 0 ? 0 : ((s.L[a] ?? 0) + (s.R[a] ?? 0)) / 2; } return x; };
const SONG = sound(WORDS), BAND = sound([]), VOICE = sound(WORDS, { music: 0 }), LATE = sound([], {}, 0.06);
/** The same piece, played again: every beat a little earlier or later. */
const AGAIN = (() => { const s = sungSong(SECONDS, WORDS), x = new Float32Array(SECONDS * COMPARE_RATE); for (let i = 0; i < x.length; i++) { const t = i / COMPARE_RATE, a = Math.floor((t - 0.5 - 0.35 * Math.sin(t / 3)) * 44100); x[i] = ((s.L[a] ?? 0) + (s.R[a] ?? 0)) / 2; } return x; })();
const file = (name: string, x: Float32Array): Given => ({ name, sound: async () => x }), one = { no: 1, sound: async () => SONG }, two = { no: 2, sound: async () => AGAIN };

describe('files without a version', () => {
  test('songs become one version each, and nothing has to be listened to for a single one', async () => {
    expect(await sortFiles([{ name: 'River Song.wav', sound: () => { throw new Error('not needed'); } }], [])).toEqual([{ song: 0 }]); expect(await sortFiles([file('take one.mp3', SONG), file('take two.mp3', AGAIN)], [])).toEqual([{ song: 0 }, { song: 1 }]);
  });
  test('the song with its two files is one version, whatever their order', async () => { expect(await sortFiles([file('River (Instrumental).wav', BAND), file('River (Vocal).wav', VOICE), file('River.wav', SONG)], [])).toEqual([{ song: 2, music: { file: 0, late: 0 }, voice: { file: 1, late: 0 } }]); });
  test('two files without telling names are told apart by listening', async () => { expect(await sortFiles([file('a.wav', BAND), file('b.wav', VOICE)], [])).toEqual([{ music: { file: 0, late: 0 }, voice: { file: 1, late: 0 } }]); });
  test('the instrumental alone finds the version it comes from', async () => { expect(await sortFiles([file('no vocals.wav', LATE)], [two, one])).toEqual([{ version: 1, music: { file: 0, late: 0.06 } }]); expect(await sortFiles([file('Instrumental.wav', BAND), file('Vocals.wav', VOICE)], [one])).toEqual([{ version: 1, music: { file: 0, late: 0 }, voice: { file: 1, late: 0 } }]); });
  test('an instrumental of no known version is a version of its own', async () => { expect(await sortFiles([file('Instrumental.wav', BAND)], [two])).toEqual([{ song: 0 }]); });
});
describe('files for one version', () => {
  test('a single file is its instrumental, whatever it is called', async () => { expect(await sortFiles([file('River Song.wav', LATE)], [one], 1)).toEqual([{ version: 1, music: { file: 0, late: 0.06 } }]); });
  test('the song itself among them does not matter', async () => { expect(await sortFiles([file('River.wav', SONG), file('River - Instrumental.wav', BAND), file('River - Vocals.wav', VOICE)], [one], 1)).toEqual([{ version: 1, music: { file: 1, late: 0 }, voice: { file: 2, late: 0 } }]); });
  test('a singer from somewhere else is left out', async () => { expect(await sortFiles([file('Instrumental.wav', BAND), file('Vocals.wav', sound(WORDS.map(([w, a, b]) => [w, a + 0.4 * Math.sin(a), b + 0.4 * Math.sin(a)]), { music: 0 }))], [one], 1)).toEqual([{ version: 1, music: { file: 0, late: 0 } }]); });
});
describe('a version of which only the music is here', () => {
  const bare = { no: 3, bare: true, sound: async () => BAND };
  test('the same music from another program is taken', async () => { expect(await sortFiles([file('Instrumental.wav', LATE)], [bare], 3)).toEqual([{ version: 3, music: { file: 0, late: 0.06 } }]); });
  test('the singer that comes with it lies where that music does', async () => { const both = [file('Instrumental.wav', LATE), file('Vocals.wav', VOICE)], as = [{ version: 3, music: { file: 0, late: 0.06 }, voice: { file: 1, late: 0.06 } }]; expect(await sortFiles(both, [bare], 3)).toEqual(as); expect(await sortFiles(both, [two, bare])).toEqual(as); });
  test('another recording is still refused', async () => { expect(await sortFiles([file('Instrumental.wav', AGAIN)], [bare], 3)).toMatch(/not from version 3/); });
});
describe('what cannot be used is explained', () => {
  const say = async (files: Given[], versions = [one], only?: number) => { const r = await sortFiles(files, versions, only); expect(typeof r).toBe('string'); return r as string; };
  test('another recording of the song', async () => { expect(await say([file('Instrumental.wav', AGAIN)], [one], 1)).toMatch(/Instrumental\.wav is not from version 1/); expect(await say([file('River.wav', SONG), file('River - Instrumental.wav', AGAIN)], [])).toMatch(/River - Instrumental\.wav.*River\.wav.*not.*same recording/); });
  test('a file that still has the singer', async () => { expect(await say([file('Instrumental.wav', SONG)], [one], 1)).toMatch(/Instrumental\.wav still has the singer/); expect(await say([file('Instrumental.wav', SONG)])).toMatch(/still has the singer/); expect(await say([file('River.wav', SONG), file('River - Instrumental.wav', SONG)], [])).toMatch(/still has the singer/); });
  test('the singer without the music', async () => { expect(await say([file('Vocals.wav', VOICE)])).toMatch(/Vocals\.wav is only the singer/); expect(await say([file('x.wav', VOICE)], [one], 1)).toMatch(/x\.wav is only the singer/); expect(await say([file('River.wav', SONG), file('Vocals.wav', VOICE)], [])).toMatch(/music alone/); });
  test('the files of several versions at once', async () => { expect(await say([file('Instrumental.wav', BAND), file('Instrumental (1).wav', BAND)])).toMatch(/more than one instrumental/); expect(await say([file('a.wav', SONG), file('b.wav', AGAIN), file('a - Instrumental.wav', BAND)], [])).toMatch(/one version at a time/); });
  test('two files that are not equally long', async () => { expect(await say([file('Instrumental.wav', BAND.slice(0, 30 * COMPARE_RATE)), file('Vocals.wav', VOICE)], [])).toMatch(/not equally long/); });
});
