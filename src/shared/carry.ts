/** Moves the singer of a recording onto music that others played again: passage by passage along the way that `way.ts` found, with every note at its pitch. The music itself stays as it is. */
import { placeIn, timeAt, type Passage, type Way } from './way.ts';

/** A stretch of the recording, in its seconds, and the passage that tells where it goes. */
export interface Stretch { from: number; to: number; passage: Passage }
/** A leap may move this far to a moment in which nobody sings. */
const REACH = 1.5, CLOSE = 4, FRAME = 0.01, SUNG = 0.05;

/** How loud somebody sings, a hundred times a second, as a share of how loud they mostly are, and how loud that is. */
function loudness(x: Float32Array, rate: number): { share: Float32Array; top: number } {
  const e = Float32Array.from({ length: Math.ceil(x.length / rate / FRAME) }, (_, f) => { const a = Math.round(f * FRAME * rate), b = Math.min(x.length, Math.round((f + 1) * FRAME * rate)); let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); });
  const most = e.reduce((m, v) => Math.max(m, v), 0), loud = e.filter((v) => v > most / 30).sort(), top = loud[Math.floor(loud.length * 0.8)] ?? 0;
  return { share: e.map((v) => (top > 0 ? v / top : 0)), top };
}
/** Which stretches of the recording go where, and how many seconds of singing have no place. Between two passages it leaps where the singer is quietest. `made` is how long the new music is. */
export function stretchesOf(voice: Float32Array, rate: number, { passages }: Way, made: number): { keep: Stretch[]; unsung: number } {
  const { share } = loudness(voice, rate), length = voice.length / rate, costs = (t: number) => { const f = Math.round(t / FRAME); let v = 0; for (let k = -3; k <= 3; k++) v = Math.max(v, share[f + k] ?? 0); /* a gap between two words is no pause */ return v > 0 ? Math.max(0, Math.min(1, 1 + Math.log10(v) / 2)) : 0; };
  /** The quietest moment there, rather near to `mid`. `at` names the seconds of the recording that meet in it. */
  const quietest = (from: number, to: number, mid: number, at: (x: number) => number[]) => { let least = Infinity, where = mid; for (let x = from; x <= to; x += FRAME) { const c = at(x).reduce((s, t) => s + costs(t), 0) + (0.3 * Math.abs(x - mid)) / REACH; if (c < least) { least = c; where = x; } } return where; };
  const first = passages[0], last = passages.at(-1)!, keep = passages.map((passage): Stretch => ({ from: passage.from, to: passage.to, passage })), zero = Math.max(0, timeAt(first, 0)), end = Math.min(length, timeAt(last, made));
  keep[0].from = Math.min(first.from, first.at[0]) < CLOSE ? zero : quietest(Math.max(zero, first.from - REACH), first.from, first.from, (t) => [t]);
  keep.at(-1)!.to = Math.min(length - last.to, made - last.at.at(-1)!) < CLOSE ? end : quietest(last.to, Math.min(end, last.to + REACH), last.to, (t) => [t]);
  for (let i = 1; i < keep.length; i++) {
    const A = keep[i - 1], B = keep[i], a = A.passage, b = B.passage, ends = a.at.at(-1)!, t = (a.to + b.from) / 2, x = (ends + b.at[0]) / 2, out = b.from - a.to - 1, more = b.at[0] - ends - 1;
    if (out < 2 && placeIn(b, t) >= placeIn(a, t)) A.to = B.from = quietest(t - REACH, t + REACH, t, (s) => [s]); // only the new music goes on
    else if (out < 2 || more < 1) { const at = quietest(x - REACH, x + REACH, x, (p) => [timeAt(a, p), timeAt(b, p)]); A.to = timeAt(a, at); B.from = timeAt(b, at); } // only the recording does
    else { const half = Math.min(REACH, out / 2, more / 2); A.to = quietest(a.to, a.to + half, a.to, (s) => [s]); B.from = quietest(b.from - half, b.from, b.from, (s) => [s]); } // one part in place of another
  }
  let unsung = 0; share.forEach((v, f) => { const t = (f + 0.5) * FRAME; if (v > SUNG && !keep.some((s) => t >= s.from && t <= s.to)) unsung += FRAME; }); return { keep: keep.filter((s) => s.to > s.from), unsung };
}

/** The singer, moved onto music of `length` samples. All channels move alike. Where the music keeps its pace, nothing is changed. Where it does not, whole swings of the voice are left out or sung twice, which nobody hears. */
export function carried(voice: readonly Float32Array[], rate: number, keep: Stretch[], length: number): Float32Array[] {
  const ms = (v: number) => Math.round((v * rate) / 1000), STEP = ms(15), FADE = ms(10), EDGE = ms(12), LOOK = ms(20), MOST = ms(8), NEAR = ms(4), SOFT = 0.01, out = voice.map(() => new Float32Array(length));
  const x = voice.length === 1 ? voice[0] : voice[0].map((_, i) => voice.reduce((s, c) => s + c[i], 0) / voice.length), soft = (loudness(x, rate).top * SOFT) ** 2 * LOOK, energy = (at: number) => { let s = 0; for (let i = 0; i < LOOK; i++) s += (x[at + i] ?? 0) ** 2; return s; };
  /** Where to go on reading instead of `read`, near to `due`, so that the waves go on as they were. */
  const splice = (read: number, due: number) => {
    const own = energy(read), side = Math.sign(due - read); let here = 0, best = -Infinity, where = Math.round(due); if (own < soft) return where;
    for (let k = NEAR, q = read + side * NEAR; k <= LOOK; k++, q += side) { if (k === NEAR) here = energy(q); else if (side > 0) here += (x[q + LOOK - 1] ?? 0) ** 2 - (x[q - 1] ?? 0) ** 2; else here += (x[q] ?? 0) ** 2 - (x[q + LOOK] ?? 0) ** 2; let s = 0; for (let i = 0; i < LOOK; i++) s += (x[read + i] ?? 0) * (x[q + i] ?? 0); const like = s / Math.sqrt(own * Math.max(here, soft)) - (0.1 * Math.abs(q - due)) / LOOK; if (like > best) { best = like; where = q; } }
    return where;
  };
  for (const { from, to, passage } of keep) {
    const a = Math.round(placeIn(passage, from) * rate), b = Math.round(placeIn(passage, to) * rate), begin = Math.max(0, a - EDGE), end = Math.min(length, b + EDGE), due = (y: number) => timeAt(passage, y / rate) * rate, open = (y: number) => { const d = Math.min(y - a, b - y); return d >= EDGE ? 1 : 0.5 + 0.5 * Math.sin((Math.PI * d) / 2 / EDGE); };
    for (let y = begin, read = Math.round(due(begin)); y < end; y += STEP) {
      const want = due(y), off = Math.abs(want - read), next = off > MOST || (off > 1 && energy(read) < soft && energy(Math.round(want)) < soft) ? splice(read, want) : read;
      for (let i = 0; i < STEP && y + i < end; i++) { const mix = next === read || i >= FADE ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * i) / FADE), g = open(y + i); voice.forEach((v, c) => { const now = v[next + i] ?? 0; out[c][y + i] += g * (mix === 1 ? now : now * mix + (v[read + i] ?? 0) * (1 - mix)); }); }
      read = next + STEP;
    }
  }
  return out;
}
