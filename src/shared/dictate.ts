/** Writes down what a singer sings, with a speech model that hears up to half a minute at a time (Whisper), and parts the words into lines of lyrics. */
import { FRAME, LISTEN_RATE as RATE, loudness, type Timing } from './align.ts';
import { needsSpaces, splitWords, syllables } from './lyrics.ts';

// ---- what the model hears ----
export const BANDS = 128;
const PICTURES = 3000, HOP = RATE / 100, WINDOW = RATE / 40, TURN = Array.from({ length: WINDOW }, (_, i) => (2 * Math.PI * i) / WINDOW), COS = Float64Array.from(TURN, Math.cos), SIN = Float64Array.from(TURN, Math.sin), FADE = COS.map((c) => 0.5 - 0.5 * c);
/** How much each frequency counts in each band. The bands lie evenly up to 1000 Hz and grow wider above it, as in the program the model was trained with. */
const FILTERS = (() => {
  const step = 200 / 3, bend = 1000 / step, grow = Math.log(6.4) / 27, hz = (m: number) => (m < bend ? m * step : 1000 * Math.exp(grow * (m - bend))), top = bend + Math.log(RATE / 2 / 1000) / grow, edges = Array.from({ length: BANDS + 2 }, (_, i) => hz((top * i) / (BANDS + 1)));
  return Array.from({ length: BANDS }, (_, b) => { const [lo, mid, hi] = edges.slice(b, b + 3), out: [bin: number, weight: number][] = []; for (let k = 0; k <= WINDOW / 2; k++) { const f = (k * RATE) / WINDOW, w = Math.min((f - lo) / (mid - lo), (hi - f) / (hi - mid)); if (w > 0) out.push([k, (2 * w) / (hi - lo)]); } return out; });
})();
/** Half a minute of sound as the model wants it: how loud each of 128 bands is, every hundredth of a second. What is missing at the end is silence. */
export function soundOf(x: Float32Array): Float32Array {
  const length = PICTURES * HOP, at = (i: number) => x[i < 0 ? -i : i >= length ? 2 * length - 2 - i : i] ?? 0, f = new Float64Array(WINDOW), power = new Float64Array(WINDOW / 2 + 1), out = new Float32Array(BANDS * PICTURES); let top = -Infinity;
  for (let t = 0; t < PICTURES; t++) {
    let any = false; for (let i = 0; i < WINDOW; i++) { f[i] = at(t * HOP - WINDOW / 2 + i) * FADE[i]; any ||= f[i] !== 0; }
    for (let k = 0; k < power.length; k++) { let re = any ? f[0] + (k % 2 ? -1 : 1) * f[WINDOW / 2] : 0, im = 0; if (any) for (let i = 1, j = k; i < WINDOW / 2; i++, j = (j + k) % WINDOW) { re += (f[i] + f[WINDOW - i]) * COS[j]; im += (f[i] - f[WINDOW - i]) * SIN[j]; } power[k] = re * re + im * im; }
    FILTERS.forEach((bins, b) => { let s = 0; for (const [k, w] of bins) s += power[k] * w; top = Math.max(top, (out[b * PICTURES + t] = Math.log10(Math.max(s, 1e-10)))); });
  }
  return out.map((v) => (Math.max(v, top - 8) + 4) / 4);
}

