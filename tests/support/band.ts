/** A band that plays from a drawn score, so that the same notes can be played again: later, unevenly, in another key or on other instruments. */
import type { Sung } from './singer.ts';
import { sungSong } from './tiny-models.ts';

const hz = (m: number) => 440 * 2 ** ((m - 69) / 12), dice = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
export interface Note { t: number; kind: 'kick' | 'snare' | 'hat' | 'bass' | 'chord' | 'tune' | 'voice'; midi: number; long: number; loud: number }
/** What a band plays, drawn by `seed`. No two bars are alike, unless it is a `loop`: then every bar is the same, or, with `'band'`, the band repeats its four bars while the singer goes on. */
export function score(seed: number, { seconds = 80, bpm = 96, loop = false }: { seconds?: number; bpm?: number; loop?: boolean | 'band' } = {}): Note[] {
  const out: Note[] = [], beat = 60 / bpm, key = 48 + (seed * 5) % 12, scale = [0, 2, 4, 5, 7, 9, 11], own = dice(seed * 104729 + 1); let r = dice(seed * 7919 + 1);
  for (let bar = 0; (bar + 1) * 4 * beat < seconds; bar++) {
    if (loop) r = dice(seed * 7919 + 1 + (loop === 'band' ? bar % 4 : 0)); const t = bar * 4 * beat, root = Math.floor(r() * 6), tone = (k: number) => key + 12 * Math.floor((root + k) / 7) + scale[(root + k) % 7];
    const add = (at: number, kind: Note['kind'], midi: number, long: number, loud = 0.7 + 0.3 * r()) => out.push({ t: t + at, kind, midi, long, loud });
    for (let i = 0; i < 16; i++) { const at = (i * beat) / 4; if (r() < (i % 8 ? 0.15 : 0.95)) add(at, 'kick', 0, 0.15); if (r() < (i % 8 === 4 ? 0.95 : 0.08)) add(at, 'snare', 0, 0.12); if (r() < 0.55) add(at, 'hat', 0, 0.04); if (r() < 0.3) add(at, 'bass', tone(0) - 12, beat / 2); }
    for (const k of [0, 2, 4]) { add(0, 'chord', tone(k) + 12, 2 * beat); add((r() < 0.5 ? 2 : 2.5) * beat, 'chord', tone(k) + 12, 1.5 * beat); }
    for (let i = 0; i < 8; i++) if (r() < 0.5) add((i * beat) / 2, 'tune', tone([0, 2, 4, 7, 9][Math.floor(r() * 5)]) + 24, beat / 2);
    const sung = loop === 'band' ? own : r; for (let i = 0; i < 4; i++) if (sung() < 0.75) add(i * beat, 'voice', tone(sung() < 0.8 ? [0, 2, 4][Math.floor(sung() * 3)] : 1) + 12, beat * 0.9);
  }
  return out;
}
export interface Way { /** Seconds by which each note comes late. */ late?: (t: number) => number; /** Other instruments, and not every note the same. */ again?: boolean; up?: number; /** Notes that are left out. */ skip?: (n: Note) => boolean; singer?: boolean; /** An instrument plays what the singer sings. */ tune?: boolean; /** Nothing above 800 Hz, where the tiny models look for a voice. */ low?: boolean; rate?: number }
/** The same notes with parts left out or played twice, and at another pace. `places` says where a moment of the first one is in it. */
export function recut(notes: Note[], parts: [from: number, to: number][], pace = 1) {
  let end = 0; const laid = parts.map(([a, b]) => { const from = end; end += (b - a) / pace; return { a, b, from }; });
  return { seconds: end, notes: laid.flatMap(({ a, b, from }) => notes.filter((n) => n.t > a - 1e-6 && n.t < b - 1e-6).map((n) => ({ ...n, t: from + (n.t - a) / pace, long: n.long / pace }))), places: (t: number) => laid.flatMap(({ a, b, from }) => (t >= a && t < b ? [from + (t - a) / pace] : [])) };
}
/** Plays it. */
export function play(notes: Note[], { late = () => 0, again = false, up = 0, skip = () => false, singer = false, tune = false, low = false, rate = 8000 }: Way = {}): Float32Array {
  const end = Math.max(...notes.map((n) => n.t + n.long + late(n.t))) + 0.5, x = new Float32Array(Math.ceil(end * rate)), r = dice(again ? 99 : 7);
  for (const n of notes) {
    if (((n.kind === 'voice') !== singer && !(tune && n.kind === 'voice')) || skip(n)) continue; const drum = ['kick', 'snare', 'hat'].includes(n.kind); if (again && r() < 0.08) continue;
    const f = hz(n.midi + up - (low ? { chord: 12, tune: 24 }[n.kind as string] ?? 0 : 0)), from = Math.round((n.t + late(n.t)) * rate), len = Math.round(n.long * (again && drum ? 1.6 : 1) * rate), loud = n.loud * (again ? 0.6 + 0.6 * r() : 1), soft = low ? 0.012 : again ? 0.006 : 0.003, turn = again ? 2 * Math.PI * r() : 0; let past = 0;
    for (let i = Math.max(0, -from); i < len && from + i < x.length; i++) {
      const t = i / rate, edge = Math.min(1, t / soft) * Math.min(1, (len - i) / (0.02 * rate)), at = (h: number) => Math.sin(2 * Math.PI * h * t + turn), tone = (k: number) => (low && f * k > 800 ? 0 : at(f * k)), noise = (k: number) => (low ? 0.4 * at(k) : again ? (past = 0.5 * past + (r() - 0.5)) : r() * 2 - 1);
      const v = n.kind === 'kick' ? 0.8 * at(again ? 75 : 55) * Math.exp(-t * 20) : n.kind === 'snare' ? 0.35 * noise(again ? 240 : 310) * Math.exp(-t * 25) : n.kind === 'hat' ? 0.12 * (low ? at(again ? 620 : 700) : r() * 2 - 1) * Math.exp(-t * (again ? 40 : 90))
        : n.kind === 'bass' ? 0.3 * (tone(1) + (again ? 0.5 * tone(2) + 0.3 * tone(3) : 0)) : n.kind === 'chord' ? 0.1 * (again ? tone(1) + 0.6 * tone(2) + 0.4 * tone(3) + 0.2 * tone(4) : tone(1) + 0.3 * tone(2)) * Math.exp(-t * (again ? 0.5 : 1.5)) : 0.12 * (tone(1) + (again ? 0.2 * tone(3) : 0.5 * tone(2)));
      x[from + i] += v * edge * loud;
    }
  }
  return x;
}

/** A recording for the tiny models: its band stays below 800 Hz, and its singer sings every letter as a tone above that. With `again`, `band` gives the same music as others would play it, and with `parts` only these parts of it, or at another pace. */
export function session(words: Sung[], { seed = 3, bpm = 96, seconds = 41, loop = false } = {}) {
  const notes = score(seed, { seconds, bpm, loop }), band = (o: Way = {}, parts?: [from: number, to: number][], pace = 1) => play(parts ? recut(notes, parts, pace).notes : notes, { low: true, rate: 44100, ...o }).map((v) => v * 0.35), music = band(), length = music.length / 44100, singer = sungSong(length, words, { music: 0 }).L;
  return { seconds: length, band, music, singer, song: music.map((v, i) => v + singer[i]) };
}
