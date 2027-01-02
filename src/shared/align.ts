/** Finds when each word is sung, from what a speech recognizer makes of the separated singer. The same on a server and in a browser. */
import { lineWeight, newId, placeCues, readLyrics, round, splitWords, spreadWords, syllables } from './lyrics.ts';
import { placeOnPhrases } from './sync.ts';
import type { Line, Word } from './types.ts';

/** How likely each letter is in every frame, with only the columns these lyrics need, and how loud the singer is. */
export interface Heard {
  /** Natural logarithms, `frames` rows of `width`. */ logp: Float32Array; width: number; frames: number; fps: number;
  /** Loudness of the singer per frame, in dB. */ level: Float32Array;
  /** The column of each letter, of "no letter", and of the space between words. */ letters: Record<string, number>; blank: number; gap: number;
}
export interface TimedLine { start: number; end: number; words: Word[]; confidence: number }
export interface Timing {
  /** One per line of text, or null where no time could be found. */ lines: (TimedLine | null)[];
  /** Lines the singer leaves out. */ unsung: number[];
  /** Lines written in letters the recognizer does not know. */ unknown: number[];
}

/** What it costs to skip a letter of a line that is not sung, to sit in the free space between lines, and to spend a silent frame inside a line. */
const SKIP = 5.5, FREE = -1, SILENCE = 0.1, QUIET_DB = 28;