// ---- what the model writes ----
/** The model writes in tokens: pieces of text, marks of time in steps of 20 ms, and a few that steer it. */
export interface Alphabet { /** Only the text. */ text(tokens: number[]): string; start: number; end: number; /** "Write down what is said", instead of translating it. */ write: number; languages: [name: string, token: number][]; /** "Nobody speaks." */ silent: number; /** The mark for 0 s. All tokens from here on are marks. */ mark: number; /** Never written. */ never: number[]; /** Never written first. */ notFirst: number[] }
export interface Settings { eos_token_id: number; decoder_start_token_id: number; no_timestamps_token_id: number; lang_to_id: Record<string, number>; task_to_id: Record<string, number>; suppress_tokens: number[]; begin_suppress_tokens: number[] }
/** From the files that come with the model. Its pieces of text stand for bytes, each written as a visible character, so that a letter may be spread over several pieces. */
export function alphabetOf(pieces: Record<string, number>, s: Settings): Alphabet {
  const byte = new Map<string, number>(); let odd = 256; for (let b = 0; b < 256; b++) byte.set(String.fromCodePoint((b > 32 && b < 127) || (b > 160 && b !== 173) ? b : odd++), b);
  const bytes: number[][] = []; for (const [piece, id] of Object.entries(pieces)) bytes[id] = [...piece].flatMap((c) => byte.get(c) ?? []); const decoder = new TextDecoder();
  return { text: (tokens) => decoder.decode(Uint8Array.from(tokens.flatMap((t) => bytes[t] ?? []))), start: s.decoder_start_token_id, end: s.eos_token_id, write: s.task_to_id.transcribe, languages: Object.entries(s.lang_to_id), silent: s.no_timestamps_token_id - 1, mark: s.no_timestamps_token_id + 1, never: [...s.suppress_tokens, s.no_timestamps_token_id], notFirst: s.begin_suppress_tokens };
}
/** A passage the model has listened to. `begin` starts a new text about it: what is returned takes the next tokens, and gives for each of them the scores of what may follow. */
export interface Listened { begin(): (tokens: number[]) => Promise<Float32Array>; /** Gives the memory back. */ forget(): void }
export interface Writer { alphabet: Alphabet; listen(sound: Float32Array): Promise<Listened> }

const MARKS_PER_S = 50, logSum = (v: Float32Array, from = 0, to = v.length) => { let top = -Infinity, s = 0; for (let i = from; i < to; i++) if (v[i] > top) top = v[i]; if (top === -Infinity) return top; for (let i = from; i < to; i++) s += Math.exp(v[i] - top); return top + Math.log(s); };
/** Which languages are heard, and how likely it is that nobody speaks. */
async function languagesOf(p: Listened, a: Alphabet): Promise<{ likely: Map<string, number>; silent: number }> {
  const v = await p.begin()([a.start]), own = Float32Array.from(a.languages, ([, t]) => v[t]), all = logSum(own); return { likely: new Map(a.languages.map(([name], i) => [name, Math.exp(own[i] - all)])), silent: Math.exp(v[a.silent] - logSum(v)) };
}
interface Text { tokens: number[]; /** The mean of how sure the model was of each token, as a natural logarithm. */ sure: number; /** It came to an end by itself. */ whole: boolean }
/** The likeliest text, token by token. Marks of time stand in pairs around each phrase and never run back, and the first phrase begins within a second. */
async function write(p: Listened, a: Alphabet, language: string, most: number): Promise<Text> {
  const next = p.begin(), tokens: number[] = [], isMark = (t: number | undefined) => t !== undefined && t >= a.mark; let given = [a.start, a.languages.find(([name]) => name === language)![1], a.write], sum = 0;
  for (;;) {
    const rows = await next(given), v = rows.slice(rows.length - rows.length / given.length), last = tokens.at(-1), opened = isMark(last) && (tokens.length < 2 || isMark(tokens.at(-2))), closed = isMark(last) && !opened, before = tokens.findLast(isMark);
    for (const t of a.never) v[t] = -Infinity; if (!tokens.length) { for (const t of a.notFirst) v[t] = -Infinity; v.fill(-Infinity, 0, a.mark); v.fill(-Infinity, a.mark + MARKS_PER_S + 1); }
    if (opened) v.fill(-Infinity, a.mark); if (closed) v.fill(-Infinity, 0, a.end); if (before !== undefined) v.fill(-Infinity, a.mark, closed ? before : before + 1);
    let text = -Infinity; for (let t = 0; t < a.mark; t++) text = Math.max(text, v[t]); if (logSum(v, a.mark) > text) v.fill(-Infinity, 0, a.mark); // a mark is likelier than any piece of text
    let best = 0; for (let t = 1; t < v.length; t++) if (v[t] > v[best]) best = t; sum += v[best] - logSum(v); const sure = sum / (tokens.length + 1);
    if (best === a.end || tokens.length >= most) return { tokens, sure, whole: best === a.end }; tokens.push(best); given = [best];
  }
}

