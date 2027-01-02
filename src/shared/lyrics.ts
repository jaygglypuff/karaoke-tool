import type { Line, TimingOrigin, Word } from './types.ts';

export const newId = () => Math.random().toString(36).slice(2, 10);

export interface ParsedLine { text: string; section?: string; start?: number; words?: Word[] }

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const secs = (m: string, s: string, f?: string) => +m * 60 + +s + (f ? +f / 10 ** f.length : 0);

/** A part without singing. `at` is the number of sung lines before it. */
export interface Cue { text: string; at: number; start?: number; /** Only shown when there really is a break: "[Intro]" may also stand above sung words. */ soft?: boolean }
const BREAK = '(?:(?:guitar|piano|sax|saxophone|drums?|bass|violin|strings?|flute|trumpet|organ|synth|keyboard|harmonica|long|short|musical|music|instrumental|dance|beat) )?(?:intro|outro|instrumental|interlude|solo|break|drop)(?: \\d+)?', isBreak = new RegExp(`^${BREAK}$`, 'i'), isSung = /^(?:verse|chorus|pre-?\s?chorus|post-?\s?chorus|bridge|hook|refrain|rap|vamp|tag|coro|koro|verso|estribillo)\b/i;
/** The usual names of parts in which nobody sings. */
export const BREAKS = ['Intro', 'Instrumental', 'Interlude', 'Solo', 'Break', 'Outro'];
/** Whether a name is that of a part in which nobody sings. */
export const soundsLikeBreak = (name: string) => isBreak.test(name.trim());
/** "Interlude" on a line of its own, with or without brackets. Words like "Break" alone may just as well be sung, so those need brackets. */
const loneBreak = (line: string): string | null => { const inner = line.replace(/^[\s(*_~♪♫–—-]+|[\s)*_~♪♫–—.:-]+$/g, ''), wrapped = inner !== line.trim(); return soundsLikeBreak(inner) && (wrapped || /^(?:intro|outro|interlude|instrumental)$|\s(?:solo|interlude|break)$/i.test(inner)) ? inner : null; };

/** Plain lyrics with [Section] tags, LRC, or enhanced LRC with <mm:ss.xx> word stamps. Nothing is invented or corrected. A tag with no words under it, or one that names a break, becomes a cue. */
export function readLyrics(body: string): { lines: ParsedLine[]; cues: Cue[] } {
  const out: ParsedLine[] = [], cues: Cue[] = [];
  let section: string | undefined, open: Cue | null = null;
  let offset = 0;
  const close = () => { if (open && !isSung.test(open.text)) cues.push(open); open = null; }, name = (text: string, start?: number) => { close(); const cue: Cue = { text, at: out.length, ...(start === undefined ? {} : { start }) }; if (soundsLikeBreak(text) && !/^(?:intro|outro)$/i.test(text)) { cues.push(cue); section = undefined; } else { open = cue; section = text; } };
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const off = line.match(/^\[offset:\s*([+-]?\d+)\]$/i);
    if (off) { offset = -Number(off[1]) / 1000; continue; }
    if (/^\[(ti|ar|al|au|by|re|ve|length|la):.*\]$/i.test(line)) continue;
    const stamps = [...line.matchAll(STAMP)].filter((m, i, a) => m.index === a.slice(0, i).reduce((n, x) => n + x[0].length, 0));
    const rest = line.slice(stamps.reduce((n, m) => n + m[0].length, 0)).trim(), time = (m: RegExpMatchArray) => Math.max(0, secs(m[1], m[2], m[3]) + offset);
    const tag = rest.match(/^\[([^\]]+)\]$/)?.[1].trim() ?? loneBreak(rest);
    if (tag) { name(tag, stamps[0] && time(stamps[0])); continue; }
    if (!rest) continue;
    const { text, words } = wordStamps(rest, offset);
    if (!text) continue;
    if (open) { if (/^(?:intro|outro)$/i.test((open as Cue).text)) cues.push({ ...(open as Cue), soft: true }); open = null; }
    if (stamps.length) for (const m of stamps) out.push({ text, section, start: time(m), words: stamps.length === 1 ? words : undefined });
    else out.push({ text, section });
  }
  close();
  if (out.length && out.every((l) => l.start !== undefined)) out.sort((a, b) => a.start! - b.start!);
  return { lines: out, cues };
}
export const parseLyrics = (body: string): ParsedLine[] => readLyrics(body).lines;

