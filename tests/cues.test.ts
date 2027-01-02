/** Names for the parts without singing: read from the lyrics, found in long breaks, drawn, exported, and kept when the words are timed again. */
import { describe, expect, test } from 'vitest';
import { addLine, addMarker, keepCues, placeCues, readLyrics, parseLyrics, retime, shift, soundsLikeBreak, spreadWords, tapLine, timingProblems, toLrc, toSrt, sungWords, withoutRemarks, withParts } from '../src/shared/lyrics.ts';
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

describe('changing the timing by hand', () => {
  const at = (text: string, start: number, end: number, cue = false): Line => ({ id: text, text, start, end, words: cue ? [] : spreadWords(text, start, end), ...(cue ? { cue } : {}), origin: 'voice', confidence: 1 }), look = (ls: Line[]) => ls.map((l) => [l.text, l.start, l.end]);
  const song = [at('One two', 10, 14), at('Three four', 30, 34)];
  test('a marker added in a break fills the rest of it, and one added while somebody sings waits for the line to end', () => {
    const a = addMarker(song, 'Interlude', 16, 60); expect(look(a.lines)).toEqual([['One two', 10, 14], ['Interlude', 16, 30], ['Three four', 30, 34]]); expect(a.lines[1]).toMatchObject({ id: a.id, cue: true, words: [], origin: 'manual' });
    expect(look(addMarker(song, 'Solo', 12, 60).lines)[1]).toEqual(['Solo', 14, 30]); expect(look(addMarker(song, 'Outro', 50, 60).lines).at(-1)).toEqual(['Outro', 50, 60]); expect(look(addMarker(song, 'Outro', 59.9, 60).lines).at(-1)).toEqual(['Outro', 59.5, 60]); expect(look(addMarker([], 'Intro', 0, 60).lines)).toEqual([['Intro', 0, 60]]);
  });
  test('a marker added inside another one takes over from there', () => expect(look(addMarker([...song.slice(0, 1), at('Instrumental', 14, 30, true), song[1]], 'Guitar solo', 22, 60).lines)).toEqual([['One two', 10, 14], ['Instrumental', 14, 22], ['Guitar solo', 22, 30], ['Three four', 30, 34]]));
  test('whatever is added inside a marker ends it there, and takes its place if it has hardly begun', () => {
    const ls = [song[0], at('Instrumental', 14, 30, true), song[1]]; expect(look(addMarker(ls, 'Guitar solo', 14.2, 60).lines)).toEqual([['One two', 10, 14], ['Guitar solo', 14.2, 30], ['Three four', 30, 34]]); expect(look(addMarker(ls, 'Guitar solo', 14, 60).lines)[1]).toEqual(['Guitar solo', 14, 30]);
    expect(look(addLine(ls, 'New', 20, 60).lines)).toEqual([['One two', 10, 14], ['Instrumental', 14, 20], ['New', 20, 21.2], ['Three four', 30, 34]]); expect(look(addLine(ls, 'New', 14.3, 60).lines)).toEqual([['One two', 10, 14], ['New', 14.3, 15.5], ['Three four', 30, 34]]);
  });
  test('a line added by hand gets as long as it needs, but not into the next one', () => {
    const a = addLine(song, 'Somebody sings this', 20, 60), l = a.lines[1]; expect(l).toMatchObject({ id: a.id, text: 'Somebody sings this', start: 20, origin: 'manual' }); expect(l.cue).toBeUndefined(); expect(l.end).toBeGreaterThan(21); expect(l.end).toBeLessThan(25); expect(l.words.map((w) => w.text)).toEqual(['Somebody', 'sings', 'this']); expect(l.words.at(-1)!.end).toBeCloseTo(l.end!, 2);
    expect(addLine(song, 'Somebody sings this', 29, 60).lines[1].end).toBe(30); const open = { ...at('Not placed yet', 0, 1), start: null, end: null }; expect(addLine([song[0], open, song[1]], 'New', 20, 60).lines.map((x) => x.text)).toEqual(['One two', 'Not placed yet', 'New', 'Three four']); // lines without a time stay where they are
  });
  test('moving a marker never gives it words', () => expect(retime(at('Interlude', 14, 30, true), 15, 28)).toMatchObject({ start: 15, end: 28, words: [], cue: true, origin: 'manual' }));
  test('tapping along goes from sung line to sung line, and the marker between them ends there', () => {
    const ls = [song[0], at('Interlude', 14, 30, true), song[1]], a = tapLine(ls, 'Three four', 27, 60); expect(look(a.lines)).toEqual([['One two', 10, 14], ['Interlude', 14, 27], ['Three four', 27, 31]]); expect(a.next).toBeNull(); const b = tapLine(ls, 'One two', 9, 60); expect(b.next).toBe('Three four'); expect(look(b.lines)[0]).toEqual(['One two', 9, 13]);
    expect(look(tapLine(ls, 'Three four', 13, 60).lines)).toEqual([['One two', 10, 12.95], ['Three four', 13, 17]]); // no room is left for the marker
  });
  test('a file that starts a little later takes the whole timing along, and nothing leaves the song', () => {
    const ls = [at('Intro', 0, 10, true), { ...song[0], words: [{ text: 'One', start: 10, end: 11 }, { text: 'two', start: 11, end: 14 }] }, { ...song[1], start: null, end: null, words: [] }, at('Outro', 50, 60, true)], r = shift(ls, 0.06, 60); expect(look(r)).toEqual([['Intro', 0.06, 10.06], ['One two', 10.06, 14.06], ['Three four', null, null], ['Outro', 50.06, 60]]); expect(r[1].words).toEqual([{ text: 'One', start: 10.06, end: 11.06 }, { text: 'two', start: 11.06, end: 14.06 }]); expect(r[1]).toMatchObject({ origin: ls[1].origin, confidence: ls[1].confidence });
    expect(look(shift(ls, -0.5, 60))).toEqual([['Intro', 0, 9.5], ['One two', 9.5, 13.5], ['Three four', null, null], ['Outro', 49.5, 59.5]]); expect(shift(ls, 0, 60)).toEqual(ls);
  });
});

