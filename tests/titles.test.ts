/** The title screen, the markers and the names of parts, as they are drawn. */
import { createCanvas } from '@napi-rs/canvas';
import { beforeAll, describe, expect, test } from 'vitest';
import { defaultDesign, fullDesign, TEMPLATES, withPatch, type Design } from '../src/shared/design.ts';
import { DesignSchema } from '../src/shared/schema.ts';
import { KaraokeRenderer, type Show } from '../src/shared/karaoke.ts';
import { loadFonts } from '../src/server/services/fonts.ts';
import type { Line } from '../src/shared/types.ts';

const W = 640, H = 360, plain = withPatch(TEMPLATES[0].doc, { background: { kind: 'color', colors: ['#000000', '#000000', '#000000'] }, type: { color: '#ffffff', sungColor: '#ff0000', shadow: 0 }, fades: { videoIn: 0, videoOut: 0 } }); beforeAll(() => { loadFonts(); });
const line = (text: string, start: number, end: number, o: Partial<Line> = {}): Line => ({ id: text, text, start, end, words: o.cue ? [] : [{ text, start, end }], origin: 'voice', confidence: 1, ...o }), cue = (text: string, start: number, end: number) => line(text, start, end, { cue: true });
const show = (d: Parameters<typeof withPatch>[1], lines: Line[] = [line('Hello', 20, 22)], o: Partial<Show> = {}): Show => ({ design: withPatch(plain, d), lines, duration: 60, title: 'Silver Rivers', artist: 'The Lanterns', energy: [], chords: [], beats: [], ...o });
type Box = [x0: number, y0: number, x1: number, y1: number];
function look(s: Show, t: number) {
  const c = createCanvas(W, H); new KaraokeRenderer(s, (a, b) => createCanvas(Math.max(1, a), Math.max(1, b)) as never, {}, [W, H]).draw(c.getContext('2d') as never, t); const d = c.data();
  const count = (is: (r: number, g: number, b: number) => boolean, [x0, y0, x1, y1]: Box = [0, 0, W, H]) => { let n = 0; for (let y = Math.round(y0); y < y1; y++) for (let x = Math.round(x0); x < x1; x++) { const i = (y * W + x) * 4; if (is(d[i], d[i + 1], d[i + 2])) n++; } return n; };
  const rows = (is: (r: number, g: number, b: number) => boolean) => { const ys: number[] = []; for (let y = 0; y < H; y++) if (count(is, [0, y, W, y + 1])) ys.push(y); return [ys[0] ?? -1, ys.at(-1) ?? -1]; };
  return { ink: (b?: Box) => count((r, g, x) => r + g + x > 200, b), white: (b?: Box) => count((r, g, x) => r > 150 && g > 150 && x > 150, b), red: (b?: Box) => count((r, g) => r > 150 && g < 90, b), blue: (b?: Box) => count((r, g, x) => x > 150 && r < 90 && g < 90, b), rows, whiteRows: () => rows((r, g, x) => r > 150 && g > 150 && x > 150), edge: () => count((r, g, x) => r + g + x > 200, [0, 0, 8, H]) + count((r, g, x) => r + g + x > 200, [W - 8, 0, W, H]), data: d };
}