// ---- a whole song ----
/** A phrase as it was written down, and when it is sung. */
export interface Said { text: string; start: number; end: number }
/** The model hears half a minute. Shorter passages give worse texts. */
const LONGEST = 29 * RATE, SHORTEST = 10 * RATE;
/** Below this the model is not sure of its text, and hearing less at a time may help. */
const UNSURE = -0.8;
/** Only the parts in which somebody sings, with half a second before and after each, and the time in the song for every place in them. Nothing begins in the last half second of a part, and nothing ends in the first. */
function singing(x: Float32Array): { y: Float32Array; timeAt: (i: number, end?: boolean) => number } {
  const level = loudness(x), most = level.reduce((m, v) => Math.max(m, v), -Infinity), loud = level.filter((v) => v > most - 40).sort(), top = loud[Math.floor(0.95 * (loud.length - 1))], sung: [number, number][] = [], parts: [number, number][] = []; if (!(most > -80)) return { y: new Float32Array(0), timeAt: () => 0 };
  level.forEach((v, t) => { if (v < top - 30) return; const l = sung.at(-1); if (l && t - l[1] < 15) l[1] = t + 1; else sung.push([t, t + 1]); });
  for (const [a, b] of sung) { if (b - a < 8) continue; const from = Math.max(0, a - 25), to = Math.min(level.length, b + 25), l = parts.at(-1); if (l && from <= l[1]) l[1] = to; else parts.push([from, to]); }
  const y = new Float32Array(parts.reduce((n, [a, b]) => n + (b - a) * FRAME, 0)), at: number[] = []; let n = 0; for (const [a, b] of parts) { at.push(n); y.set(x.subarray(a * FRAME, b * FRAME), n); n += (b - a) * FRAME; }
  return { y, timeAt: (i, end) => { const k = Math.max(0, at.findLastIndex((a) => a <= i + (end ? -RATE / 2 : RATE / 2))), [from, to] = parts[k]; return Math.max(from * FRAME, Math.min(to * FRAME, from * FRAME + i - at[k])) / RATE; } };
}
/** The middle of the quietest tenth of a second. */
function quietest(y: Float32Array, from: number, to: number): number { const long = RATE / 10; let best = Infinity, at = to; for (let a = Math.round(from); a + long <= to; a += HOP) { let s = 0; for (let i = a; i < a + long; i += 2) s += y[i] * y[i]; if (s < best) { best = s; at = a + long / 2; } } return at; }

/** Writes down a whole song from the voice alone, 16 kHz. Most songs are in one language, some in two: every passage is written in those of them it may be in, and the likeliest text counts. */
export async function dictate(voice: Float32Array, w: Writer, o: { onProgress?: (p: number) => void } = {}): Promise<Said[]> {
  const a = w.alphabet, { y, timeAt } = singing(voice), cuts = [0]; if (!y.length) return []; while (y.length - cuts.at(-1)! > LONGEST) cuts.push(quietest(y, cuts.at(-1)! + 0.6 * LONGEST, cuts.at(-1)! + LONGEST)); cuts.push(y.length);
  const hear = async (from: number, to: number) => { const heard = await w.listen(soundOf(y.subarray(from, to))); return { heard, ...(await languagesOf(heard, a)) }; }, all: Awaited<ReturnType<typeof hear>>[] = [], share = new Map<string, number>(), out: Said[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) { const p = await hear(cuts[i], cuts[i + 1]); all.push(p); for (const [name, v] of p.likely) share.set(name, (share.get(name) ?? 0) + (v * (cuts[i + 1] - cuts[i])) / y.length); o.onProgress?.((0.7 * cuts[i + 1]) / y.length); }
  const spoken = [...share].sort((p, q) => q[1] - p[1]).filter(([, v], i) => !i || (i === 1 && v >= 0.15)).map(([name]) => name);
  const read = async (from: number, to: number, known?: (typeof all)[number]): Promise<(Text & { from: number; to: number })[]> => {
    const p = known ?? (await hear(from, to)), sure = spoken.filter((l) => p.likely.get(l)! > 0.9), texts: Text[] = []; for (const l of sure.length ? sure : spoken) texts.push(await write(p.heard, a, l, Math.min(220, Math.round(20 + (8 * (to - from)) / RATE)))); p.heard.forget();
    const best = texts.sort((s, t) => +t.whole - +s.whole || t.sure - s.sure)[0], good = best.whole && !(p.silent > 0.6 && best.sure < -1) ? [{ ...best, from, to }] : []; if ((best.whole && best.sure >= UNSURE) || to - from < SHORTEST) return good;
    const middle = quietest(y, from + 0.35 * (to - from), from + 0.65 * (to - from)), halves = [...(await read(from, middle)), ...(await read(middle, to))], n = halves.reduce((s, h) => s + h.tokens.length + 1, 0);
    return good.length && !(n && halves.reduce((s, h) => s + h.sure * (h.tokens.length + 1), 0) / n > best.sure) ? good : halves;
  };
  for (const [i, p] of all.entries()) {
    for (const t of await read(cuts[i], cuts[i + 1], p)) { // the text between two marks is a phrase
      let piece: number[] = [], begun = t.from; const close = (end: number) => { const text = a.text(piece).trim(); if (text) out.push({ text, start: timeAt(begun), end: timeAt(end, true) }); piece = []; };
      for (const token of t.tokens) if (token < a.mark) piece.push(token); else { const at = Math.min(t.to, t.from + ((token - a.mark) * RATE) / MARKS_PER_S); close(at); begun = at; } close(t.to);
    }
    o.onProgress?.(0.7 + (0.3 * cuts[i + 1]) / y.length);
  }
  return out;
}