describe('from the singer to the timing of a whole song', () => {
  test('lines, sections, breaks and what is not sung', () => {
    const h = sing(50, [...phrase(12, 'silver rivers running'), ...phrase(15, 'golden mornings calling'), ...phrase(34, 'hollow lanterns burning')]), r = timeOnVoice(h, '[Verse 1]\nSilver rivers running\nGolden mornings calling\n[Interlude]\n[Verse 2]\nWhy fly by my high sky\nHollow lanterns burning', 50);
    expect(names(r.lines)).toEqual(['[Intro]', 'Silver rivers running', 'Golden mornings calling', '[Interlude]', 'Hollow lanterns burning']); expect(r.unsung).toEqual(['Why fly by my high sky']); expect(r.lines[1]).toMatchObject({ section: 'Verse 1', origin: 'voice' }); expect(r.lines[4].section).toBe('Verse 2'); expect(r.confidence).toBeGreaterThan(0.8); expect(r.lines[3].start).toBeCloseTo(16.44, 1); expect(new Set(r.lines.map((l) => l.id)).size).toBe(5);
  });
  test('a cover that sings only the beginning of the words gets those lines, and the rest is named', () => {
    const rest = ['Hollow lanterns burning', 'Why fly by my high sky', 'Distant thunder answers', 'Seven sparrows wander', 'Copper kettles whistle', 'Velvet curtains falling'], h = sing(24, [...phrase(4, 'silver rivers running'), ...phrase(8, 'golden mornings calling')]), r = timeOnVoice(h, ['Silver rivers running', 'Golden mornings calling', ...rest].join('\n'), 24), s = r.lines.filter((l) => !l.cue);
    expect(s.map((l) => l.text)).toEqual(['Silver rivers running', 'Golden mornings calling']); expect(s[0].start).toBeCloseTo(4, 1); expect(s[1].start).toBeCloseTo(8, 1); expect(r.unsung).toEqual(rest); expect(r.confidence).toBeGreaterThan(0.8);
  });
  test('but when most of what is sung fits no line, the words are not the ones of this cover', () => {
    const h = sing(40, phrase(4, 'silver rivers running'), { noise: [[8, 12], [14, 18], [20, 24], [26, 30]] }), r = timeOnVoice(h, 'Silver rivers running\nHollow lanterns burning\nDistant thunder answers\nSeven sparrows wander', 40); expect(r.lines.filter((l) => !l.cue)).toHaveLength(4); expect(r.unsung).toEqual([]); expect(r.confidence).toBeLessThan(0.5);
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
  test('what ACE Music remarks on a recording is left out of its words, and what somebody has named stays', () => {
    const read = "[Intro]\n[bright synthesizer lead over slow drums, bass: warm]\n[Verse 1: breathy, close-mic'd female vocal]\n[steady drum groove enters]\nOne two [bright piano fill] three\n[Instrumental Break: surf-rock guitar and strings]\n[slow, heavy drum fill]\n[Chorus: male]\nFour (ooh)\n[Outro: female]\n[music slowly fades out]";
    expect(withoutRemarks(read)).toBe('[Intro]\n[Verse 1]\nOne two three\n[Instrumental Break]\n[Chorus]\nFour (ooh)\n[Outro]'); expect(readLyrics(withoutRemarks(read)).cues.map((c) => c.text)).toEqual(['Intro', 'Instrumental Break', 'Outro']);
    const mine = '[offset: +200]\n[verse 1]\n[00:01.50]One line\n\n[Solo: Anna]\n[Dance part]\n[interlude]\n[Chorus - everybody]\nAnd [Anna] one more'; expect(withoutRemarks(mine)).toBe(mine);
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