describe('the title screen', () => {
  test('it shows the song and the singer until something else is written, and nothing where the text was emptied', () => {
    const auto = look(show({}), 2); expect(auto.white()).toBeGreaterThan(300); expect(auto.red()).toBeGreaterThan(100);
    const same = look(show({ intro: { title: 'Silver Rivers', subtitle: 'The Lanterns' } }), 2); expect(Buffer.compare(Buffer.from(auto.data), Buffer.from(same.data))).toBe(0);
    const own = look(show({ intro: { title: 'Mga Ilog', subtitle: null } }), 2); expect(Buffer.compare(Buffer.from(auto.data), Buffer.from(own.data))).not.toBe(0);
    const bare = look(show({ intro: { title: 'Silver Rivers', subtitle: '' } }), 2); expect(bare.red()).toBe(0); expect(bare.white()).toBeGreaterThan(300); expect(look(show({ intro: { title: '', subtitle: '' } }), 2).ink()).toBe(0);
  });
  test('its size, height and colours can be changed', () => {
    const size = (s: number) => { const [a, b] = look(show({ intro: { size: s, subtitle: '' } }), 2).whiteRows(); return b - a; }; expect(size(160)).toBeGreaterThan(size(80) * 1.6);
    const at = (y: number) => look(show({ intro: { y, subtitle: '' } }), 2).whiteRows()[0]; expect(at(0.75) - at(0.25)).toBeGreaterThan(H * 0.45); expect(at(0.75) - at(0.25)).toBeLessThan(H * 0.55);
    const c = look(show({ intro: { color: '#0000ff', subtitleColor: '#ffffff' } }), 2); expect(c.blue()).toBeGreaterThan(300); expect(c.white()).toBeGreaterThan(100); expect(c.red()).toBe(0);
  });
  test('small lines stand under the singer: what is written, or else who wrote the song', () => {
    const low: Box = [0, H * 0.6, W, H], none = look(show({}), 2), own = look(show({ intro: { small: 'Karaoke version\nSung by nobody' } }), 2), auto = look(show({}, undefined, { credit: 'Words and music by A. Writer' }), 2), off = look(show({ intro: { small: '' } }, undefined, { credit: 'Words and music by A. Writer' }), 2);
    expect(none.ink(low)).toBe(0); expect(own.ink(low)).toBeGreaterThan(200); expect(auto.ink(low)).toBeGreaterThan(100); expect(off.ink(low)).toBe(0);
  });
  test('a long title goes on two lines instead of getting tiny, and never leaves the picture', () => {
    const long = 'The Very Long Evening When All the Rivers Came Home Again (Tagalog Version)', two = look(show({ intro: { title: long, subtitle: '' } }), 2), [a, b] = two.whiteRows(); expect(b - a).toBeGreaterThan(H * 0.14); expect(two.edge()).toBe(0);
    const word = look(show({ intro: { title: 'Donaudampfschifffahrtsgesellschaftskapitaen', subtitle: '', size: 200 } }), 2); expect(word.edge()).toBe(0); expect(word.white()).toBeGreaterThan(100);
  });
  test('the closing card has room for a second text', () => { const s = (small: string) => look(show({ outro: { enabled: true, text: 'Thank you', small } }), 62.5); expect(s('Made by me').red() + s('Made by me').ink()).toBeGreaterThan(s('').ink()); });
  test('designs from before these settings still open, and keep following the song', () => {
    const old = structuredClone(plain) as any; old.intro = { mode: 'overlay', seconds: 5, title: '', subtitle: 'Me' }; old.outro = { enabled: false, seconds: 4, text: 'Bye' }; delete old.parts;
    expect(fullDesign(old)).toMatchObject({ intro: { title: null, subtitle: 'Me', small: null, mode: 'overlay' }, outro: { text: 'Bye', small: '' }, parts: 'breaks' }); expect(DesignSchema.parse(old).intro.title).toBeNull(); expect(DesignSchema.parse(fullDesign(old))).toEqual(fullDesign(old)); expect(fullDesign({ ...defaultDesign, intro: { ...defaultDesign.intro, title: '' } }).intro.title).toBe(''); // emptied on purpose, now that it can be
    for (const t of TEMPLATES) expect(DesignSchema.parse(t.doc)).toEqual(t.doc);
  });
});

describe('markers in the picture', () => {
  const lines = [line('One', 4, 6), cue('Interlude', 6, 26), line('Two', 26, 28)], low: Box = [0, H * 0.5, W, H];
  test('a break shows its name, and a bar that fills until the singing goes on', () => {
    const at = (t: number, d: Parameters<typeof withPatch>[1] = { intro: { mode: 'none' } }) => look(show(d, lines), t); expect(at(12).white()).toBeGreaterThan(150); const [a, b, c] = [8, 15, 22].map((t) => at(t).red(low)); expect(b).toBeGreaterThan(a * 1.5); expect(c).toBeGreaterThan(b * 1.2);
    expect(at(25).white()).toBeGreaterThan(50); expect(at(12, { intro: { mode: 'none' }, parts: 'none' }).ink()).toBe(0);
  });
  test('scrolling lyrics show it too', () => { const s = (t: number, parts: Design['parts'] = 'breaks') => look(show({ intro: { mode: 'none' }, layout: 'scroll', parts }, lines), t); expect(s(22).red(low)).toBeGreaterThan(s(8).red(low)); expect(s(12).white()).toBeGreaterThan(150); expect(s(12, 'none').white()).not.toBe(s(12).white()); });
  test('a marker at the start waits for the title to go', () => {
    const s = (d: Parameters<typeof withPatch>[1]) => show(d, [cue('Intro', 0, 20), line('One', 20, 22)]), title = look(s({ intro: { seconds: 5 } }), 2.5), without = look(show({ intro: { seconds: 5 } }, [line('One', 20, 22)]), 2.5); expect(Buffer.compare(Buffer.from(title.data), Buffer.from(without.data))).toBe(0); expect(look(s({ intro: { seconds: 5 } }), 9).white()).toBeGreaterThan(50);
    expect(look(show({ intro: { seconds: 5 } }, [cue('Intro', 0, 5.5), line('One', 5.5, 7)]), 2).red()).toBeGreaterThan(100); // no room left for it: only the title
  });
  test('names of sung parts stand above their first lines when asked for', () => {
    const own = [line('One', 4, 6, { section: 'Verse 1' }), line('Two', 6, 8, { section: 'Verse 1' }), line('Three', 8, 10, { section: 'Verse 1' }), line('Four', 10, 12, { section: 'Verse 1' })], s = (parts: Design['parts'], t: number) => look(show({ intro: { mode: 'none' }, parts }, own), t); expect(s('all', 5).red()).toBeGreaterThan(s('breaks', 5).red() + 60); expect(s('all', 11).red()).toBe(s('breaks', 11).red()); // only where the part begins
  });
});
