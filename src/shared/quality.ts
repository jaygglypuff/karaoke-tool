import { clock } from './pcm.ts';
import type { Qc, QcCheck } from './types.ts';
import type { Span } from './way.ts';
/** What is different in music that was made again from a recording. */
export interface Fitting {
  /** The share of the recording that is in it. */ found: number; /** 1.06 is 6 % faster than the recording. */ pace: number; /** How many keys higher, 0 to 11. */ up: number;
  /** What it leaves out, in seconds of the recording, and what it has more, in its own. */ left: Span[]; added: Span[]; /** Seconds of singing that have no place in it. */ unsung: number;
  /** How well the original singer fits it, as a share of how well they fit their own music. Null if too few notes are sung. */ harmony: number | null;
  /** How much its beats, notes and chords speak for it, all along the recording. */ score: number;
  /** Where each stretch of the recording is in it, in seconds: from, to, and the same two there. */ same?: [number, number, number, number][];
}
/** What was measured in a finished file, by FFmpeg on a server or by the browser itself. */
export interface Measured {
  duration: number; expected: number | null; errors: number;
  /** LUFS and dBTP. */ integrated: number; truePeak: number;
  /** Length of runs stuck at the highest or lowest level, as FFmpeg's "flat factor". */ flat: number;
  /** Stretches below -55 dB of at least 2.5 s. */ gaps: readonly (readonly [number, number])[];
  /** Level of the last 0.4 s in dB with the channels added up, as loudness is, so that the two can be compared. */ endLevel: number;
  warnings?: string[];
  /** The words are timed on the singer of this very version, so its length need not be that of the recording. Left out for what the studio has ordered itself. */ sung?: boolean;
  /** Seconds of words that were heard in the music, if it was listened to. */ words?: number;
  /** By how many dB it was made louder, because the music of a song is softer without its singer. */ raised?: number;
  /** Set if it was made again from the recording. */ fit?: Fitting;
}
const long = (x: Span[]) => x.filter(([a, b]) => b - a >= 2), spans = (x: Span[]) => { const t = x.slice(0, 3).map(([a, b]) => `${clock(a)} to ${clock(b)}`); if (x.length > 3) t.push(`${x.length - 3} more`); return t.length > 1 ? `${t.slice(0, -1).join(', ')} and ${t.at(-1)}` : t[0]; };
/** Technical checks. They find broken files, not bad music: a person still has to listen. */
export function grade(m: Measured): Qc {
  const checks: QcCheck[] = [], add = (id: string, label: string, status: QcCheck['status'], detail: string) => checks.push({ id, label, status, detail });
  add('integrity', 'File integrity', m.errors ? 'warn' : 'pass', m.errors ? `${m.errors} decoding errors` : 'Decodes from start to end without errors');
  if (m.fit && m.expected) add('duration', 'Length', m.duration >= 25 ? 'pass' : 'fail', `${m.duration.toFixed(1)} s, your recording ${m.expected.toFixed(1)} s`);
  else if (m.expected) {
    const off = Math.abs(m.duration - m.expected) / m.expected;
    if (m.sung) add('duration', 'Length', off < 0.04 ? 'pass' : m.duration < m.expected * 0.6 ? 'fail' : 'warn', `${m.duration.toFixed(1)} s, your recording ${m.expected.toFixed(1)} s. The words are timed on this version.`);
    else add('duration', 'Length', off < 0.08 ? 'pass' : off < 0.3 ? 'warn' : 'fail', `${m.duration.toFixed(1)} s, requested ${m.expected.toFixed(0)} s`);
  } else add('duration', 'Length', m.duration >= 25 ? 'pass' : 'fail', `${m.duration.toFixed(1)} s`);
  add('loudness', 'Loudness', !Number.isFinite(m.integrated) || m.integrated < -40 ? 'fail' : m.integrated < -24 || m.integrated > -7 ? 'warn' : 'pass', `${m.integrated} LUFS integrated${m.raised ? `. Raised by ${m.raised} dB, so that it is about as loud as the version with the singer` : ''}`);
  add('peak', 'True peak', m.truePeak > 1.5 ? 'warn' : 'pass', `${m.truePeak} dBTP`);
  add('clipping', 'Clipping', m.flat > 20 ? 'fail' : m.flat > 3 ? 'warn' : 'pass', m.flat > 3 ? `Flattened peaks found (flat factor ${m.flat.toFixed(1)})` : 'No runs of flattened peaks');
  const middle = m.gaps.filter(([s, e]) => s > 1 && e < m.duration - 1), silent = m.gaps.reduce((n, [s, e]) => n + e - s, 0);
  add('silence', 'Silence', silent > m.duration * 0.5 ? 'fail' : middle.length ? 'warn' : 'pass', middle.length ? `Gap${middle.length > 1 ? 's' : ''} at ${middle.map(([s]) => clock(s)).join(', ')}` : 'No unexpected gaps');
  const cut = m.endLevel > m.integrated - 3;
  add('ending', 'Complete ending', cut ? 'warn' : 'pass', cut ? 'The track is still at full level when it stops. It may be cut off.' : 'Ends with a decay or fade');
  if (m.words !== undefined) add('instrumental', 'No singer left', m.words ? 'warn' : 'pass', m.words ? `Words can still be heard for about ${Math.max(1, Math.round(m.words))} s. Listen for them.` : 'No words are heard in the music');
  else add('instrumental', 'Instrumental only', 'unknown', m.sung === undefined ? 'Requested without lyrics, which ACE Music documents as instrumental. Not verified by ear: please listen for stray vocals.' : 'Nobody has listened for a singer yet. Please do, all the way through.');
  if (m.fit) {
    const { found, pace, up, unsung, harmony: h } = m.fit, gone = long(m.fit.left), more = long(m.fit.added), lost = unsung >= 1, off = Math.abs(pace - 1) * 100, far = Math.round(off) > 15, keys = Math.min(up, 12 - up), key = up ? `It is ${keys} key${keys > 1 ? 's' : ''} ${up > 6 ? 'lower' : 'higher'} than your recording. ` : '', fits = up || (h !== null && h < 0.35) ? 'fail' : h === null ? 'unknown' : h >= 0.7 ? 'pass' : 'warn';
    add('parts', 'Same parts as your recording', found < 0.5 ? 'fail' : gone.length || more.length || lost ? 'warn' : 'pass', !gone.length && !more.length && !lost ? 'Every part of your recording is in it, in the same order' : [found < 0.5 ? `Only ${Math.round(100 * found)} % of your recording is in it. Generate again.` : '', gone.length ? `Not in it: ${spans(gone)} of your recording.` : '', lost ? `That leaves out about ${Math.round(unsung)} s of singing.` : gone.length ? 'Nobody sings there.' : '', more.length ? `New in it: ${spans(more)}.` : ''].filter(Boolean).join(' '));
    add('tempo', 'Same tempo', off < 1 ? 'pass' : far ? 'fail' : 'warn', off < 0.25 ? 'It has the tempo of your recording' : `${off < 1 ? off.toFixed(1) : Math.round(off)} % ${pace > 1 ? 'faster' : 'slower'} than your recording${off < 1 ? '' : far ? '. The words follow it, but the original singer does not sound natural on it any more. Use the other version, or choose "Music only" as the sound of the video.' : '. The words and the singer follow it.'}`);
    add('harmony', 'Fits the singer', fits, fits === 'fail' ? `${key}The original singer sounds out of tune on it. Use the other version, or choose "Music only" as the sound of the video.` : fits === 'unknown' ? 'Too few notes are sung to compare. Listen whether the singer sounds in tune.' : fits === 'pass' ? 'It keeps the harmonies that the singer sings to' : 'In places it leaves the harmonies of your recording. Listen whether the singer still sounds in tune.');
  }
  for (const w of m.warnings ?? []) add('ace', 'ACE Music note', 'warn', w);
  return { verdict: worst(checks), checks, loudness: m.integrated, truePeak: m.truePeak, duration: m.duration, ...(m.fit && { fit: m.fit }) };
}
export const unreadable = (why: string): Qc => ({ verdict: 'fail', checks: [{ id: 'integrity', label: 'File integrity', status: 'fail', detail: why }] });
/** Whether one verdict is better than another. */
export const better = (a: Qc['verdict'], b: Qc['verdict']) => { const order = ['pass', 'warn', 'fail']; return order.indexOf(a) < order.indexOf(b); };
/** Whether one version comes closer to the recording than another. What is missing counts in the score already. One percent of tempo weighs as much as a tenth of it, another key as much as a third. */
export function closer(a: Qc, b: Qc | null | undefined): boolean {
  if (!b) return true; if (!a.fit || !b.fit) return better(a.verdict, b.verdict); if ((a.verdict === 'fail') !== (b.verdict === 'fail')) return b.verdict === 'fail';
  const near = ({ score, pace, up, added, unsung }: Fitting) => score - 10 * Math.abs(pace - 1) - (up ? 1 : 0) - added.reduce((s, [x, y]) => s + y - x, 0) / 60 - unsung / 20; return near(a.fit) > near(b.fit);
}
/** The version that comes closest to the recording, of those that have been compared with it. */
export const closest = <T extends { qc: Qc | null }>(versions: T[]) => versions.reduce<T | undefined>((best, v) => (v.qc && (!best || closer(v.qc, best.qc)) ? v : best), undefined);
/** The version that a song goes on with when `done` gets ready: of this one and the one in use, the one that comes closer to the recording. Two can be worked on at the same time. So if `done` is the one in use, later ones may have been ready before it, and they count too. Whatever was passed over before that stays out of it. What was made in the other way, or from another recording, cannot be compared and gives way. */
export const goOnWith = <T extends { id: string; version_no: number; source_asset_id: string | null; qc: Qc | null }>(ready: T[], use: T, done: T): T =>
  closest([use, ...ready.filter((v) => v.id === done.id || (use.id === done.id && v.version_no > done.version_no))].filter((v) => v.qc?.fit && v.source_asset_id === done.source_asset_id)) ?? done;
/** The same moment of a song, in the recording and in music that was made again from it. `share` is how far into the recording a second of the new music is, and `place` is the way back. Inside a part that only one of them has, it is the next moment that is in both. */
export function moments(same: NonNullable<Fitting['same']>, recording: number, made: number): { share: (t: number) => number; place: (share: number) => number } {
  const over = (k: 0 | 2, end: number) => (t: number) => { const j = k ? 0 : 2, x = same.find((s) => t < s[k + 1]), z = same.at(-1)!; return x ? x[j] + Math.max(0, (t - x[k]) / (x[k + 1] - x[k])) * (x[j + 1] - x[j]) : Math.min(end, z[j + 1] + t - z[k + 1]); }, there = over(0, made), back = over(2, recording);
  return { share: (t) => back(t) / recording, place: (share) => there(share * recording) };
}
export const worst = (checks: QcCheck[]): Qc['verdict'] => (checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass');
