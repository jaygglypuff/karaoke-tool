import { env } from '../env.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { getJson, UserError } from '../util.ts';

export interface Candidate {
  id: string; title: string; artist: string; album?: string; year?: number; durationSec?: number; genre?: string; artworkUrl?: string; isrc?: string;
  version: string; origin: string; url?: string; score: number; reasons: string[];
}
export interface Query { title: string; artist?: string; album?: string; year?: number; version?: string; durationSec?: number }

const KINDS: [string, RegExp][] = [
  ['karaoke or tribute', /karaoke|tribute|made famous|in the style of|originally performed|cover version|backing track/i],
  ['live', /\blive\b|concert|unplugged|mtv/i], ['acoustic', /acoustic|stripped/i], ['remix', /remix|\bmix\b|rework|bootleg/i], ['instrumental', /instrumental/i],
  ['demo', /\bdemo\b/i], ['radio edit', /radio edit|single edit/i], ['sped up or slowed', /sped up|slowed|nightcore/i], ['orchestral', /symphon|orchestra/i], ['duet or featured artist', /\bduet\b|\bwith\b .+|\bfeat\.?|\bft\.?/i],
];
export const versionOf = (t: string) => KINDS.find(([, re]) => re.test(t))?.[0] ?? 'studio';
export const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[([].*?[)\]]/g, ' ').replace(/\b(feat|ft)\b.*$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function similar(a: string, b: string) {
  const x = norm(a), y = norm(b); if (!x || !y) return 0; if (x === y) return 1;
  const g = (s: string) => { const m = new Map<string, number>(); const p = ` ${s} `; for (let i = 0; i < p.length - 1; i++) { const k = p.slice(i, i + 2); m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const A = g(x), B = g(y); let n = 0, t = 0; for (const v of A.values()) t += v; for (const [k, v] of B) { t += v; n += Math.min(v, A.get(k) ?? 0); } return (2 * n) / t;
}
export function rank(query: Query, found: Omit<Candidate, 'score' | 'reasons'>[]): Candidate[] {
  const want = query.version ? versionOf(query.version) : versionOf(query.title);
  const out = found.map((c, i) => {
    const t = similar(query.title, c.title), a = query.artist ? similar(query.artist, c.artist) : 0.7, reasons: string[] = [];
    let s = 0.5 * t + 0.35 * a;
    if (c.version === want) s += 0.1; else { s -= c.version.startsWith('karaoke') ? 0.4 : 0.15; reasons.push(`${c.version} version`); }
    if (query.album && c.album) s += similar(query.album, c.album) > 0.7 ? 0.05 : -0.03;
    if (query.year && c.year) s += query.year === c.year ? 0.05 : -0.03;
    if (query.durationSec && c.durationSec) { const d = Math.abs(query.durationSec - c.durationSec); if (d < 3) { s += 0.05; reasons.push('length matches'); } else if (d > 15) { s -= 0.1; reasons.push(`${Math.round(d)} s ${c.durationSec > query.durationSec ? 'longer' : 'shorter'}`); } }
    if (t === 1) reasons.push('title matches'); if (query.artist && a === 1) reasons.push('artist matches');
    return { ...c, score: Math.round(Math.max(0, Math.min(1, s + 0.05 - i * 0.0005)) * 1000) / 1000, reasons };
  }).sort((x, y) => y.score - x.score);
  const seen: Candidate[] = [];
  for (const c of out) { // the same recording is often listed by several albums and services
    const same = seen.find((o) => norm(o.title) === norm(c.title) && norm(o.artist) === norm(c.artist) && o.version === c.version && (!o.durationSec || !c.durationSec || Math.abs(o.durationSec - c.durationSec) < 4));
    if (!same) seen.push(c); else { same.isrc ??= c.isrc; same.durationSec ??= c.durationSec; same.album ??= c.album; same.year = Math.min(same.year ?? 9999, c.year ?? 9999) === 9999 ? undefined : Math.min(same.year ?? 9999, c.year ?? 9999); }
  }
  return seen.filter((c) => c.score > 0.45).slice(0, 12);
}
/** Only when one recording clearly stands out. Otherwise a person chooses. */
export function clearWinner(list: Candidate[], query: Query): Candidate | null {
  const [a, b] = list;
  if (!a || a.score < 0.9 || !query.artist) return null;
  return !b || a.score - b.score >= 0.08 ? a : null;
}

async function itunes(query: Query): Promise<Omit<Candidate, 'score' | 'reasons'>[]> {
  const j = await getJson(`https://itunes.apple.com/search?${new URLSearchParams({ term: [query.title, query.artist, /studio|original|album/i.test(query.version ?? '') ? '' : query.version].filter(Boolean).join(' '), entity: 'song', limit: '25' })}`);
  return j.results.map(fromItunes);
}
const fromItunes = (r: any) => ({
  id: `itunes:${r.trackId}`, title: r.trackName, artist: r.artistName, album: r.collectionName, year: r.releaseDate ? +r.releaseDate.slice(0, 4) : undefined, durationSec: r.trackTimeMillis ? r.trackTimeMillis / 1000 : undefined,
  genre: r.primaryGenreName, artworkUrl: r.artworkUrl100?.replace('100x100', '600x600'), version: versionOf(`${r.trackName} ${/live|unplugged|acoustic|karaoke|tribute/i.test(r.collectionName ?? '') ? r.collectionName : ''}`), origin: 'Apple Music', url: r.trackViewUrl,
});
/** MusicBrainz answers one question a second, so they wait in line here. */
let line: Promise<unknown> = Promise.resolve();
const brainz = (path: string): Promise<any> => { const answer = line.then(() => getJson(`https://musicbrainz.org/ws/2/${path}`, { headers: { 'user-agent': 'KaraokeCoverStudio/1.0 (self-hosted application)' } }, 8000)); line = answer.then(() => {}, () => {}).then(() => sleep(env.test ? 10 : 1100)); return answer; };
async function musicbrainz(query: Query): Promise<Omit<Candidate, 'score' | 'reasons'>[]> {
  const esc = (s: string) => `"${s.replace(/["\\]/g, ' ')}"`;
  const j = await brainz(`recording?${new URLSearchParams({ query: `recording:${esc(query.title)}${query.artist ? ` AND artist:${esc(query.artist)}` : ''}`, fmt: 'json', limit: '15' })}`);
  return (j.recordings ?? []).map((r: any) => ({
    id: `mb:${r.id}`, title: r.title, artist: (r['artist-credit'] ?? []).map((a: any) => a.name + (a.joinphrase ?? '')).join(''), album: r.releases?.[0]?.title, year: r['first-release-date'] ? +r['first-release-date'].slice(0, 4) : undefined,
    durationSec: r.length ? r.length / 1000 : undefined, isrc: r.isrcs?.[0], version: versionOf(`${r.title} ${r.disambiguation ?? ''}`), origin: 'MusicBrainz', url: `https://musicbrainz.org/recording/${r.id}`,
  }));
}
export async function search(query: Query): Promise<{ candidates: Candidate[]; unavailable: string[] }> {
  const names = ['Apple Music', 'MusicBrainz'], res = await Promise.allSettled([itunes(query), musicbrainz(query)]);
  const unavailable = names.filter((_, i) => res[i].status === 'rejected');
  if (unavailable.length === names.length) throw new UserError('The song catalogues are not answering right now. Try again in a minute, or upload your audio and type the details yourself.', 503, 'catalogue_down');
  return { candidates: rank(query, res.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))), unavailable };
}

/** The people behind the song that was recorded: who wrote the music, then who wrote the words. */
async function writersOf(recording: string): Promise<string> {
  const j = await brainz(`recording/${recording}?inc=work-rels+work-level-rels+artist-rels&fmt=json`), by = (j.relations ?? []).flatMap((r: any) => r.work?.relations ?? []).filter((r: any) => r.artist?.name);
  return [...new Set(['composer', 'writer', 'lyricist'].flatMap((role) => by.filter((r: any) => r.type === role).map((r: any) => r.artist.name as string)))].join(', ').slice(0, 300);
}
export interface Found { /** The catalogues that knew something. */ from: string[]; /** Those that did not answer. */ missing?: string[]; album?: string; year?: number; genre?: string; artworkUrl?: string; isrc?: string; writers?: string }
/** What the catalogues know about a song. Only from recordings that clearly are this one, by this singer: nothing is better than something wrong. */
export async function lookUp(query: Query): Promise<Found> {
  const res = await Promise.allSettled([itunes(query), musicbrainz(query)]), [apple, mb] = res.map((r) => (r.status === 'fulfilled' ? r.value : [])), sure = rank(query, [...apple, ...mb]).filter((c) => c.score >= 0.9 && query.artist);
  const first = [...sure].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999))[0], pick = <K extends 'genre' | 'artworkUrl' | 'isrc'>(k: K) => sure.find((c) => c[k])?.[k], out: Found = { from: [], album: first?.album, year: first?.year, genre: pick('genre'), artworkUrl: pick('artworkUrl'), isrc: pick('isrc') };
  let lost = res[1].status === 'rejected'; const same = mb.filter((c) => query.artist && norm(c.title) === norm(query.title) && similar(c.artist, query.artist) > 0.85).slice(0, 3);
  for (const c of same) { const w = await writersOf(c.id.slice(3)).catch(() => { lost = true; return ''; }); if (w) { out.writers = w; lost = false; break; } }
  out.from = ['Apple Music', 'MusicBrainz'].filter((n) => sure.some((c) => c.origin === n) || (n === 'MusicBrainz' && out.writers)); const missing = [res[0].status === 'rejected' && 'Apple Music', lost && 'MusicBrainz'].filter((x) => !!x) as string[];
  return { ...out, ...(missing.length ? { missing } : {}) };
}

