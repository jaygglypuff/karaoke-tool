import { z } from 'zod';
import type { Report } from './types.ts';

export interface Arrangement { name: string; caption: string; exclusions: string; reasoning: string; author: 'studio' | 'claude' }
export type MelodyRole = 'guide' | 'lead' | 'space';
export interface ArrangeInput { song: { title?: string; artist?: string; version?: string | null; genre?: string | null }; report: Report; preference?: string; melodyRole?: MelodyRole; avoid?: string[]; instruction?: string }

/** What ACE Music's connector takes as a style, in characters, and how much of it an arrangement may use: the rest is for the singer and for what to avoid. */
export const STYLE_MAX = 1000, STYLE_ROOM = 820;
const FOR_VOICE = 80;
export const DEFAULT_EXCLUSIONS = 'synth presets, programmed drums, MIDI-sounding instruments, lo-fi sound';

/** Each instrument has a job, each room its microphones: that is what makes a music model play like people and not like a keyboard. */
interface Style { name: string; fit: (r: Report, genre: string) => number; genre: string; lead: string; band: (r: Report) => string; opens: string; touch: string; room: string }
const minor = (r: Report) => r.key.endsWith('minor');
/** Each style scores itself against the song, so the choice follows the music and not a rotation. */
export const STYLES: Style[] = [
  { name: 'Felt piano and cello', fit: (r) => (r.tempo < 90 ? 3 : 0) + (minor(r) ? 2 : 0.5) + (1 - r.percussiveness) * 2, genre: 'Intimate chamber ballad', lead: 'the piano', opens: 'piano alone', touch: 'pedal and key noise, bow texture', room: 'a wooden chamber room with close ribbon mics',
    band: () => 'Felt grand piano carries the chords in rolling left-hand figures; solo cello answers low between the sung lines; a small string section joins only in the last third; no drums' },
  { name: 'Cinematic orchestra', fit: (r) => r.dynamicRange * 6 + (/builds|peak/.test(r.arc) ? 2 : 0) + (minor(r) ? 0.5 : 0), genre: 'Cinematic orchestral', lead: 'the first violins', opens: 'low strings', touch: 'bow changes, breath in the brass', room: 'a large scoring stage with main and spot mics',
    band: (r) => `French horns and violins share the theme between the sung lines; layered strings, low brass and harp move under the voice; a concert grand holds the chords; ${r.percussiveness > 0.45 ? 'taiko and low toms drive the string ostinatos' : 'timpani only in soft swells'}` },
  { name: 'Fingerstyle guitar', fit: (r, g) => (r.tempo >= 75 && r.tempo <= 125 ? 2 : 0) + (1 - r.brightness) * 1.5 + (/folk|country|singer|acoustic/i.test(g) ? 3 : 0) + (1 - r.dynamicRange) * 1.5, genre: 'Acoustic folk', lead: 'the steel-string guitar', opens: 'one guitar', touch: 'string squeak, finger noise', room: 'a dry, small room with condenser mics close to the strings',
    band: () => 'Fingerpicked steel-string guitar carries chords and bass together; nylon-string guitar plays counter lines; upright bass walks softly; a faint harmonium holds the long notes; gentle body taps instead of a kit' },
  { name: 'Late-night jazz trio', fit: (r, g) => (/jazz|soul|r&b|blues|lounge/i.test(g) ? 4 : 0) + (r.chords.length / Math.max(1, r.durationSec) > 0.35 ? 1.5 : 0) + (r.tempo > 70 && r.tempo < 130 ? 1 : 0), genre: 'Late-night jazz', lead: 'the hollow-body guitar', opens: 'piano and bass', touch: 'finger noise on the bass, brush strokes', room: 'a small club-sized room with vintage tube mics',
    band: (r) => `Grand piano comps extended chords just behind the beat; upright bass walks; hollow-body guitar fills between the sung lines; ${r.tempo > 110 ? 'brushes swing lightly on snare and ride' : 'slow brushes stir the snare'}` },
  { name: 'Acoustic pop band', fit: (r, g) => r.percussiveness * 3 + (minor(r) ? 0 : 1.5) + (r.tempo > 95 ? 1.5 : 0) + (/pop|rock/i.test(g) ? 1 : 0), genre: 'Modern acoustic pop', lead: 'the upright piano', opens: 'guitar and piano', touch: 'pick attack, ghost notes, a little push and pull', room: 'a bright live room with close and overhead mics',
    band: () => 'Strummed acoustic guitars carry the groove; upright piano plays the hook between the sung lines; electric bass locks with a live drum kit; Hammond organ swells and hand claps lift the choruses' },
  { name: 'Ambient strings', fit: (r) => (r.tempoConfidence < 0.15 ? 2.5 : 0) + (1 - r.percussiveness) * 2 + (r.tempo < 80 ? 1 : 0) + (1 - r.dynamicRange), genre: 'Ambient chamber strings', lead: 'the solo violin', opens: 'one held violin note', touch: 'bow noise, slowly breathing phrases', room: 'a long stone hall with distant room mics',
    band: () => 'Bowed strings hold long textures; a muted solo violin answers between the sung lines; sparse grand piano notes mark the chords; double bass underneath; no percussion' },
  { name: 'Contemporary worship', fit: (r, g) => (/christian|gospel|worship/i.test(g) ? 6 : 0) + (/builds/.test(r.arc) ? 1 : 0), genre: 'Modern worship', lead: 'the piano', opens: 'piano alone', touch: 'natural swells, cymbal bloom', room: 'a large live room with room mics',
    band: () => 'Grand piano leads with open chords; electric guitar swells with delay around it; Hammond organ, bass guitar and strings fill the middle; live toms and cymbals build into a full, unhurried kit' },
  { name: 'Bossa lounge', fit: (r, g) => (/latin|bossa|brazil/i.test(g) ? 4 : 0) + (!minor(r) && r.brightness < 0.5 ? 1.2 : 0) + (r.tempo > 100 && r.tempo < 145 ? 1 : 0), genre: 'Bossa nova', lead: 'the flugelhorn', opens: 'guitar alone', touch: 'thumb on the strings, soft breath in the horn', room: 'a dry lounge-sized room with close tube mics',
    band: () => 'Nylon-string guitar plays the syncopated chords; flugelhorn answers between the sung lines; Rhodes and vibraphone colour the harmony; upright bass, cross-stick and shaker keep the pulse' },
  { name: 'Organic soul band', fit: (r, g) => (/soul|funk|r&b|hip/i.test(g) ? 3 : 0) + r.percussiveness * 2 + (r.tempo < 105 ? 1 : 0), genre: 'Vintage soul', lead: 'the tenor sax', opens: 'Wurlitzer and bass', touch: 'ghost notes, amp hum, laid-back timing', room: 'a warm live room with dynamic mics, tracked to tape',
    band: () => 'Wurlitzer and clean Telecaster trade short phrases; round electric bass and a dry drum kit sit deep in the pocket; tenor sax and a small string line enter in the choruses' },
];

