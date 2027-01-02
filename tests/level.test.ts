/** Without the voice the music is softer than the song was. It is raised to the same loudness, and nothing in it is cut off or moved. */
import { describe, expect, it, test } from 'vitest';
import { CEILING, liftFor, raise } from '../src/shared/level.ts';
import { measure } from '../src/shared/measure.ts';

const RATE = 44100, dB = (x: number) => 20 * Math.log10(x);
/** A band with a hard drum hit every half second over a softer chord. */
function band(seconds = 20, chord = 0.1, hit = 0.55): Float32Array[] {
  return [0, 1].map((c) => Float32Array.from({ length: seconds * RATE }, (_, i) => { const t = i / RATE, k = t % 0.5; return chord * (Math.sin(2 * Math.PI * (220 + c) * t) + 0.5 * Math.sin(2 * Math.PI * 331 * t)) + hit * Math.exp(-k * 30) * Math.sin(2 * Math.PI * (70 + 90 * Math.exp(-k * 40)) * k); }));
}
const with_ = (music: Float32Array[], level: number) => music.map((c) => c.map((v, i) => v + level * Math.sin(2 * Math.PI * 700 * (i / RATE)) * (0.6 + 0.4 * Math.sin(i / 9000)))), copy = (x: Float32Array[]) => x.map((c) => c.slice());

describe('how much the music is raised', () => {
  it.each<[string, number, number, number, number]>([
    ['as much as it is softer, if there is room', -14, -18, -9, 4], ['peaks are held by 4 dB at the most', -8, -14, -1.5, 4.5], ['never by more than 6 dB, so that a soft passage does not bring up noise', -14, -25, -12, 6], ['a difference that nobody hears is left alone', -14, -14.4, -6, 0],
    ['music that is louder already is not turned down', -16, -14, -3, 0], ['silence stays silent', -14, -Infinity, -Infinity, 0], ['a song that could not be measured changes nothing', NaN, -18, -6, 0], ['music with peaks far over the limit stays as it is', -7, -9, 4.5, 0],
  ])('%s', (_, song, music, peak, want) => { expect(liftFor(song, music, peak)).toBeCloseTo(want, 5); });
});

test('the music gets as loud as the song, and no peak goes over the limit, not even between two samples', () => {
  const music = band(), song = measure(with_(music, 0.3), RATE), before = measure(music, RATE), db = liftFor(song.integrated, before.integrated, before.truePeak); expect(db).toBeGreaterThan(3); expect(before.truePeak + db).toBeGreaterThan(CEILING + 1); // it really has to hold peaks
  raise(music, RATE, db); const after = measure(music, RATE); expect(Math.abs(after.integrated - song.integrated)).toBeLessThan(1); expect(after.truePeak).toBeLessThanOrEqual(CEILING + 0.1); expect(after.flat).toBe(0);
});

test('nothing is moved, and between the peaks everything is louder by the same amount', () => {
  const was = band(), now = copy(was); raise(now, RATE, 5); expect(now.map((c) => c.length)).toEqual(was.map((c) => c.length)); let between = 0, most = -99, jump = 0, apart = 0, last = -9, before = 0;
  for (let i = 0; i < was[0].length; i++) {
    if (Math.abs(was[0][i]) < 0.02) continue; const g = dB(now[0][i] / was[0][i]); most = Math.max(most, g); if ((i / RATE) % 0.5 > 0.4 && (i / RATE) % 0.5 < 0.49) between = Math.max(between, Math.abs(g - 5)); if (i === last + 1) jump = Math.max(jump, Math.abs(g - before)); last = i; before = g;
    if (Math.abs(was[1][i]) >= 0.02) apart = Math.max(apart, Math.abs(dB(now[1][i] / was[1][i]) - g));
  }
  expect(between, 'shortly before the next hit').toBeLessThan(0.3); expect(most).toBeLessThan(5.001); expect(jump, 'a sudden step could be heard as a click').toBeLessThan(0.05); expect(apart, 'both sides go together, so that nothing wanders in the picture').toBeLessThan(0.001);
});

test('a held tone stays clean', () => {
  const x = Float32Array.from({ length: 4 * RATE }, (_, i) => 0.7 * Math.sin((2 * Math.PI * 441 * i) / RATE)); raise([x], RATE, 4); const part = (hz: number) => { let a = 0, b = 0; for (let i = 2 * RATE; i < 3 * RATE; i++) { a += x[i] * Math.sin((2 * Math.PI * hz * i) / RATE); b += x[i] * Math.cos((2 * Math.PI * hz * i) / RATE); } return dB((2 * Math.hypot(a, b)) / RATE); };
  expect(part(441)).toBeCloseTo(CEILING, 0); for (const h of [2, 3, 4, 5]) expect(part(441 * h) - part(441), `overtone ${h}`).toBeLessThan(-55);
});

test('a peak right at the start or the end is held as well, and a very short piece works', () => { const x = new Float32Array(RATE).map((_, i) => (i < 40 || i > RATE - 40 ? 0.9 : 0.01) * Math.sin(i * 0.9)); raise([x], RATE, 6); expect(Math.max(...x.slice(0, 60).map(Math.abs), ...x.slice(-60).map(Math.abs))).toBeLessThan(10 ** (CEILING / 20) + 0.01); const y = new Float32Array(3).fill(0.9); raise([y], RATE, 6); expect(Math.max(...y)).toBeLessThan(0.9); });