export interface Resolved { platform: string; query: Query; candidates: Candidate[]; artworkUrl?: string; note?: string; directAudio?: boolean; exact?: boolean }
/** "Artist - Title (Official Video)" → parts. Only tidies; never guesses an artist that is not there. */
export function parseVideoTitle(title: string, channel?: string): Query {
  const clean = title.replace(/[([](official|lyrics?|audio|video|music video|hd|4k|visuali[sz]er|mv|remaster(ed)?)[^)\]]*[)\]]/gi, '').replace(/\s+/g, ' ').trim();
  const m = clean.match(/^(.+?)\s+[-–—|]\s+(.+)$/), ch = channel?.replace(/\s*-\s*Topic$|VEVO$/i, '').trim();
  const kind = versionOf(title);
  if (!m) return { title: clean, artist: ch, version: kind === 'studio' ? undefined : kind };
  const flip = ch && similar(ch, m[2]) > 0.8 && similar(ch, m[1]) < 0.6;
  return { artist: flip ? m[2] : m[1], title: flip ? m[1] : m[2], version: kind === 'studio' ? undefined : kind };
}
export const STREAMING = /(^|\.)(youtube\.com|youtu\.be|spotify\.com|music\.apple\.com|deezer\.com|tidal\.com|soundcloud\.com|music\.amazon\.[a-z.]+|facebook\.com|tiktok\.com|instagram\.com)$/i;