/** Heard or generated words, without stage directions: only plain section tags stay. */
export function sungWords(text: string): string {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(STAMP, '').trim(), tag = line.match(/^\[([^\]]+)\]$/)?.[1].split(/[:|–—]/)[0].trim();
    if (tag !== undefined) { if (isSung.test(tag) || soundsLikeBreak(tag)) out.push('', `[${tag}]`); continue; }
    const words = line.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim(); if (words) out.push(words);
  }
  return out.join('\n').trim();
}
/** Words as Claude hands them over, some of them as ACE Music read them from a recording. Its remarks on how the music goes, "[tight drum fill]" or the second half of "[Verse 1: breathy vocal]", begin with a small letter and are left out. Everything that somebody has named stays as it is. */
export const withoutRemarks = (text: string): string => text.replace(/\r\n?/g, '\n').split('\n').flatMap((line) => {
  const small = /^\p{Ll}/u, left = line.replace(/\[([^\]]+)\]/g, (all, inner: string) => { const [, name, more] = inner.match(/^([^:|–—]*)[:|–—]?\s*(.*)$/)!; return isSung.test(name.trim()) || soundsLikeBreak(name) ? (small.test(more) ? `[${name.trim()}]` : all) : small.test(inner) && !/^\p{Ll}+:/u.test(inner) ? '' : all; }); // "[offset: 200]" is no remark
  return left === line ? [line] : left.trim() ? [left.replace(/\s+/g, ' ').trim()] : [];
}).join('\n');
/** Puts the names of the parts between lines that came without them. `line` is the first sung line of a part, counted from 1. */
export function withParts(text: string, parts: { name: string; line: number }[]): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean); if (lines.some((l) => /^\[[^\]]+\]$/.test(l))) return text.trim();
  return [...lines, null].flatMap((l, i) => [...parts.filter((p) => (i < lines.length ? p.line === i + 1 : p.line > i)).flatMap((p) => ['', `[${p.name.replace(/[[\]\n]/g, ' ').trim().slice(0, 40)}]`]), ...(l === null ? [] : [l])]).join('\n').trim();
}
/** Gives every named break its place between the lines, and long breaks a name. `voiced` tells whether somebody sings there after all. */
export function placeCues(lines: Line[], cues: Cue[], duration: number, voiced: (from: number, to: number) => boolean = () => false): Line[] {
  const mk = (text: string, start: number, end: number, origin: TimingOrigin): Line => ({ id: newId(), text, start: round(start), end: round(Math.max(end, start + 0.5)), words: [], cue: true, origin, confidence: 1 });
  return Array.from({ length: lines.length + 1 }, (_, i) => {
    const from = i ? lines[i - 1].end! : 0, to = Math.max(from, lines[i]?.start ?? duration), long = to - from, mine = cues.filter((c) => c.at === i && !(c.soft && long < 3)), at = mine.map((c, k) => (c.start === undefined ? from + (long * k) / mine.length : Math.max(from, Math.min(to - 0.5, c.start))));
    const found = mine.length ? mine.map((c, k) => mk(c.text, at[k], at[k + 1] ?? to, 'provided')) : long >= 10 && i < lines.length && !voiced(from, to) ? [mk(i ? 'Instrumental' : 'Intro', from, to, 'estimated')] : [];
    return [...found, ...(lines[i] ? [lines[i]] : [])];
  }).flat();
}
/** New timing, with the markers that were added or changed by hand. */
export function keepCues(before: Line[], now: Line[]): Line[] {
  const mine = before.filter((l) => l.cue && l.origin === 'manual' && l.start !== null); if (!mine.length) return now;
  return [...now.filter((l) => !(l.cue && mine.some((m) => m.start! < l.end! && m.end! > l.start!))), ...mine].sort((a, b) => a.start! - b.start!);
}
function wordStamps(s: string, offset: number): { text: string; words?: Word[] } {
  if (!/<\d+:\d+/.test(s)) return { text: s };
  const parts = [...s.matchAll(/<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>([^<]*)/g)];
  const words: Word[] = [];
  parts.forEach((p, i) => {
    const text = p[4].trim();
    const start = secs(p[1], p[2], p[3]) + offset;
    if (!text) return;
    const n = parts[i + 1];
    words.push({ text, start, end: n ? secs(n[1], n[2], n[3]) + offset : start + 0.5 });
  });
  return { text: words.map((w) => w.text).join(' '), words };
}

