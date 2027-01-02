import { clock } from './pcm.ts';
import type { Qc, QcCheck } from './types.ts';
/** How music that was made again was laid on the recording it was made from. */
export interface Fitting {
  /** Seconds by which the whole file came late. */ moved: number; /** The most that it still ran ahead or behind after that, which was evened out. */ evened: number;
  /** False if the beats could not show its place. */ sure: boolean; /** Seconds of the recording, at its ends, that have no new music. */ short: number;
  /** How well the original singer fits it, as a share of how well they fit their own music. Null if too few notes are sung. */ harmony: number | null;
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
  /** Set if it was made again from the music of the recording, for the original singer. */ fit?: Fitting;
}
/** Technical checks. They find broken files, not bad music: a person still has to listen. */
export function grade(m: Measured): Qc {
  const checks: QcCheck[] = [], add = (id: string, label: string, status: QcCheck['status'], detail: string) => checks.push({ id, label, status, detail });
  add('integrity', 'File integrity', m.errors ? 'warn' : 'pass', m.errors ? `${m.errors} decoding errors` : 'Decodes from start to end without errors');
  if (m.expected) {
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
    const { moved, evened, sure, short, harmony: h } = m.fit;
    add('timing', 'In step with your recording', !sure || short > 0.5 ? 'warn' : 'pass', !sure ? 'The beats do not show where it belongs, so it starts where your recording starts. Listen whether the singer is in step.' : short > 0.5 ? `For about ${Math.round(short)} s at the beginning or the end of your recording there is no new music` : [Math.abs(moved) >= 0.1 ? `It came ${Math.abs(moved).toFixed(1)} s ${moved > 0 ? 'late' : 'early'} and was moved into place` : 'It starts where your recording starts', evened >= 0.01 ? `. Where it ran up to ${Math.round(evened * 1000)} ms ahead or behind, that was evened out.` : ''].join(''));
    add('harmony', 'Fits the singer', h === null ? 'unknown' : h >= 0.7 ? 'pass' : h >= 0.35 ? 'warn' : 'fail', h === null ? 'Too few notes are sung to compare. Listen whether the singer sounds in tune.' : h >= 0.7 ? 'It keeps the harmonies that the singer sings to' : h >= 0.35 ? 'In places it leaves the harmonies of your recording. Listen whether the singer still sounds in tune.' : 'It has other harmonies than your recording, so the singer sounds out of tune. Use the other version, or generate again.');
  }
  for (const w of m.warnings ?? []) add('ace', 'ACE Music note', 'warn', w);
  return { verdict: worst(checks), checks, loudness: m.integrated, truePeak: m.truePeak, duration: m.duration };
}
export const unreadable = (why: string): Qc => ({ verdict: 'fail', checks: [{ id: 'integrity', label: 'File integrity', status: 'fail', detail: why }] });
/** Whether one verdict is better than another. */
export const better = (a: Qc['verdict'], b: Qc['verdict']) => { const order = ['pass', 'warn', 'fail']; return order.indexOf(a) < order.indexOf(b); };
export const worst = (checks: QcCheck[]): Qc['verdict'] => (checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass');
