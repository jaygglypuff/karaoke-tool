/** Names for the parts without singing: read from the lyrics, found in long breaks, drawn, exported, and kept when the words are timed again. */
import { describe, expect, test } from 'vitest';
import { keepCues, placeCues, readLyrics, parseLyrics, soundsLikeBreak, timingProblems, toLrc, toSrt, sungWords, withParts } from '../src/shared/lyrics.ts';
import { paginate } from '../src/shared/karaoke.ts';
import { timeOnVoice } from '../src/shared/align.ts';
import { readId3 } from '../src/shared/id3.ts';
import type { Line } from '../src/shared/types.ts';
import { phrase, sing } from './support/singer.ts';

const line = (text: string, start: number, end: number, o: Partial<Line> = {}): Line => ({ id: text, text, start, end, words: [{ text, start, end }], origin: 'voice', confidence: 1, ...o });
const names = (ls: Line[]) => ls.map((l) => (l.cue ? `[${l.text}]` : l.text));

describe('markers in the lyrics', () => {
  test('a tag without words under it is a part without singing', () => {
    const r = readLyrics('[Intro]\n\n[Verse 1]\nOne\nTwo\n[Guitar Solo]\n[Chorus]\nThree\n[Outro]');
    expect(r.lines.map((l) => [l.section, l.text])).toEqual([['Verse 1', 'One'], ['Verse 1', 'Two'], ['Chorus', 'Three']]); expect(r.cues).toEqual([{ text: 'Intro', at: 0 }, { text: 'Guitar Solo', at: 2 }, { text: 'Outro', at: 3 }]); expect(parseLyrics('[Interlude]\nOne')).toHaveLength(1);
  });
  test('a sung part with nothing under it is not a break', () => expect(readLyrics('[Verse 1]\nOne\n[Chorus]\n[Verse 2]\nTwo\n[Chorus x2]').cues).toEqual([]));
  test('"Interlude" on a line of its own works without brackets, and words that are sung stay words', () => {
    const r = readLyrics('One\nInterlude\nTwo\n(Instrumental)\nThree\n- Guitar solo -\nFour\nBreak the silence\nMusic'); expect(r.cues.map((c) => [c.text, c.at])).toEqual([['Interlude', 1], ['Instrumental', 2], ['Guitar solo', 3]]); expect(r.lines.map((l) => l.text)).toEqual(['One', 'Two', 'Three', 'Four', 'Break the silence', 'Music']);
    expect(['Intro', 'instrumental break', 'Sax Solo', 'OUTRO'].every(soundsLikeBreak)).toBe(true); expect(['Verse 1', 'Chorus', 'Hello'].some(soundsLikeBreak)).toBe(false);
  });
  test('a tag with a time keeps it', () => expect(readLyrics('[00:10.00]One\n[00:20.50][Interlude]\n[00:30.00]Two').cues).toEqual([{ text: 'Interlude', at: 1, start: 20.5 }]));
});