/** Rough syllable weight. Works for Latin script; other scripts fall back to character count. */
export function syllables(word: string): number {
  const w = word.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!/[a-z]/.test(w)) return Math.max(1, [...w.replace(/[\p{P}\s]/gu, '')].length);
  const groups = w.replace(/[^a-z]/g, '').replace(/(?<=[^aeiouyl])e$/, '').match(/[aeiouy]+/g);
  return Math.max(1, groups?.length ?? 1);
}
export const lineWeight = (t: string) => splitWords(t).reduce((n, w) => n + syllables(w), 0);

/** Words for highlighting. Languages written without spaces are split by character. */
export function splitWords(text: string): string[] {
  if (/[\u3040-\u30ff\u3400-\u9fff]/.test(text) && !/\s/.test(text.trim())) return [...text.trim()];
  return text.trim().split(/\s+/).filter(Boolean);
}
export const needsSpaces = (text: string) => splitWords(text).length < 2 || /\s/.test(text.trim());

export function spreadWords(text: string, start: number, end: number): Word[] {
  const words = splitWords(text);
  const w = words.map((x) => syllables(x) + 0.35);
  const total = w.reduce((a, b) => a + b, 0) || 1;
  let t = start;
  return words.map((x, i) => { const s = t; t += ((end - start) * w[i]) / total; return { text: x, start: round(s), end: round(t) }; });
}
export const round = (n: number) => Math.round(n * 1000) / 1000;

/** Move or stretch a line and carry its words along proportionally. */
export function retime(l: Line, start: number, end: number): Line {
  start = Math.max(0, start); end = Math.max(start + 0.1, end);
  if (l.cue) return { ...l, start: round(start), end: round(end), words: [], origin: 'manual', confidence: 1 };
  if (l.start === null || l.end === null || !l.words.length) return { ...l, start: round(start), end: round(end), words: spreadWords(l.text, start, end), origin: 'manual', confidence: 1 };
  const k = (end - start) / Math.max(0.001, l.end - l.start), s0 = l.start;
  return { ...l, start: round(start), end: round(end), origin: 'manual', confidence: 1, words: l.words.map((w) => ({ ...w, start: round(start + (w.start - s0) * k), end: round(start + (w.end - s0) * k) })) };
}
/** The same timing for a file that starts a little later, or earlier if `by` is negative. */
export function shift(lines: Line[], by: number, duration: number): Line[] {
  const at = (t: number) => round(Math.max(0, Math.min(duration, t + by))), move = <T extends { start: number | null; end: number | null }>(x: T): T => (x.start === null || x.end === null ? x : { ...x, start: at(x.start), end: at(x.end) });
  return lines.map((l) => ({ ...move(l), words: l.words.map(move) }));
}
/** A part without singing, added by hand. It lasts until something else begins; inside another marker it takes over from there. */
export function addMarker(lines: Line[], text: string, at: number, duration: number): { lines: Line[]; id: string } {
  const sung = lines.find((l) => !l.cue && l.start !== null && l.start <= at && l.end! > at), from = Math.min(sung ? sung.end! : at, duration - 0.5), to = Math.min(duration, ...lines.filter((l) => l.start !== null && l.start > from).map((l) => l.start!)), id = newId();
  return { id, lines: insert(endMarker(lines, from), { id, text, start: round(from), end: round(Math.max(to, from + 0.5)), words: [], cue: true, origin: 'manual', confidence: 1 }) };
}
/** A sung line, added by hand. It gets about as long as singing it takes. */
export function addLine(lines: Line[], text: string, at: number, duration: number): { lines: Line[]; id: string } {
  const from = Math.min(at, duration - 0.5), to = Math.min(duration, ...lines.filter((l) => l.start !== null && l.start > from).map((l) => l.start!)), end = Math.max(from + 0.5, Math.min(to, from + Math.max(1.2, lineWeight(text) * 0.4))), id = newId();
  return { id, lines: insert(endMarker(lines, from), { id, text, start: round(from), end: round(end), words: spreadWords(text, from, end), origin: 'manual', confidence: 1 }) };
}
/** Puts a line where the user tapped. What came before it makes room. */
export function tapLine(lines: Line[], id: string, t: number, duration: number): { lines: Line[]; next: string | null } {
  const k = lines.findIndex((l) => l.id === id), l = lines[k]; if (!l) return { lines, next: null }; const long = Math.max(0.6, (l.end ?? 0) - (l.start ?? 0) || 3), before = lines.slice(0, k).findLastIndex((x) => !x.cue);
  return { next: lines.slice(k + 1).find((x) => !x.cue)?.id ?? null, lines: lines.flatMap((x, i) => {
    if (i === k) return [retime(x, t, Math.min(duration, t + long))]; if (x.start === null || i > k || i < before || x.end! <= t - 0.05) return [x];
    return x.cue ? (x.start > t - 0.5 ? [] : [retime(x, x.start, t)]) : [retime(x, x.start, Math.max(x.start + 0.1, t - 0.05))];
  }) };
}
/** A marker ends where something else begins. One that has hardly begun by then gives way. */
const endMarker = (lines: Line[], at: number) => lines.flatMap((l) => (!l.cue || l.start === null || l.start > at || l.end! <= at ? [l] : l.start > at - 0.5 ? [] : [retime(l, l.start, at)]));
const insert = (lines: Line[], x: Line) => { const i = lines.findIndex((l) => l.start !== null && l.start > x.start!); return i < 0 ? [...lines, x] : [...lines.slice(0, i), x, ...lines.slice(i)]; };
export function splitLine(l: Line, at: number): [Line, Line] | null {
  const words = splitWords(l.text);
  if (at <= 0 || at >= words.length) return null;
  const sep = needsSpaces(l.text) ? ' ' : '';
  const mid = l.words[at]?.start ?? (l.start !== null && l.end !== null ? (l.start + l.end) / 2 : null);
  const mk = (text: string, w: Word[], s: number | null, e: number | null): Line => ({ ...l, id: newId(), text, words: w, start: s, end: e, origin: 'manual', confidence: 1 });
  return [mk(words.slice(0, at).join(sep), l.words.slice(0, at), l.start, mid), mk(words.slice(at).join(sep), l.words.slice(at), mid, l.end)];
}
export function mergeLines(a: Line, b: Line): Line {
  return { ...a, text: `${a.text}${needsSpaces(a.text + b.text) ? ' ' : ''}${b.text}`, words: [...a.words, ...b.words], end: b.end ?? a.end, origin: 'manual', confidence: 1 };
}