export async function resolveUrl(input: string): Promise<Resolved> {
  let u: URL; try { u = new URL(input.trim()); } catch { throw new UserError('That does not look like a web address.'); }
  const h = u.hostname.replace(/^(www|m)\./, '');
  const after = async (platform: string, query: Query, extra: Partial<Resolved> = {}): Promise<Resolved> => ({ platform, query, candidates: (await search(query).catch(() => ({ candidates: [] as Candidate[] }))).candidates, ...extra });
  const gone = (p: string) => () => { throw new UserError(`${p} has no public information for that link. It may be private or removed.`, 404, 'not_found'); };
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(h)) {
    const id = h === 'youtu.be' ? u.pathname.slice(1, 12) : u.searchParams.get('v') ?? u.pathname.match(/\/(?:shorts|embed|live)\/([\w-]{11})/)?.[1];
    if (!id) throw new UserError('That YouTube link does not point to a single video.');
    const o = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`).catch(gone('YouTube'));
    return after(h.startsWith('music.') ? 'YouTube Music' : 'YouTube', parseVideoTitle(o.title, o.author_name), { artworkUrl: o.thumbnail_url, note: `Video title: ${o.title}` });
  }
  if (h === 'open.spotify.com') {
    const id = u.pathname.match(/\/track\/(\w{22})/)?.[1]; if (!id) throw new UserError('Use a Spotify link to a single track.');
    if (env.spotify.id) {
      const t = await spotifyTrack(id);
      return after('Spotify', { title: t.name, artist: t.artists[0].name, album: t.album.name, year: +t.album.release_date.slice(0, 4), durationSec: t.duration_ms / 1000 }, { artworkUrl: t.album.images?.[0]?.url });
    }
    const o = await getJson(`https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${id}`)}`).catch(gone('Spotify'));
    return after('Spotify', { title: o.title }, { artworkUrl: o.thumbnail_url, note: 'Spotify only shares the title without API credentials, so please check the artist.' });
  }
  if (h === 'music.apple.com' || h === 'itunes.apple.com') {
    const id = u.searchParams.get('i') ?? u.pathname.match(/\/song\/(?:[^/]+\/)?(\d+)/)?.[1]; if (!id) throw new UserError('Use an Apple Music link to a single song.');
    const country = u.pathname.match(/^\/([a-z]{2})\//)?.[1] ?? 'us';
    const r = (await getJson(`https://itunes.apple.com/lookup?id=${id}&country=${country}`)).results?.[0]; if (!r) gone('Apple Music')();
    const c = fromItunes(r);
    return { platform: 'Apple Music', query: { title: c.title, artist: c.artist, album: c.album, durationSec: c.durationSec }, candidates: [{ ...c, score: 1, reasons: ['exact link'] }], artworkUrl: c.artworkUrl, exact: true };
  }
  if (h.endsWith('deezer.com')) {
    const id = u.pathname.match(/\/track\/(\d+)/)?.[1]; if (!id) throw new UserError('Use a Deezer link to a single track.');
    const t = await getJson(`https://api.deezer.com/track/${id}`); if (t.error) gone('Deezer')();
    return { platform: 'Deezer', query: { title: t.title, artist: t.artist.name, album: t.album.title, durationSec: t.duration }, artworkUrl: t.album.cover_xl, exact: true,
      candidates: [{ id: `deezer:${id}`, title: t.title, artist: t.artist.name, album: t.album.title, year: +t.release_date.slice(0, 4), durationSec: t.duration, isrc: t.isrc, artworkUrl: t.album.cover_xl, version: versionOf(t.title), origin: 'Deezer', url: t.link, score: 1, reasons: ['exact link'] }] };
  }
  if (h === 'soundcloud.com') {
    const o = await getJson(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(u.href)}`).catch(gone('SoundCloud'));
    return after('SoundCloud', parseVideoTitle(o.title.replace(/ by [^-]+$/, ''), o.author_name), { artworkUrl: o.thumbnail_url });
  }
  const kind = u.pathname.match(/\.(?:(mp3|wav|flac|m4a|ogg|aac|aiff?)|mp4|m4v|mov|webm)$/i); if (kind) {
    const name = decodeURIComponent(u.pathname.split('/').pop()!).replace(/\.\w+$/, '').replace(/_/g, ' ');
    return { platform: kind[1] ? 'Audio file' : 'Video file', query: parseVideoTitle(name), candidates: [], directAudio: true, note: kind[1] ? 'This address is an audio file. It can be used as the recording once you confirm your rights.' : 'This address is a video. Its sound can be used as the recording once you confirm your rights.' };
  }
  throw new UserError('That site is not supported. Use YouTube, YouTube Music, Spotify, Apple Music, Deezer, SoundCloud, or a direct link to an audio or video file.');
}
let spot: { token: string; until: number } | null = null;
async function spotifyTrack(id: string) {
  if (!spot || spot.until < Date.now()) {
    const t = await getJson('https://accounts.spotify.com/api/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials' }), headers: { authorization: `Basic ${Buffer.from(`${env.spotify.id}:${env.spotify.secret}`).toString('base64')}` } });
    spot = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
  }
  return getJson(`https://api.spotify.com/v1/tracks/${id}`, { headers: { authorization: `Bearer ${spot.token}` } });
}

export interface OpenTrack { id: string; title: string; artist: string; url: string; page: string; licence: string; licenceUrl: string; durationSec?: number; provider: string; derivatives: boolean; commercial: boolean }
/** Openly licensed recordings through Openverse. Licences that forbid derivatives are left out: a cover is a derivative. */
export async function openRecordings(term: string): Promise<OpenTrack[]> {
  const j = await getJson(`https://api.openverse.org/v1/audio/?${new URLSearchParams({ q: term, page_size: '20', license_type: 'modification', category: 'music' })}`, { headers: { accept: 'application/json' } });
  return j.results.map((r: any) => ({ id: r.id, title: r.title, artist: r.creator ?? 'Unknown', url: r.url, page: r.foreign_landing_url, licence: `${r.license.toUpperCase()} ${r.license_version ?? ''}`.trim(), licenceUrl: r.license_url, durationSec: r.duration ? r.duration / 1000 : undefined, provider: r.source, derivatives: !/nd/.test(r.license), commercial: !/nc/.test(r.license) })).filter((t: OpenTrack) => t.derivatives && (!t.durationSec || (t.durationSec >= 30 && t.durationSec <= 480)));
}
