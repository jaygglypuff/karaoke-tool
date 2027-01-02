import { expect, test } from 'vitest';
import { nextStep, type Snapshot } from '../src/shared/next-step.ts';
import { clearWinner, parseVideoTitle, rank } from '../src/server/services/discovery.ts';
import { fromLines, fromTable, parseCsv, rightsBasis } from '../src/server/services/bulk.ts';
import { mergeLines, parseLyrics, splitLine, timingProblems, toLrc, toSrt, spreadWords } from '../src/shared/lyrics.ts';
import { TEMPLATES, frameSize } from '../src/shared/design.ts';
import { DesignSchema } from '../src/shared/schema.ts';
import { paginate } from '../src/shared/karaoke.ts';
import { grade, type Measured } from '../src/shared/quality.ts';
import type { Line } from '../src/shared/types.ts';

const base: Snapshot = { paused: false, cancelled: false, auto: false, api: true, song: { confirmed: true, candidates: 0, searched: true }, source: true, sourceUrl: false, rights: true, analyzed: true, detailWanted: false, prompt: true, cover: { status: 'ready', approved: true, qc: 'pass' }, making: false, problem: null, wantsVideo: true, lyrics: true, lyricsReviewed: true, synced: true, syncCurrent: true, render: 'none', liveJob: null, failedJob: null };
const step = (o: Partial<Snapshot>) => nextStep({ ...base, ...o });
test('the next step, in order', () => {
  expect(step({ song: { confirmed: false, candidates: 0, searched: false } })).toMatchObject({ enqueue: 'identify' }); expect(step({ song: { confirmed: false, candidates: 3, searched: true } }).status).toBe('awaiting_confirmation');
  expect(step({ rights: false })).toMatchObject({ status: 'awaiting_source' }); expect(step({ source: false, sourceUrl: true, rights: false }).enqueue).toBeUndefined(); expect(step({ cover: null }).status).toBe('awaiting_arrangement'); expect(step({ cover: null, auto: true }).enqueue).toBe('cover');
  const un = { status: 'ready', approved: false }; expect(step({ cover: { ...un, qc: 'pass' } }).status).toBe('awaiting_review'); expect(step({ auto: true, cover: { ...un, qc: 'pass' } }).approve).toBe(true); expect(step({ auto: true, cover: { ...un, qc: 'fail' } }).status).toBe('awaiting_review');
  expect(step({ auto: true, lyricsReviewed: false }).status).toBe('awaiting_lyrics'); expect(step({ syncCurrent: false }).enqueue).toBe('sync'); expect(step({}).status).toBe('ready_to_render'); expect(step({ render: 'done' }).status).toBe('completed'); expect(step({ wantsVideo: false }).status).toBe('completed'); expect(step({ liveJob: 'cover' })).toEqual({ status: 'generating' });
  const claude = { api: false, auto: true, cover: null }; expect(step(claude)).toMatchObject({ status: 'awaiting_cover' }); expect(step(claude).enqueue).toBeUndefined(); expect(step({ ...claude, making: true }).status).toBe('generating'); expect(step({ ...claude, problem: 'No credits' }).note).toBe('No credits'); const broken = { status: 'failed', approved: false, qc: null, error: 'Gone' }; expect(step({ ...claude, cover: broken }).status).toBe('awaiting_cover'); expect(step({ cover: broken })).toEqual({ status: 'failed', note: 'Gone' });
});
test('a version with a singer is taken apart first, and its words are timed before a person reads them', () => {
  expect(step({ cover: { status: 'splitting', approved: false, qc: null } })).toEqual({ status: 'generating', enqueue: 'split' }); expect(step({ liveJob: 'split' })).toEqual({ status: 'generating' });
  const words = { lyricsReviewed: false, auto: true }; expect(step({ ...words, synced: false }).enqueue).toBe('sync'); expect(step(words).status).toBe('awaiting_lyrics');
});
test('a version with a singer may be a little shorter or longer, because its words are timed on it', () => {
  const m: Measured = { duration: 170, expected: 171, errors: 0, integrated: -14, truePeak: -1, flat: 0, gaps: [], endLevel: -60 }, check = (x: Partial<Measured>, id: string) => grade({ ...m, ...x }).checks.find((c) => c.id === id)!;
  expect(check({ sung: true }, 'duration').status).toBe('pass'); for (const duration of [155, 190, 300]) expect(check({ sung: true, duration }, 'duration').status).toBe('warn'); expect(check({ sung: true, duration: 90 }, 'duration').status).toBe('fail'); expect(check({ duration: 300 }, 'duration').status).toBe('fail');
  expect(check({}, 'instrumental').status).toBe('unknown'); expect(check({ words: 0 }, 'instrumental').status).toBe('pass'); expect(check({ words: 3.4 }, 'instrumental')).toMatchObject({ status: 'warn', detail: expect.stringContaining('3 s') }); expect(check({ words: 0.3 }, 'instrumental').detail).toContain('1 s');
  for (const sung of [true, false]) expect(check({ sung }, 'instrumental')).toMatchObject({ status: 'unknown', detail: expect.stringMatching(/listen/i) }); expect(check({ sung: false }, 'instrumental').detail).not.toMatch(/Requested/); // a file that somebody brought was not requested
});
test('versions are told apart and close calls are left to a person', () => {
  const f = (title: string, artist: string, version = 'studio', durationSec = 200) => ({ id: title + artist + durationSec, title, artist, version, durationSec, origin: 'x' });
  const q = { title: 'Blue Hour', artist: 'The Test' }, r = rank(q, [f('Blue Hour (Karaoke Version)', 'Sing Co', 'karaoke or tribute'), f('Blue Hour (Live)', 'The Test', 'live', 260), f('Blue Hour', 'The Test')]); expect(r[0].title).toBe('Blue Hour'); expect(clearWinner(r, q)?.title).toBe('Blue Hour'); expect(clearWinner(r, { title: 'Blue Hour' })).toBeNull(); expect(clearWinner(rank(q, [f('Blue Hour', 'The Test', 'studio', 200), f('Blue Hour', 'The Test', 'studio', 240)]), q)).toBeNull(); expect(rank({ ...q, version: 'live' }, [f('Blue Hour', 'The Test'), f('Blue Hour (Live)', 'The Test', 'live')])[0].version).toBe('live');
  expect(parseVideoTitle('The Test - Blue Hour (Official Music Video) [HD]')).toEqual({ artist: 'The Test', title: 'Blue Hour', version: undefined }); expect(parseVideoTitle('Blue Hour', 'The Test - Topic')).toMatchObject({ title: 'Blue Hour', artist: 'The Test' });
});
test('spreadsheets and pasted lists', () => {
  expect(parseCsv('\uFEFFa;b\r\n"x;1";"say ""hi""\nthere"\r\n\r\n')).toEqual([['a', 'b'], ['x;1', 'say "hi"\nthere']]); const r = fromTable([['Song Title', 'Artist', 'Source URL', 'Rights Confirmation'], ['A', 'B', 'nope', 'public domain'], ['', '', '', '']], null); expect(r[0]).toMatchObject({ title: 'A', basis: 'public_domain', problems: ['The source link is not a web address'] }); expect(r[1].problems).toContain('No song title or link'); expect(() => fromTable([['x'], ['y']], null)).toThrow(/first row/);
  expect(fromLines('Halo by Someone\n- A – B\nhttps://youtu.be/abc', 'owner').map((x) => [x.artist, x.title, x.sourceUrl])).toEqual([['Someone', 'Halo', ''], ['A', 'B', ''], ['', '', 'https://youtu.be/abc']]); expect(fromLines('https://youtu.be/abc', 'owner')[0].notes.join()).toMatch(/only says which song.*audio or video file/); expect(rightsBasis('yes', null)).toBeNull(); expect(rightsBasis('yes', 'owner')).toBe('owner'); expect(rightsBasis('no', 'owner')).toBeNull(); expect(rightsBasis('not sure', 'owner')).toBeNull(); expect(rightsBasis('Licensed', null)).toBe('licensed');
});
const line = (text: string, start: number, end: number): Line => ({ id: text, text, start, end, words: spreadWords(text, start, end), origin: 'manual', confidence: 1 });
test('lyrics: reading, splitting, merging, export', () => {
  expect(parseLyrics('[Verse 1]\nHello there\n\n[Chorus]\nSing').map((l) => [l.section, l.text])).toEqual([['Verse 1', 'Hello there'], ['Chorus', 'Sing']]); expect(parseLyrics('[ti:x]\n[00:10.50]Hello\n[00:12.00]World')[0]).toMatchObject({ text: 'Hello', start: 10.5 });
  const l = line('one two three four', 10, 14), [a, b] = splitLine(l, 2)!; expect(a.text).toBe('one two'); expect(b.end).toBe(14); expect(a.end).toBeLessThanOrEqual(b.start!); expect(mergeLines(a, b).text).toBe('one two three four'); expect(toLrc([l])).toMatch(/\[00:10\.00\]/); expect(toSrt([l])).toContain('00:00:10,000 --> 00:00:14,000'); expect(timingProblems([l, line('later', 12, 20)], 15).length).toBeGreaterThan(0); expect(timingProblems([l], 15)).toEqual([]);
});
test('a screen stays until its last word is sung, and the next is there before it is needed', () => {
  const song = (gap: number, n = 6) => Array.from({ length: n }, (_, i) => line(`l${i}`, 5 + i * (3.5 + gap), 5 + i * (3.5 + gap) + 3.5)), pairs = (gap: number) => { const p = paginate(song(gap), 2, 2); return p.slice(1).map((b, i) => ({ a: p[i], b, end: p[i].lines.at(-1)!.end!, start: b.lines[0].start! })); };
  for (const gap of [0.3, 0.5, 1, 2.1, 2.3, 4]) for (const { a, b, end, start } of pairs(gap)) { expect(a.until - a.fadeOut, `leaves too early with ${gap} s`).toBeGreaterThanOrEqual(end - 1e-6); expect(b.from, `two screens at once with ${gap} s`).toBeGreaterThanOrEqual(a.until - 1e-6); expect(b.from + b.fadeIn, `arrives too late with ${gap} s`).toBeLessThanOrEqual(start + 1e-6); expect(b.from).toBeGreaterThanOrEqual(start - 2 - 1e-6); }
  for (const gap of [0, 0.05, -1]) for (const { a, b, start } of pairs(gap)) { expect(a.until).toBeLessThanOrEqual(start + 1e-6); expect(b.from + b.fadeIn, `hidden too long with ${gap} s`).toBeLessThanOrEqual(start + 0.1 + 1e-6); } // no pause, or voices that overlap: the next words matter more
});
test('every template is a valid design, and pages keep lines together', () => { expect(TEMPLATES.length).toBeGreaterThanOrEqual(10); for (const t of TEMPLATES) expect(DesignSchema.safeParse(t.doc).error, t.name).toBeUndefined(); expect(frameSize('9:16', '4k')).toEqual([2160, 3840]); const ls = Array.from({ length: 5 }, (_, i) => line(`l${i}`, i * 4, i * 4 + 3)); expect(paginate(ls, 2, 1).flatMap((p) => p.lines.map((x: any) => x.text ?? x.line?.text))).toHaveLength(5); });