describe('markers in the timing', () => {
  const sung = [line('One', 12, 14), line('Two', 14, 16), line('Three', 30, 33), line('Four', 34, 36)];
  test('a marker fills its break', () => {
    const r = placeCues(sung, [{ text: 'Guitar Solo', at: 2 }], 40); expect(names(r)).toEqual(['[Intro]', 'One', 'Two', '[Guitar Solo]', 'Three', 'Four']); const c = r[3]; expect(c).toMatchObject({ cue: true, start: 16, end: 30, words: [] });
  });
  test('long breaks get a name by themselves, short ones do not, and nobody calls singing an instrumental', () => {
    expect(names(placeCues(sung, [], 60))).toEqual(['[Intro]', 'One', 'Two', '[Instrumental]', 'Three', 'Four']); expect(names(placeCues([line('One', 5, 7), line('Two', 12, 14)], [], 20))).toEqual(['One', 'Two']); expect(names(placeCues(sung, [], 60, () => true))).toEqual(['One', 'Two', 'Three', 'Four']);
  });
  test('two markers share a break, and one with a time of its own starts there', () => {
    const r = placeCues(sung, [{ text: 'Solo', at: 2 }, { text: 'Interlude', at: 2 }], 40).filter((l) => l.cue && l.start! > 10); expect(r.map((l) => [l.text, l.start, l.end])).toEqual([['Solo', 16, 23], ['Interlude', 23, 30]]);
    expect(placeCues(sung, [{ text: 'Solo', at: 2, start: 20 }], 40).find((l) => l.text === 'Solo')).toMatchObject({ start: 20, end: 30 });
  });
  test('what was added or changed by hand survives a new timing', () => {
    const before = [line('Bridge over here', 1, 4, { cue: true, origin: 'manual', words: [] }), ...sung.slice(0, 2), line('Dance break', 17, 28, { cue: true, origin: 'manual', words: [] }), ...sung.slice(2)], r = keepCues(before, placeCues(sung, [], 40)); expect(names(r)).toEqual(['[Bridge over here]', 'One', 'Two', '[Dance break]', 'Three', 'Four']); expect(r[3]).toMatchObject({ start: 17, end: 28 });
    expect(names(keepCues(placeCues(sung, [], 40), sung))).toEqual(['One', 'Two', 'Three', 'Four']); // automatic ones are made anew, not kept
  });
  test('a marker without words is no problem, and it is exported like one', () => {
    const r = placeCues(sung, [{ text: 'Solo', at: 2 }], 40); expect(timingProblems(r, 40)).toEqual([]); expect(toLrc(r)).toContain('[00:16.00][Solo]\n'); expect(toLrc(r, {}, true)).toContain('[00:16.00][Solo]\n'); expect(toSrt(r)).toContain('00:00:16,000 --> 00:00:30,000\n[Solo]\n');
    const again = readLyrics(toLrc(r)); expect(again.cues.map((c) => c.text)).toEqual(['Intro', 'Solo']); expect(again.lines).toHaveLength(4);
  });
  test('a marker has a screen to itself and never covers words', () => {
    const r = placeCues(sung, [{ text: 'Solo', at: 2 }], 40), p = paginate(r, 3, 2), solo = p.find((x) => x.lines[0].text === 'Solo')!; expect(solo.lines).toHaveLength(1); const i = p.indexOf(solo); expect(solo.from).toBeGreaterThanOrEqual(p[i - 1].until); expect(solo.until).toBeLessThanOrEqual(p[i + 1].from + 0.001); expect(p[i + 1].from).toBeCloseTo(28, 1); expect(p[i + 1].gapBefore).toBeGreaterThan(5);
    expect(p.find((x) => x.lines[0].text === 'One')!.lines.map((l) => l.text)).toEqual(['One', 'Two']);
  });
});

describe('from the singer to the timing of a whole song', () => {
  test('lines, sections, breaks and what is not sung', () => {
    const h = sing(50, [...phrase(12, 'silver rivers running'), ...phrase(15, 'golden mornings calling'), ...phrase(34, 'hollow lanterns burning')]), r = timeOnVoice(h, '[Verse 1]\nSilver rivers running\nGolden mornings calling\n[Interlude]\n[Verse 2]\nWhy fly by my high sky\nHollow lanterns burning', 50);
    expect(names(r.lines)).toEqual(['[Intro]', 'Silver rivers running', 'Golden mornings calling', '[Interlude]', 'Hollow lanterns burning']); expect(r.unsung).toEqual(['Why fly by my high sky']); expect(r.lines[1]).toMatchObject({ section: 'Verse 1', origin: 'voice' }); expect(r.lines[4].section).toBe('Verse 2'); expect(r.confidence).toBeGreaterThan(0.8); expect(r.lines[3].start).toBeCloseTo(16.44, 1); expect(new Set(r.lines.map((l) => l.id)).size).toBe(5);
  });
  test('letters nobody here knows are placed on the singing, between the lines that are known, and marked', () => {
    const h = sing(30, [...phrase(3, 'silver rivers running'), ...phrase(20, 'golden mornings calling')], { noise: [[9, 11], [13, 15]] }), r = timeOnVoice(h, 'Silver rivers running\n你好吗\n我很好\nGolden mornings calling', 30).lines.filter((l) => !l.cue); expect(r).toHaveLength(4); expect(r[1].start).toBeCloseTo(9, 0); expect(r[2].start).toBeCloseTo(13, 0); expect(r[1].confidence).toBeLessThan(0.5); expect(r[1].words.length).toBe(3);
  });
  test('when almost nothing is recognized, every line still gets a place on the singing, to be checked', () => {
    const h = sing(30, [], { noise: [[3, 6], [8, 11], [14, 17]] }), r = timeOnVoice(h, 'Silver rivers running\nGolden mornings calling\nHollow lanterns burning', 30), s = r.lines.filter((l) => !l.cue); expect(s.map((l) => Math.round(l.start!))).toEqual([3, 8, 14]); expect(s.every((l) => l.confidence < 0.5)).toBe(true); expect(r.unsung).toEqual([]); expect(r.confidence).toBeLessThan(0.5);
  });
});

