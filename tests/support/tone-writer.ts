/** A stand-in for the speech model that writes: it hears the loudest tone, writes the letter it stands for, and answers in the way the real one does, bad habits included. */
import { alphabetOf, BANDS, type Writer } from '../../src/shared/dictate.ts';
import type { Sung } from './singer.ts';
import { BAND, LETTERS, tone } from './tiny-models.ts';

const RATE = 16000;
/** A voice alone that sings every letter as its tone. */
export function voice(seconds: number, words: Sung[], level = 0.3): Float32Array {
  const x = new Float32Array(Math.round(seconds * RATE));
  for (const [word, a, b] of words) { const each = (b - a) / word.length; [...word].forEach((c, k) => { const s = a + k * each, e = s + each, f = tone(LETTERS.indexOf(c)); for (let i = Math.ceil(s * RATE); i < Math.min(x.length, e * RATE); i++) { const t = i / RATE; x[i] += level * Math.min(1, (t - s) / 0.004, (e - t) / 0.004) * Math.sin(2 * Math.PI * f * t); } }); }
  return x;
}

const PIECES = [...LETTERS, 'Ġ', 'Ã', '©', '♪'], [END, START, EN, TL, JA, TRANSLATE, TRANSCRIBE, BEFORE, SILENT, NO_MARKS, MARK] = Array.from({ length: 11 }, (_, i) => PIECES.length + i), WIDTH = MARK + 1501, SPOKEN = { en: EN, tl: TL, ja: JA };
export type Spoken = keyof typeof SPOKEN;
export const TONES = alphabetOf(Object.fromEntries(PIECES.map((p, i) => [p, i])), { eos_token_id: END, decoder_start_token_id: START, no_timestamps_token_id: NO_MARKS, lang_to_id: { '<|en|>': EN, '<|tl|>': TL, '<|ja|>': JA }, task_to_id: { translate: TRANSLATE, transcribe: TRANSCRIBE }, suppress_tokens: [PIECES.indexOf('♪'), START, TRANSLATE, TRANSCRIBE, BEFORE, SILENT], begin_suppress_tokens: [PIECES.indexOf('Ġ'), END] });
const spell = (text: string) => [...text].flatMap((c) => (c === ' ' ? ['Ġ'] : c === 'é' ? ['Ã', '©'] : [c])).map((p) => PIECES.indexOf(p));

export interface Habits {
  /** How likely it finds each language for the words of a passage. */ languages?: (words: string) => Partial<Record<Spoken, number>>;
  /** What it writes for a phrase when it is told this language, and how sure it is of every token, as a natural logarithm. */ writes?: (phrase: string, language: Spoken) => [text: string, sure: number];
  /** With such a passage it goes round in circles and never comes to an end. */ lost?: (words: string) => boolean;
  /** How likely it is, in its opinion, that nobody speaks in this passage. */ silent?: (words: string) => number;
  /** By how many seconds it sets the beginning and the end of each phrase too late. */ late?: [begin: number, end: number];
}
export function toneWriter(o: Habits = {}): Writer & { /** The words of every passage it listened to. */ heard: string[]; /** The languages it was told. */ told: Spoken[]; /** Passages it still keeps in memory. */ kept: number } {
  const by = (o.late ?? [0, 0]).map((v) => Math.round(50 * v)), w = { alphabet: TONES, heard: [] as string[], told: [] as Spoken[], kept: 0, async listen(sound: Float32Array) {
    const frames = sound.length / BANDS, top = sound.reduce((m, v) => Math.max(m, v), -Infinity), said: (string | null)[] = []; // one letter, or null for silence, every 20 ms
    for (let t = 0; t < frames; t += 2) { let b = 0; for (let k = 1; k < BANDS; k++) if (sound[k * frames + t] > sound[b * frames + t]) b = k; said.push(sound[b * frames + t] < top - 0.75 ? null : LETTERS[BAND.reduce((n, v, i) => (Math.abs(v - b) < Math.abs(BAND[n] - b) ? i : n), 0)]); }
    const phrases: { from: number; to: number; text: string }[] = []; let quiet = 99, last = '', run = 0;
    said.forEach((c, t) => { if (c === null) { quiet++; last = ''; run = 0; return; } run = c === last ? run + 1 : 1; last = c; if (run !== 2) return; if (quiet >= 25) phrases.push({ from: t - 1, to: t + 1, text: '' }); const p = phrases.at(-1)!; p.text += (quiet && p.text ? ' ' : '') + c; quiet = 0; }); let at = -1; said.forEach((c, t) => { if (c === null) return; while (at + 1 < phrases.length && phrases[at + 1].from <= t) at++; if (at >= 0) phrases[at].to = t + 1; });
    const words = phrases.map((p) => p.text).join(' '); w.heard.push(words); w.kept++;
    const script = (language: Spoken): [token: number, sure: number][] => o.lost?.(words) ? [[MARK, -0.1], ...Array.from({ length: 999 }, (_, i): [number, number] => [spell('la ')[i % 3], -0.02])] : [...phrases.flatMap((p): [number, number][] => { const [text, sure] = o.writes?.(p.text, language) ?? [p.text, -0.1]; return [[MARK + p.from + by[0], sure], ...spell(text).map((t): [number, number] => [t, sure]), [MARK + p.to + by[1], sure]]; }), [END, -0.1]];
    return { forget: () => { w.kept--; }, begin: () => {
      const all: number[] = []; return async (tokens: number[]) => {
        const out = new Float32Array(tokens.length * WIDTH).fill(-30); tokens.forEach((token, i) => { all.push(token); const row = out.subarray(i * WIDTH, (i + 1) * WIDTH);
          if (all.length === 1) { const p = o.languages?.(words) ?? { en: 0.97, tl: 0.02 }, no = o.silent?.(words) ?? 0.01; for (const [k, id] of Object.entries(SPOKEN)) row[id] = Math.log((1 - no) * (p[k as Spoken] ?? 0.001)); row[SILENT] = Math.log(no); return; }
          if (all.length < 3) return; const language = (Object.keys(SPOKEN) as Spoken[]).find((k) => SPOKEN[k] === all[1])!; if (all.length === 3) w.told.push(language);
          const [next, sure] = script(language)[all.length - 3] ?? [END, 0], rest = Math.log((1 - Math.exp(sure)) / LETTERS.length + 1e-9); row.fill(rest, 0, LETTERS.length); row[next] = sure;
          for (const bad of [PIECES.indexOf('♪'), NO_MARKS, SILENT]) row[bad] = 1; if (next >= MARK) { const before = all.slice(3).filter((t) => t >= MARK).at(-1); row[before === undefined ? MARK + 51 : before - 1] = 1; if (before === undefined) row[PIECES.indexOf('Ġ')] = 1; } }); // all of these it must be kept from
        return out;
      };
    } };
  } }; return w;
}