// ---- lines ----
/** Chinese, Japanese and Korean characters take twice the room. */
const room = (word: string) => [...word].reduce((n, c) => n + (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/.test(c) ? 2 : 1), 0);
/** How many letters a line should have, how far from that is bad, and how many it may have. */
const LINE = 28, SPREAD = 12, MOST = 44;
/**
 * Lyrics from what was written down. `t` is what the word timer made of it on the same singer: phrases it cannot find there were invented and are left out, and the pauses between its words show where lines end.
 * Every place between two words gets points for a pause, a word that is held, the writer's own end of a phrase, a mark, and a capital after it. The lines are those with the most points that are also about equally long.
 */
export function layOut(said: Said[], t: Timing): string {
  const known = said.length - t.unknown.length, invented = new Set(t.lines.filter(Boolean).length >= 0.4 * known ? t.unsung : []);
  const ws = said.flatMap((s, part) => { if (invented.has(part)) return []; const l = t.lines[part], words = splitWords(s.text), spaces = needsSpaces(s.text), each = (s.end - s.start) / words.length; return words.map((text, i) => ({ text, start: l?.words[i]?.start ?? s.start + i * each, end: l?.words[i]?.end ?? s.start + (i + 1) * each, part, space: !i || spaces })); }); if (!ws.length) return '';
  const slow = ws.map((w, i) => ((ws[i + 1]?.start ?? w.end) - w.start) / (syllables(w.text) + 0.35)), pace = [...slow].sort((a, b) => a - b)[ws.length >> 1] || 1, gap = ws.map((w, i) => Math.max(0, (ws[i + 1]?.start ?? w.end) - w.end));
  const points = ws.map((w, i) => { const n = ws[i + 1]; return !n ? 0 : 3 * Math.min(1, gap[i] / 0.6) + 0.5 * Math.max(0, Math.min(2, Math.log2(slow[i] / pace))) + (w.part === n.part ? 0 : 1) + (/[\p{P}]$/u.test(w.text) && !/['’]$/.test(w.text) ? 0.5 : 0) + (/^\p{Lu}/u.test(n.text) && !/^I\b/.test(n.text) ? 1 : 0) - 1.5; });
  const cost = [0, ...ws.map(() => Infinity)], from = [0]; // the best lines up to each word
  for (let end = 1; end <= ws.length; end++) for (let a = end - 1, size = 0; a >= 0; a--) {
    size += room(ws[a].text) + (a + 1 < end && ws[a + 1].space ? 1 : 0); if (a + 1 < end && (size > MOST || gap[a] >= 2)) break;
    const c = cost[a] + ((size - LINE) / SPREAD) ** 2 - points[end - 1]; if (c < cost[end]) { cost[end] = c; from[end] = a; }
  }
  const lines: string[] = []; for (let end = ws.length; end; end = from[end]) {
    const text = ws.slice(from[end], end).map((w, i) => (i && w.space ? ' ' : '') + w.text).join('').replace(/^[^\p{L}\p{N}'’"“(¿¡]+/u, '').replace(/[\s,.;:…–—-]+$/u, '').replace(/^\P{L}*\p{Ll}/u, (s) => s.toUpperCase()); if (!text) continue;
    if (lines.length && gap[end - 1] >= 3) lines.unshift(''); lines.unshift(text);
  }
  return lines.join('\n');
}
