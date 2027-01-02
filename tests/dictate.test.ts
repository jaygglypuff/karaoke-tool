import { describe, expect, test } from 'vitest';
import type { Timing } from '../src/shared/align.ts';
import { alphabetOf, dictate, layOut, soundOf, type Said } from '../src/shared/dictate.ts';
import { phrase } from './support/singer.ts';
import { toneWriter, voice, type Spoken } from './support/tone-writer.ts';

const texts = (r: Said[]) => r.map((s) => s.text), near = (a: number, b: number) => expect(Math.abs(a - b), `${a} should be ${b}`).toBeLessThan(0.15);

describe('what the writer gets to hear', () => {
  test('the same picture of the sound as in the program it was trained with', () => {
    const x = Float32Array.from({ length: 8 * 16000 }, (_, i) => (i < 80000 ? 0.5 : 0.05) * Math.sin((2 * Math.PI * 440 * i) / 16000) + 0.1 * Math.sin((2 * Math.PI * 3000 * i) / 16000)), s = soundOf(x); expect(s.length).toBe(128 * 3000);
    for (const [band, frame, v] of [[18, 50, 1.4854], [18, 300, 1.4854], [18, 499, 1.4841], [18, 500, 1.3556], [18, 501, 0.9973], [18, 650, 0.9854], [87, 50, 1.0246], [87, 300, 1.0246], [87, 650, 1.0246], [86, 300, 0.7301], [88, 300, 0.9667], [60, 500, 0.2827], [60, 501, -0.2262], [17, 300, 1.3375], [19, 300, 1.2752], [18, 799, 0.984], [18, 800, 0.8352], [18, 801, -0.0954], [18, 802, -0.5146], [87, 800, 0.9139], [100, 1500, -0.5146], [0, 0, 0.913]]) expect(s[band * 3000 + frame], `band ${band}, frame ${frame}`).toBeCloseTo(v, 2);
  });
  test('letters that are spread over two tokens come out whole', () => {
    const a = alphabetOf({ 'Ġca': 0, f: 1, 'Ã': 2, '©': 3, 'Ċ': 4 }, { eos_token_id: 5, decoder_start_token_id: 6, no_timestamps_token_id: 9, lang_to_id: { '<|en|>': 7 }, task_to_id: { transcribe: 8 }, suppress_tokens: [], begin_suppress_tokens: [] });
    expect(a.text([0, 1, 2, 3])).toBe(' café'); expect(a.text([0, 1, 4, 7, 12])).toBe(' caf\n');
  });
});

describe('writing down what is sung', () => {
  test('the words of every phrase, and when they are sung', async () => {
    const seen: number[] = [], w = toneWriter(), r = await dictate(voice(12, [...phrase(2, 'walk with me', 0.6), ...phrase(7, 'until dawn', 0.7)]), w, { onProgress: (p) => seen.push(p) });
    expect(texts(r)).toEqual(['walk with me', 'until dawn']); near(r[0].start, 2); near(r[0].end, 3.74); near(r[1].start, 7); near(r[1].end, 8.34);
    expect(seen.length).toBeGreaterThan(1); expect(seen.at(-1)).toBe(1); expect(seen).toEqual([...seen].sort((a, b) => a - b)); expect(w.kept).toBe(0);
  });
  test('accents and words in which the writer needs two tokens for a letter', async () => { expect(texts(await dictate(voice(4, phrase(1, 'cafe')), toneWriter({ writes: () => ['café', -0.1] })))).toEqual(['café']); });
  test('a long break is not listened to, and the clock stays that of the song', async () => {
    const w = toneWriter(), r = await dictate(voice(110, [...phrase(1, 'walk with me'), ...phrase(100, 'until dawn')]), w);
    expect(w.heard).toEqual(['walk with me until dawn']); expect(texts(r)).toEqual(['walk with me', 'until dawn']); near(r[1].start, 100); near(r[1].end, 100.94);
  });
  test('a phrase does not reach across a long break because its marks are a little off', async () => {
    const x = voice(110, [...phrase(1, 'walk with me'), ...phrase(100, 'until dawn')]), late = await dictate(x, toneWriter({ late: [0, 0.7] })), early = await dictate(x, toneWriter({ late: [-0.7, 0] }));
    expect(texts(late)).toEqual(['walk with me', 'until dawn']); expect(late[0].end).toBeGreaterThan(2.4); expect(late[0].end).toBeLessThan(3.1); expect(early[1].start).toBeGreaterThan(99.4); expect(early[1].start).toBeLessThan(100.1);
  });
  test('a song that is longer than the writer can hear at once is cut between two words', async () => {
    const words = Array.from({ length: 90 }, (_, i) => ['walk', 'with', 'me', 'until', 'dawn', 'my', 'dear'][i % 7]).join(' '), w = toneWriter(), r = await dictate(voice(74, phrase(1, words, 0.8)), w);
    expect(texts(r).join(' ')).toBe(words); expect(w.heard.length).toBeGreaterThanOrEqual(3); expect(w.heard.length).toBeLessThanOrEqual(5); r.forEach((s, i) => { if (i) expect(s.start).toBeGreaterThanOrEqual(r[i - 1].end - 0.01); });
  });
  test('where nobody sings, nothing is written', async () => { const w = toneWriter(); expect(await dictate(new Float32Array(16000 * 20), w)).toEqual([]); expect(w.heard).toEqual([]); });
});