const stamp = (t: number, br = '[]') => { const cs = Math.round(t * 100); return `${br[0]}${String(Math.floor(cs / 6000)).padStart(2, '0')}:${String(Math.floor((cs % 6000) / 100)).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}${br[1]}`; };
export function toLrc(lines: Line[], meta: { title?: string; artist?: string } = {}, words = false) {
  const head = [meta.title && `[ti:${meta.title}]`, meta.artist && `[ar:${meta.artist}]`].filter(Boolean);
  return [...head, ...lines.filter((l) => l.start !== null).map((l) => stamp(l.start!) + (l.cue ? `[${l.text}]` : words && l.words.length ? l.words.map((w) => `${stamp(w.start, '<>')}${w.text}`).join(' ') : l.text))].join('\n') + '\n';
}
export function toSrt(lines: Line[]) {
  const t = (s: number) => { const ms = Math.round(s * 1000); return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  return lines.filter((l) => l.start !== null && l.end !== null).map((l, i) => `${i + 1}\n${t(l.start!)} --> ${t(l.end!)}\n${l.cue ? `[${l.text}]` : l.text}\n`).join('\n');
}

/** Problems that would make a karaoke video wrong. */
export function timingProblems(lines: Line[], duration: number): string[] {
  const p: string[] = []; lines = lines.filter((l) => !l.cue);
  const untimed = lines.filter((l) => l.start === null || l.end === null).length;
  if (untimed) p.push(`${untimed} line${untimed > 1 ? 's have' : ' has'} no timing`);
  const timed = lines.filter((l) => l.start !== null && l.end !== null);
  for (let i = 1; i < timed.length; i++) if (timed[i].start! < timed[i - 1].start!) { p.push(`"${timed[i].text}" starts before the line above it`); break; }
  const late = timed.filter((l) => l.end! > duration + 0.25).length;
  if (late) p.push(`${late} line${late > 1 ? 's run' : ' runs'} past the end of the track`);
  return p;
}