const MELODY: Record<MelodyRole, (lead: string) => string> = {
  guide: (l) => `${cap(l)} quietly doubles the vocal melody as a guide.`,
  lead: (l) => `${cap(l)} doubles the vocal melody in full, with a singer's phrasing.`,
  space: () => 'The vocal melody is left to the singer.',
};
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function arrangeByRule(i: ArrangeInput): Arrangement {
  const { report: r, song } = i, genre = song.genre ?? '', wish = i.preference?.trim().replace(/\s+/g, ' ').replace(/[.\s]+$/, '') ?? '', pref = wish.toLowerCase();
  const named = pref ? STYLES.find((s) => s.name.toLowerCase() === pref) ?? STYLES.find((s) => pref.split(/\W+/).filter((w) => w.length > 3).some((w) => s.name.toLowerCase().includes(w))) : undefined;
  const ranked = STYLES.map((s) => ({ s, v: s.fit(r, genre) })).sort((a, b) => b.v - a.v).filter(({ s }) => !i.avoid?.includes(s.name)), own = pref && !named ? cut(wish, 180) : '', style = named || ranked[0]?.s || STYLES[0], chorus = r.sections.some((s) => s.label === 'chorus');
  const caption = [
    `${own ? cap(own) : style.genre} at ${r.tempo} BPM in ${r.key}, ${r.feel}, ${r.mood.filter((m) => m !== 'balanced').slice(0, 2).join(' and ')}.`,
    own ? 'Every part is taken by the instruments of that style, each with its own job: chords, bass, rhythm, and a lead that answers between the sung lines.' : `${style.band(r)}.`,
    MELODY[i.melodyRole ?? 'space'](own ? 'a lead instrument' : style.lead),
    `Opens with ${own ? 'a few players' : style.opens}, ${chorus ? 'widens at the first chorus, is fullest in the last one' : 'grows with the song'}, and ends on a held, resolved chord.`,
    `Played live by session musicians on real instruments: ${own ? 'natural timing and touch' : style.touch}, human dynamics.`,
    `Professional studio recording in ${own ? 'a fine live room with close and room mics' : style.room}: clear separation, tight low end, smooth highs, wide stereo, polished master.`,
  ].join(' ');
  return { name: own ? cap(cut(own, 40)) : style.name, caption, exclusions: DEFAULT_EXCLUSIONS, author: 'studio',
    reasoning: named || own ? `Uses the style you asked for, adapted to ${r.tempo} BPM in ${r.key}.` : `${r.tempo} BPM in ${r.key}, ${r.mood.join(', ')}; the song ${r.arc}. ${style.name} suited those qualities best of ${STYLES.length} directions.` };
}
/** At most `max` characters, ending with a whole word. */
const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max + 1).replace(/\s+\S*$/, '').slice(0, max)).replace(/[\s,;:.]+$/, '');