describe('songs in two languages', () => {
  const tagalog = (t: string) => /ang|ikaw/.test(t), right = (t: string): Spoken => (tagalog(t) ? 'tl' : 'en'), writes = (t: string, l: Spoken): [string, number] => (l === right(t) ? [t, -0.2] : ['zzz', -1.6]);
  const english = Array.from({ length: 56 }, (_, i) => ['walk', 'with', 'me'][i % 3]).join(' '), filipino = Array.from({ length: 56 }, (_, i) => ['ikaw', 'ang', 'bukas'][i % 3]).join(' ');
  test('each passage is written in the language it is sung in', async () => {
    const w = toneWriter({ writes, languages: (t) => (tagalog(t) ? { tl: 0.95, en: 0.04 } : { en: 0.95, tl: 0.04 }) }), r = await dictate(voice(62, [...phrase(1, english), ...phrase(32, filipino)]), w);
    const all = texts(r).join(' '); expect(all).toContain('walk with me walk'); expect(all).toContain('ikaw ang bukas ikaw'); expect(all).not.toContain('zzz');
  });
  test('where it is not sure, it is written in both, and the likelier text counts', async () => {
    const w = toneWriter({ writes, languages: () => ({ en: 0.6, tl: 0.35 }) }); expect(texts(await dictate(voice(5, phrase(1, 'ikaw ang bukas')), w))).toEqual(['ikaw ang bukas']); expect([...w.told].sort()).toEqual(['en', 'tl']);
  });
  test('a language that hardly occurs in the song is a mistake, and is not used', async () => {
    const short = 'my dear until dawn', w = toneWriter({ languages: (t) => (t === short ? { ja: 0.6, en: 0.3 } : { en: 0.97 }) }), r = await dictate(voice(53, [...phrase(1, english).slice(0, 38), ...phrase(22, english).slice(0, 52), ...phrase(50, short)]), w);
    expect(w.heard).toContain(short); expect(w.told).not.toContain('ja'); expect(texts(r).at(-1)).toBe(short);
  });
});

describe('when the writer loses its way', () => {
  const words = 'walk with me until dawn my dear and then we dance until the night is over';
  test('a passage in which it goes round in circles is read again in two halves', async () => { const w = toneWriter({ lost: (t) => t.split(' ').length > 9 }); expect(texts(await dictate(voice(13, phrase(1, words, 0.7)), w)).join(' ')).toBe(words); expect(w.kept).toBe(0); });
  test('so is one of which it is not sure, but only if that is better', async () => {
    const poor = (t: string): [string, number] => (t.split(' ').length > 9 ? ['zzz', -2.4] : [t, -0.2]); expect(texts(await dictate(voice(13, phrase(1, words, 0.7)), toneWriter({ writes: poor }))).join(' ')).toBe(words);
    const worse = (t: string): [string, number] => (t.split(' ').length > 9 ? [t, -1] : ['zzz', -2.4]); expect(texts(await dictate(voice(13, phrase(1, words, 0.7)), toneWriter({ writes: worse })))).toEqual([words]);
  });
  test('what it cannot read even then is left out instead of invented', async () => { expect(await dictate(voice(13, phrase(1, words, 0.7)), toneWriter({ lost: () => true }))).toEqual([]); });
  test('humming is not written down as words, unless it is sure of them', async () => {
    const x = voice(6, phrase(1, 'mnm mnm mnm')); expect(await dictate(x, toneWriter({ silent: () => 0.9, writes: () => ['thank you', -2] }))).toEqual([]); expect(texts(await dictate(x, toneWriter({ silent: () => 0.9, writes: () => ['mnm', -0.3] })))).toEqual(['mnm']);
  });
});

