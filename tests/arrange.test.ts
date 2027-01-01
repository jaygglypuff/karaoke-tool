/** What ACE Music is asked to play: real instruments with jobs, a studio sound, and short enough to be read whole. */
import { describe, expect, test } from 'vitest';
import { arrangeByRule, ARRANGER, arrangerRequest, STYLES, type MelodyRole } from '../src/shared/arrange.ts';
import { aceCaption, STYLE_ROOM, sungStyle } from '../src/shared/style.ts';
import type { Report } from '../src/shared/types.ts';

const report: Report = { durationSec: 231, tempo: 104, tempoConfidence: 0.8, feel: 'steady, moderately driving', key: 'F# minor', keyConfidence: 0.8, chords: [], progression: ['F#m', 'D', 'A', 'E'], sections: [{ start: 0, end: 14, label: 'intro', energy: 0.3 }, { start: 14, end: 44, label: 'verse', energy: 0.5 }, { start: 44, end: 74, label: 'chorus', energy: 0.9 }, { start: 180, end: 215, label: 'chorus', energy: 1 }], energy: [], dynamicRange: 0.4, loudness: -9, brightness: 0.5, percussiveness: 0.5, mood: ['bittersweet', 'determined'], arc: 'builds steadily towards its last chorus', vocalShare: 0.7 };
const write = (name: string, melodyRole?: MelodyRole, more: object = {}) => arrangeByRule({ song: { title: 'X' }, report, preference: name, melodyRole, ...more });

describe('the built-in arrangement', () => {
  test.each(STYLES.map((s) => s.name))('%s asks for real players in a real studio, and fits', (name) => {
    for (const role of ['guide', 'lead', 'space'] as const) {
      const a = write(name, role), sent = `Female lead vocal, close and clear. ${sungStyle(a.caption, a.exclusions)}`; expect(a.name).toBe(name); expect(a.caption.length, a.caption).toBeLessThanOrEqual(STYLE_ROOM); expect(sent.length).toBeLessThanOrEqual(1000); expect(sungStyle(a.caption, a.exclusions), 'nothing was cut off').toContain(a.caption);
      expect(a.caption).toMatch(/104 BPM/); expect(a.caption).toMatch(/F# minor/); expect(a.caption).toMatch(/real instruments/); expect(a.caption).toMatch(/studio/i); expect(a.caption).toMatch(/mics?\b/); expect(a.caption).not.toMatch(/instrumental|synth|MIDI|lo-fi/i); expect(a.exclusions).toMatch(/synth/); expect(a.exclusions).toMatch(/MIDI/); expect(`${a.caption} ${a.exclusions}`).not.toMatch(/\.\s*\.|\s{2}|undefined/);
    }
  });
  test('the singer keeps the tune unless the user asked for a guide', () => { expect(write(STYLES[0].name).caption).toMatch(/left to the singer/); expect(write(STYLES[0].name, 'guide').caption).toMatch(/doubles the vocal melody/); });
  test('a wish that is no style of ours is passed on first', () => { const a = write('mariachi with trumpets'); expect(a.caption).toMatch(/^Mariachi with trumpets/); expect(a.caption.length).toBeLessThanOrEqual(STYLE_ROOM); });
  test('a very long wish does not push out the sound', () => { const a = write(`something ${'very '.repeat(50)}special`); expect(a.caption.length).toBeLessThanOrEqual(STYLE_ROOM); expect(a.caption).toMatch(/real instruments/); });
});

describe('the text for ACE Music', () => {
  test('with a singer: nothing that forbids singing, and bans written the way ACE Music wants them', () => {
    expect(sungStyle('Instrumental. Warm soul at 92 BPM. Rhodes and bass.', 'vocals, choir words, spoken word, generic synth presets, abrupt ending')).toBe('Warm soul at 92 BPM. Rhodes and bass. No generic synth presets, no abrupt ending.');
    expect(sungStyle('Warm soul, no vocals, just a band.', '')).toBe('Warm soul, just a band.'); expect(sungStyle('Folk', 'no drums, without reverb')).toBe('Folk. No drums, no reverb.');
  });
  test('a text that is too long loses whole sentences, never the bans', () => {
    const s = sungStyle(`${'Brushed drums keep a slow pulse. '.repeat(60)}`, 'synths, MIDI sounds'); expect(s.length).toBeLessThanOrEqual(920); expect(s).toMatch(/pulse\. No synths, no MIDI sounds\.$/); const one = sungStyle('x'.repeat(3000), 'synths'); expect(one.length).toBeLessThanOrEqual(920); expect(one).toMatch(/No synths\.$/);
  });
  test('without a singer: it says so first, and the limit of the API is kept', () => {
    expect(aceCaption('Warm soul at 92 BPM.', 'synths')).toBe('Instrumental. Warm soul at 92 BPM. No vocals, no choir, no spoken words, no synths.'); expect(aceCaption('Instrumental. Warm soul.', 'vocals, synths')).toBe('Instrumental. Warm soul. No vocals, no choir, no spoken words, no synths.');
    const c = aceCaption('Rolling toms. '.repeat(400), 'vocals, drums'); expect(c.length).toBeLessThanOrEqual(2000); expect(c).toMatch(/No vocals, no choir, no spoken words, no drums\.$/); expect(aceCaption('Warm soul at 92 BPM.', 'synths', true)).toBe('Warm soul at 92 BPM. No synths.');
  });
  test('Claude is told the same: a sung take, real instruments, a studio sound and the length that fits', () => {
    expect(ARRANGER).toMatch(/sung/); expect(ARRANGER).toMatch(/real instruments/i); expect(ARRANGER).toMatch(/studio/i); expect(ARRANGER).toMatch(new RegExp(String(STYLE_ROOM))); expect(ARRANGER).not.toMatch(/starts with "Instrumental/); expect(arrangerRequest({ song: {}, report })).toMatch(/leave the tune to the singer/);
  });
});