describe('words that come with the music', () => {
  test('stage directions and odd tags go, plain section tags stay', () => {
    expect(sungWords('[Verse 1: female]\nOne [whispered] two\n[Applause]\n[Guitar Solo]\n(ooh)\n[Chorus]\n[00:10.00]Three\n\n\n[end]')).toBe('[Verse 1]\nOne two\n\n[Guitar Solo]\n(ooh)\n\n[Chorus]\nThree');
  });
  test('the names of the parts go between the lines', () => {
    expect(withParts('One\nTwo\nThree', [{ name: 'Verse 1', line: 1 }, { name: 'Interlude', line: 3 }, { name: 'Chorus', line: 3 }, { name: 'Outro', line: 4 }])).toBe('[Verse 1]\nOne\nTwo\n\n[Interlude]\n\n[Chorus]\nThree\n\n[Outro]'); expect(withParts('One\nTwo', [])).toBe('One\nTwo'); expect(withParts('[Verse 1]\nOne', [{ name: 'Chorus', line: 1 }])).toBe('[Verse 1]\nOne'); // tags that are there already win
  });
  const frame = (id: string, body: number[], v4 = false) => { const n = body.length, size = v4 ? [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127] : [n >> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]; return [...Buffer.from(id, 'latin1'), ...size, 0, 0, ...body]; };
  const tag = (v: 3 | 4, frames: number[]) => { const n = frames.length + 20; return Uint8Array.from([...Buffer.from('ID3'), v, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127, ...frames, ...new Array(20).fill(0), 0xff, 0xfb, 0x90, 0]); }, utf16 = (s: string) => [0xff, 0xfe, ...Buffer.from(s, 'utf16le')], latin = (s: string) => [...Buffer.from(s, 'latin1')], utf8 = (s: string) => [...Buffer.from(s, 'utf8')];
  test('the words in an MP3 are read, in every way they can be written', () => {
    expect(readId3(tag(3, [...frame('TIT2', [1, ...utf16('Ang Wakas')]), ...frame('COMM', [0, ...latin('eng'), 0, ...latin('Made with ACE Music; created=2027-01-01; id=so_0123abc')]), ...frame('USLT', [1, ...latin('eng'), ...utf16(''), 0, 0, ...utf16('Ñandú\nDalawa')])]))).toEqual({ title: 'Ang Wakas', comment: 'Made with ACE Music; created=2027-01-01; id=so_0123abc', lyrics: 'Ñandú\nDalawa', aceId: 'so_0123abc' });
    expect(readId3(tag(4, [...frame('APIC', new Array(300).fill(7), true), ...frame('USLT', [3, ...latin('eng'), 0, ...utf8('Ñandú\r\nDalawa')], true)])).lyrics).toBe('Ñandú\nDalawa');
  });
  test('a file without a tag, or with a broken one, has no words', () => { expect(readId3(Uint8Array.from([0xff, 0xfb, 1, 2]))).toEqual({}); expect(readId3(tag(3, frame('USLT', [9])).slice(0, 18))).toEqual({}); expect(readId3(Uint8Array.from([...Buffer.from('ID3'), 3, 0, 0, 127, 127, 127, 127, ...Buffer.from('USLT'), 127, 255, 255, 255]))).toEqual({}); });
});