describe('from what was written to lines of lyrics', () => {
  /** Phrases as the writer gives them: text, start, and seconds per word; `|` is half a second of silence. */
  const sung = (...p: [text: string, from: number, each?: number][]): [Said[], Timing] => { const lines = p.map(([text, from, each = 0.3]) => { let t = from; const words = text.split(' ').flatMap((w) => { if (w === '|') { t += 0.5; return []; } const a = t; t += each; return [{ text: w, start: a, end: t }]; }); return { start: from, end: t, words, confidence: 0.9 }; }); return [lines.map((l) => ({ text: l.words.map((w) => w.text).join(' '), start: l.start, end: l.end })), { lines, unsung: [], unknown: [] }]; };
  test('a line ends where the singer pauses', () => { expect(layOut(...sung(['walk with me until the morning | stay with me until the night', 10]))).toBe('Walk with me until the morning\nStay with me until the night'); });
  test('without a pause it ends where the writer begins a new phrase', () => { expect(layOut(...sung(['Walk with me until the morning', 10], ['Stay with me until the night', 11.8]))).toBe('Walk with me until the morning\nStay with me until the night'); });
  test('no line is longer than fits on the screen', () => {
    const words = Array.from({ length: 60 }, (_, i) => ['walk', 'with', 'me', 'until', 'dawn', 'my', 'dear'][i % 7]).join(' '), t = layOut(...sung([words, 5])), lines = t.split('\n'); expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(44); expect(Math.min(...lines.map((l) => l.length))).toBeGreaterThan(14); expect(t.toLowerCase().replace(/\n/g, ' ')).toBe(words);
  });
  test('marks at the end of a line go, questions and calls stay', () => { expect(layOut(...sung(['walk with me until the morning, | will you stay with me tonight? | I will stay with you tonight.', 10]))).toBe('Walk with me until the morning\nWill you stay with me tonight?\nI will stay with you tonight'); });
  test('a longer break parts the verses, and a line never goes across it', () => { expect(layOut(...sung(['walk with me until the morning', 10], ['stay', 15], ['until the night is over, my dear', 20]))).toBe('Walk with me until the morning\n\nStay\n\nUntil the night is over, my dear'); });
  test('what the timer cannot find in the singing was invented, and is left out', () => { const [s, t] = sung(['walk with me until the morning', 10], ['thank you for watching', 14], ['stay with me until the night', 16]); t.lines[1] = null; t.unsung = [1]; expect(layOut(s, t)).toBe('Walk with me until the morning\n\nStay with me until the night'); });
  test('if the timer finds hardly any line, it is the timer that is wrong', () => { const [s, t] = sung(['walk with me until the morning', 10], ['until the dawn is over us', 12.5], ['stay with me until the night', 15]); t.lines[0] = t.lines[1] = null; t.unsung = [0, 1]; expect(layOut(s, t).split('\n')).toEqual(['Walk with me until the morning', 'Until the dawn is over us', 'Stay with me until the night']); });
  test('lines in letters the timer does not know keep the times of the writer', () => { const [s, t] = sung(['walk with me until the morning', 10], ['ᜀᜅ᜔ ᜊᜌᜈ᜔ ᜃᜓ ᜀᜌ᜔ ᜋᜄᜈ᜔ᜇ', 12.5]); t.lines[1] = null; t.unknown = [1]; expect(layOut(s, t)).toBe('Walk with me until the morning\nᜀᜅ᜔ ᜊᜌᜈ᜔ ᜃᜓ ᜀᜌ᜔ ᜋᜄᜈ᜔ᜇ'); });
  test('a language without spaces gets none, and shorter lines', () => {
    const text = '月の光の中で君を待っている夜が明けるまでここにいる朝が来ても離れない', words = [...text].map((c, i) => ({ text: c, start: 10 + i * 0.2, end: 10.2 + i * 0.2 })), lines = layOut([{ text, start: 10, end: 17 }], { lines: [{ start: 10, end: 17, words, confidence: 0.9 }], unsung: [], unknown: [] }).split('\n'); expect(lines.join('')).toBe(text); expect(lines.length).toBeGreaterThan(1); expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(22);
  });
  test('nothing written gives no lines', () => { expect(layOut([], { lines: [], unsung: [], unknown: [] })).toBe(''); });
});
