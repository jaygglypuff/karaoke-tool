/** The text that ACE Music follows, in the length and the words it wants. The screens use this too, so it needs no library. */

/** What ACE Music's connector takes as a style, in characters, and how much of it an arrangement may use: the rest is for the singer and for what to avoid. */
export const STYLE_MAX = 1000, STYLE_ROOM = 820;
const FOR_VOICE = 80;
export const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max + 1).replace(/\s+\S*$/, '').slice(0, max)).replace(/[\s,;:.]+$/, '');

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