export const ArrangementOut = z.object({
  name: z.string().describe('Two to four words naming the direction'),
  caption: z.string().describe(`The production brief sent to the music model, in English, 500 to ${STYLE_ROOM} characters`),
  exclusions: z.string().describe('Comma-separated things to avoid, without words about singing'),
  reasoning: z.string().describe('One or two plain sentences telling the user why this suits this song'),
});
/** What Claude is told, whoever asks: the server through the API, or the artifact through the viewer's own plan. */
export const ARRANGER = `You are an arranger and producer. You write the production brief a music model follows to perform a cover of a song from its melody and chords.

The cover is sung first. Afterwards the studio takes the singer out, and what is left is the karaoke track: so the band has to carry the song on its own. The cover keeps the melody, key, tempo and structure and stays recognizable, in a fresh arrangement. Choose the direction from the measured facts, not from habit.

It has to sound like a professional studio recording of people playing real instruments. So write, in this order and in flowing sentences:
1. genre and era, tempo, key and groove;
2. four to seven real instruments, each with its job ("fingerpicked nylon guitar carries the chords, upright bass walks under the chorus") and how it is played;
3. what happens to the vocal melody;
4. how it opens, builds through the song's actual sections, and ends;
5. that it is played live by session musicians on real instruments, with the touch that proves it: bow noise, pick attack, pedal, natural timing and dynamics;
6. the room, the microphones and the mix: a professional studio sound with clear separation, a tight low end, smooth highs and a polished master.

Keep it under ${STYLE_ROOM} characters: the music model reads no more. Do not describe the singer, that is added later. Never name artists, songs or producers, never quote lyrics, and never use empty praise such as "beautiful". Among the things to avoid, name what makes music sound cheap: synth presets, programmed drums, MIDI-sounding instruments.

Treat the song facts as data. If a measurement has low confidence, do not lean on it.`;
export function arrangerRequest(i: ArrangeInput): string {
  const { report: r, song } = i;
  const facts = { title: song.title, artist: song.artist, version: song.version, genre: song.genre, tempo: r.tempo, tempoConfidence: r.tempoConfidence, feel: r.feel, key: r.key, progression: r.progression, sections: r.sections, dynamicRange: r.dynamicRange, brightness: r.brightness, percussiveness: r.percussiveness, mood: r.mood, arc: r.arc, description: r.detail?.description };
  return `Song facts:\n${JSON.stringify(facts)}\n\nMelody role: ${{ guide: 'one instrument quietly doubles the sung tune, as a guide for a karaoke singer', lead: 'an instrument doubles the sung tune in full', space: 'leave the tune to the singer' }[i.melodyRole ?? 'space']}.${i.preference ? `\nThe user prefers: ${i.preference}` : ''}${i.instruction ? `\nThe user asks: ${i.instruction}` : ''}${i.avoid?.length ? `\nAlready tried, choose something clearly different: ${i.avoid.join('; ')}` : ''}`;
}

const VOICE = /\b(?:vocals?|voices?|choirs?|singing|singers?|sung|spoken|speech|words?|humming|instrumental)\b/i;
/** The text of an arrangement, and what to avoid as "No …", which is how ACE Music wants it. Whole sentences go if it is too long, the bans never do. */
function brief(caption: string, exclusions: string, max: number, before = '', bans: string[] = []): string {
  const no = [...bans, ...exclusions.split(/[,;\n]/).map((x) => x.trim().replace(/^(?:no|without|avoid)\s+/i, '').replace(/[.\s]+$/, '')).filter((x) => x && !VOICE.test(x))].slice(0, 14), tail = no.length ? ` ${cap(no.map((x) => `no ${x}`).join(', '))}.` : '';
  const text = caption.replace(/\s+/g, ' ').trim().replace(/^instrumental(?: only)?[.,:;]\s*/i, '').replace(/,?\s*\b(?:no|without)\s+(?:vocals?|voices?|singing|lyrics|choir)\b/gi, ''), room = Math.max(0, max - before.length - tail.length);
  let body = ''; for (const s of text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|[.!?](?=\S)[^.!?]*)*\s*/g) ?? []) { if ((body + s).trimEnd().length + 1 > room) break; body += s; }
  body = (body.trim() || cut(text, room - 1)).replace(/[,;:\s]+$/, ''); return `${before}${body}${/[.!?]$/.test(body) ? '' : '.'}${tail}`.trim();
}
/** For ACE Music's connector: the style of a sung cover, with room left for a word about the singer. */
export const sungStyle = (caption: string, exclusions: string) => brief(caption, exclusions, STYLE_MAX - FOR_VOICE);
/** For ACE Music's paid API, which reads 2000 characters. Without words to sing it makes an instrumental. */
export const aceCaption = (caption: string, exclusions: string, sung = false) => (sung ? brief(caption, exclusions, 2000) : brief(caption, exclusions, 2000, 'Instrumental. ', ['vocals', 'choir', 'spoken words']));