/** The letters of a word as a recognizer knows them. Digits are spoken as words nobody can predict, so they count as unknown. */
export function lettersOf(word: string, known: (c: string) => boolean): string[] {
  const w = word.normalize('NFKC').toLowerCase().replace(/[’‘`´]/g, "'").replace(/[^\p{L}\p{M}'-]/gu, '').replace(/^['-]+|['-]+$/g, '');
  return [...w].flatMap((c) => (known(c) ? [c] : [...c.normalize('NFD').replace(/\p{M}/gu, '')].filter(known)));
}
/** Which columns of the recognizer's answer these lines need: "no letter" first, then the space, then every letter that occurs. */
export function columnsFor(texts: string[], vocab: Record<string, number>, blank: number, gap: number): { ids: number[]; letters: Record<string, number> } {
  const ids = [blank, gap], letters: Record<string, number> = {}, known = (c: string) => vocab[c] !== undefined && vocab[c] !== blank && vocab[c] !== gap;
  for (const t of texts) for (const w of splitWords(t)) for (const c of lettersOf(w, known)) if (letters[c] === undefined) { letters[c] = ids.length; ids.push(vocab[c]); }
  return { ids, letters };
}
/** Frames in which the singer is not heard. */
export function quietFrames(level: Float32Array): Uint8Array {
  const top = Float32Array.from(level).sort()[Math.floor((level.length - 1) * 0.95)] ?? 0;
  return Uint8Array.from(level, (v) => (v < top - QUIET_DB ? 1 : 0));
}

/** A speech recognizer: raw scores per 20 ms frame for everything in its vocabulary, from 16 kHz mono sound. */
export interface Recognizer { run(x: Float32Array): Promise<{ data: Float32Array; width: number }>; vocab: Record<string, number>; blank: number; gap: number; /** Wants every piece at the same loudness. */ scale: boolean }
export const LISTEN_RATE = 16000;
/** Samples in a frame of 20 ms. */
export const FRAME = 320;
const WINDOW = 10 * LISTEN_RATE, CONTEXT = 2 * LISTEN_RATE;
/** How loud a voice is in every frame, in dB. */
export const loudness = (x: Float32Array) => Float32Array.from({ length: Math.ceil(x.length / FRAME) }, (_, t) => { const a = Math.max(0, (t - 1) * FRAME), b = Math.min(x.length, (t + 2) * FRAME); let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return 20 * Math.log10(Math.sqrt(s / Math.max(1, b - a)) + 1e-6); });
/** Listens to the singer in pieces of ten seconds, each with a little of what comes before and after. `spoken` counts the frames in which a letter is heard. */
export async function listen(x: Float32Array, r: Recognizer, texts: string[], o: { signal?: AbortSignal; onProgress?: (p: number) => void } = {}): Promise<Heard & { spoken: number }> {
  const { ids, letters } = columnsFor(texts, r.vocab, r.blank, r.gap), width = ids.length, frames = Math.ceil(x.length / FRAME), logp = new Float32Array(frames * width).fill(-20); let spoken = 0; for (let t = 0; t < frames; t++) logp[t * width] = 0;
  for (let a = 0; a < x.length; a += WINDOW) {
    o.signal?.throwIfAborted(); const b = Math.min(x.length, a + WINDOW), lo = Math.max(0, a - CONTEXT), hi = Math.min(x.length, b + CONTEXT); if (hi - lo < 800) break; let piece = x.subarray(lo, hi);
    if (r.scale) { let m = 0, v = 0; for (const s of piece) m += s; m /= piece.length; for (const s of piece) v += (s - m) ** 2; const k = 1 / (Math.sqrt(v / piece.length) + 1e-7); piece = piece.map((s) => (s - m) * k); }
    const { data, width: w } = await r.run(piece), first = (a - lo) / FRAME, n = Math.min(Math.ceil((b - a) / FRAME), Math.floor(data.length / w) - first);
    for (let f = 0; f < n; f++) {
      const from = (first + f) * w, to = (a / FRAME + f) * width; let top = -Infinity, sum = 0; for (let k = 0; k < w; k++) if (data[from + k] > top) top = data[from + k]; for (let k = 0; k < w; k++) sum += Math.exp(data[from + k] - top);
      const all = top + Math.log(sum); ids.forEach((id, k) => { logp[to + k] = data[from + id] - all; }); if (Math.exp(logp[to]) + Math.exp(logp[to + 1]) < 0.5) spoken++;
    }
    o.onProgress?.(b / x.length);
  }
  return { logp, width, frames, fps: LISTEN_RATE / FRAME, level: loudness(x), letters, blank: 0, gap: 1, spoken };
}

/**
 * The best path through all letters of all lines, in order. Between two lines there is free space, so singing that is not in the text costs little.
 * A whole line may be left out, and a line is not stretched across a silence to reach a word further on.
 */
export function timeWords(h: Heard, texts: string[]): Timing {
  const { frames: T, width } = h, quiet = quietFrames(h.level), known = (c: string) => h.letters[c] !== undefined, free = width, pause = width + 1;
  const col: number[] = [], wordAt: number[] = [], room: number[] = [], words: { line: number; index: number }[] = [], split = texts.map(splitWords), size = texts.map(() => 0);
  texts.forEach((_, line) => {
    room.push(col.length); col.push(free); wordAt.push(-1); let first = true;
    split[line].forEach((w, index) => {
      const ls = lettersOf(w, known); if (!ls.length) return;
      if (!first) { col.push(pause); wordAt.push(-1); } first = false; size[line] += ls.length;
      ls.forEach((c, k) => { if (k) { col.push(h.blank); wordAt.push(-1); } col.push(h.letters[c]); wordAt.push(words.length); }); words.push({ line, index });
    });
  });
  room.push(col.length); col.push(free); wordAt.push(-1);
  const S = col.length, C = Int32Array.from(col), W = Int32Array.from(wordAt), jump = new Uint8Array(S), unknown = size.flatMap((n, i) => (n ? [] : [i])), cost = size.map((n) => n * SKIP);
  for (let s = 2; s < S; s++) if (W[s] >= 0 && W[s] === W[s - 2] && C[s] !== C[s - 2]) jump[s] = 1;
  if (!T || !words.length) return { lines: texts.map(() => null), unsung: [], unknown };

  const rowBytes = (S + 3) >> 2, back = new Uint8Array(T * rowBytes), best = new Float64Array(S).fill(-1e30), now = new Float64Array(width + 2);
  const hear = (t: number) => { const o = t * width, still = quiet[t] ? SILENCE : 0; for (let k = 0; k < width; k++) now[k] = h.logp[o + k] - still; const p = Math.max(h.logp[o + h.blank], h.logp[o + h.gap]); now[free] = Math.max(p, FREE); now[pause] = p - still; };
  const leaveOut = (t: number) => { const o = t * rowBytes; for (let i = 0; i < texts.length; i++) { const a = room[i], b = room[i + 1], v = best[a] - cost[i]; if (size[i] && v > best[b]) { best[b] = v; back[o + (b >> 2)] |= 3 << ((b & 3) * 2); } } };
  hear(0); best[0] = now[free]; best[1] = now[C[1]]; leaveOut(0);
  for (let t = 1; t < T; t++) {
    hear(t); const o = t * rowBytes;
    for (let s = S - 1; s > 0; s--) {
      let v = best[s], k = 0; if (best[s - 1] > v) { v = best[s - 1]; k = 1; } if (jump[s] && best[s - 2] > v) { v = best[s - 2]; k = 2; }
      best[s] = v + now[C[s]]; back[o + (s >> 2)] |= k << ((s & 3) * 2);
    }
    best[0] += now[free]; leaveOut(t);
  }
  const from = new Int32Array(words.length).fill(-1), to = new Int32Array(words.length), sum = new Float64Array(words.length), count = new Int32Array(words.length), unsung: number[] = [], lineAt = new Map(room.map((s, i) => [s, i]));
  for (let t = T - 1, s = best[S - 1] >= best[S - 2] ? S - 1 : S - 2; t >= 0;) {
    const k = (back[t * rowBytes + (s >> 2)] >> ((s & 3) * 2)) & 3;
    if (k === 3) { const i = lineAt.get(s)! - 1; unsung.push(i); s = room[i]; continue; }
    const w = W[s]; if (w >= 0) { if (from[w] < 0) to[w] = t; from[w] = t; sum[w] += h.logp[t * width + C[s]]; count[w]++; }
    s -= k; t--;
  }
  return { lines: settle(h, quiet, split, words, { from, to, sum, count }), unsung: unsung.reverse(), unknown };
}

/** From the letters' frames to words that light up with the voice: each starts where the voice does, and lasts until the next word or until the voice stops. */
function settle(h: Heard, quiet: Uint8Array, split: string[][], words: { line: number; index: number }[], at: { from: Int32Array; to: Int32Array; sum: Float64Array; count: Int32Array }): (TimedLine | null)[] {
  const T = h.frames, heard = words.map((w, i) => ({ ...w, i })).filter((w) => at.from[w.i] >= 0), sec = (f: number) => f / h.fps, back = Math.round(0.24 * h.fps), hold = Math.round(0.3 * h.fps);
  const other = (t: number) => Math.exp(h.logp[t * h.width + h.blank]) + Math.exp(h.logp[t * h.width + h.gap]) < 0.5; // a letter that is not in the lyrics
  const spans = heard.map((w, n) => {
    const a = at.from[w.i], b = at.to[w.i], next = n + 1 < heard.length ? at.from[heard[n + 1].i] : T, floor = n ? at.to[heard[n - 1].i] + 1 : 0;
    let s = a; while (s > Math.max(floor, a - back) && !quiet[s - 1]) s--; if (s > 0 && !quiet[s - 1]) s = a;
    let e = b + 1; while (e < next && !quiet[e] && !(e > b + hold && other(e))) e++;
    return { ...w, start: sec(s), end: sec(e) };
  });
  spans.forEach((w, n) => { w.end = Math.max(w.start + 0.06, Math.min(w.end, spans[n + 1]?.start ?? Infinity)); });
  return split.map((texts, line) => {
    const mine = spans.filter((w) => w.line === line); if (!mine.length) return null;
    const out: Word[] = [], put = (from: number, until: number, a: number, b: number) => { // these words share the time from a to b
      if (until - from === 1) { out.push({ text: texts[from], start: round(a), end: round(b) }); return; } const ws = texts.slice(from, until), weigh = ws.map((x) => syllables(x) + 0.35), all = weigh.reduce((x, y) => x + y, 0); let t = a; ws.forEach((text, k) => { const e = t + ((b - a) * weigh[k]) / all; out.push({ text, start: round(t), end: round(e) }); t = e; });
    };
    mine.forEach((w, n) => { const first = n ? w.index : 0, until = mine[n + 1]?.index ?? texts.length, before = spans[spans.indexOf(w) - 1]?.end ?? 0; put(first, until, w.index > first ? Math.max(before, w.start - 0.3 * (w.index - first)) : w.start, until - w.index > 1 ? Math.max(w.end, mine[n + 1]?.start ?? w.end) : w.end); });
    const n = mine.reduce((s, w) => s + at.count[w.i], 0), score = mine.reduce((s, w) => s + at.sum[w.i], 0) / n;
    return { start: out[0].start, end: out.at(-1)!.end, words: out, confidence: round(Math.max(0, Math.min(1, 1 - (-score - 1) / 4))) };
  });
}

/** Lyrics as the user has them, timed on the singer: lines with their sections, names for the breaks, and the lines that are not sung. */
export function timeOnVoice(h: Heard, lyrics: string, duration: number): { lines: Line[]; unsung: string[]; method: string; confidence: number } {
  const { lines: text, cues } = readLyrics(lyrics), t = timeWords(h, text.map((l) => l.text)), quiet = quietFrames(h.level), sec = (f: number) => f / h.fps, known = text.length - t.unknown.length;
  const passages: { start: number; end: number; amount: number }[] = []; for (let f = 0; f < h.frames; f++) { if (quiet[f]) continue; const l = passages.at(-1), s = sec(f), e = sec(f + 1); if (l && s - l.end < 0.35) l.end = e; else passages.push({ start: s, end: e, amount: 0 }); } for (const p of passages) p.amount = p.end - p.start;
  const share = (from: number, to: number) => { const a = Math.round(from * h.fps), b = Math.min(h.frames, Math.round(to * h.fps)); let n = 0; for (let f = a; f < b; f++) n += quiet[f] ? 0 : 1; return n / Math.max(1, b - a); };
  // Either most lines were found, or the few that were found are what is sung: then the cover leaves out the rest. In anything else the words are not the ones of this cover.
  const sung = passages.reduce((n, p) => n + p.amount, 0), told = t.lines.reduce((n, l) => n + (l && l.confidence > 0.5 ? share(l.start, l.end) * (l.end - l.start) : 0), 0);
  const clear = known > 0 && (t.lines.filter(Boolean).length >= known * 0.4 || told > sung * 0.5), found: (TimedLine | null)[] = clear ? t.lines : text.map(() => null), left = new Set(clear ? t.unsung : []);
  for (let i = 0; i < text.length; i++) { // lines without a time share the singing between those that have one
    if (found[i] || left.has(i)) continue; let j = i; while (j < text.length && !found[j]) j++; const group = Array.from({ length: j - i }, (_, k) => i + k).filter((k) => !left.has(k)), a = found.slice(0, i).findLast(Boolean)?.end ?? 0, b = found[j]?.start ?? duration;
    const here = passages.map((p) => ({ start: Math.max(a, p.start), end: Math.min(b, p.end) })).filter((p) => p.end - p.start > 0.3).map((p) => ({ ...p, amount: p.end - p.start })), spans = placeOnPhrases(group.map((k) => lineWeight(text[k].text)), here.length ? here : [{ start: a, end: Math.max(b, a + group.length), amount: 1 }]);
    group.forEach((k, n) => { const [s, e] = spans[n]; found[k] = { start: round(s), end: round(Math.max(e, s + 0.3)), words: spreadWords(text[k].text, s, Math.max(e, s + 0.3)), confidence: 0.2 }; }); i = j;
  }
  const at: number[] = [], lines: Line[] = []; text.forEach((l, i) => { at.push(lines.length); const f = found[i]; if (f) lines.push({ id: newId(), text: l.text, section: l.section, ...f, origin: clear ? 'voice' : 'estimated' }); }); at.push(lines.length);
  return { lines: placeCues(lines, cues.map((c) => ({ ...c, at: at[c.at] })), duration, (a, b) => share(a, b) > 0.35), unsung: [...left].map((i) => text[i].text), confidence: lines.length ? round(lines.reduce((s, l) => s + l.confidence, 0) / lines.length) : 0, method: clear ? 'Timed on the singer of this version' : 'The words could not be made out, so the lines are spread over the singing' };
}
