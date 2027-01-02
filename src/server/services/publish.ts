import { openAsBlob } from 'node:fs';
import { z } from 'zod';
import type { Row } from '../db.ts';
import { update } from '../db.ts';
import { creditOf } from '../../shared/names.ts';
import { FatalError, HttpError, unseal, getJson } from '../util.ts';
import { accessToken, META_VIDEO, type Tokens } from './oauth.ts';

export const Metadata = z.object({
  title: z.string().trim().min(1).max(100), description: z.string().max(5000).default(''), tags: z.array(z.string().trim().min(1).max(60)).max(40).default([]),
  categoryId: z.string().regex(/^\d+$/).default('10'), visibility: z.enum(['private', 'unlisted', 'public']).default('private'), playlist: z.string().max(150).default(''), madeForKids: z.boolean().default(false),
});
export type Metadata = z.infer<typeof Metadata>;
/** Platform limits, checked before anything is sent. */
export function metadataProblems(platform: string, m: Metadata): string[] {
  const p: string[] = [];
  if (platform === 'youtube') {
    if (/[<>]/.test(m.title + m.description)) p.push('YouTube does not allow < or > in the title or description.');
    if (m.tags.reduce((n, t) => n + t.length + (t.includes(' ') ? 2 : 0) + 1, 0) > 500) p.push('YouTube allows 500 characters of tags in total.');
    if (Buffer.byteLength(m.description) > 5000) p.push('The description is over the 5000-byte limit.');
  } else if (m.visibility === 'unlisted') p.push('Facebook Pages have no "unlisted" setting. Choose public or private (saved as an unpublished draft).');
  return p;
}
/** `sound` says whether the original singer is heard in the video. Nobody can sing to that one as to a karaoke version, so it is not called that. */
export function draftMetadata(song: Row, cover: Row, prompt: Row | undefined, rights: any, sound?: 'singer' | 'music'): Metadata {
  const own = sound === 'singer', title = `${song.title}${song.artist ? ` – ${song.artist}` : ''} (${own ? 'Lyric Video' : 'Karaoke Instrumental Cover'})`.slice(0, 100), dir = cover.origin === 'reproduced' ? 'The original arrangement, played again' : prompt?.name ? `${prompt.name} arrangement` : 'New arrangement';
  return {
    title, categoryId: '10', visibility: 'private', playlist: own ? 'Lyric videos' : 'Karaoke covers', madeForKids: false,
    description: [`${own ? 'Lyric video' : 'Karaoke version'} of "${song.title}"${song.artist ? `, ${own ? '' : 'originally '}performed by ${song.artist}${song.album || song.year ? ` (${[song.album, song.year].filter(Boolean).join(', ')})` : ''}` : ''}.`, ...(song.writers ? [`${creditOf(song)}.`] : []), ...(song.about ? ['', song.about, ''] : []), `${dir}, ${Math.floor(cover.duration_sec / 60)}:${String(Math.floor(cover.duration_sec % 60)).padStart(2, '0')}.`, '', 'The instrumental was generated with ACE Music and the video was made in Karaoke Cover Studio.', rights?.credit ? `\n${rights.credit}` : ''].join('\n').trim(),
    tags: [...new Set([song.title, song.artist, ...(own ? [`${song.title} lyrics`, 'lyrics', 'lyric video'] : [`${song.title} karaoke`, 'karaoke', 'instrumental', 'karaoke with lyrics', 'sing along']), song.genre, prompt?.name].filter(Boolean).map((t: string) => t.toLowerCase().slice(0, 60)))],
  };
}

/** Resumable: the session address is stored first, so a restart continues the same upload and cannot create a second video. */
export async function uploadYouTube(pub: Row, conn: Row, file: string, thumb: string | null, tick: (p: number) => Promise<void>) {
  const m = pub.metadata as Metadata, blob = await openAsBlob(file), auth = { authorization: `Bearer ${await accessToken(conn)}` }; let url: string = pub.upload_session?.url;
  if (!url) {
    const later = pub.publish_at && +new Date(pub.publish_at) > Date.now();
    const r = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', { method: 'POST', signal: AbortSignal.timeout(60_000), headers: { ...auth, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(blob.size), 'x-upload-content-type': 'video/mp4' },
      body: JSON.stringify({ snippet: { title: m.title, description: m.description, tags: m.tags, categoryId: m.categoryId }, status: { privacyStatus: later ? 'private' : m.visibility, ...(later ? { publishAt: new Date(pub.publish_at).toISOString() } : {}), selfDeclaredMadeForKids: m.madeForKids } }) });
    if (!r.ok) throw platformError('YouTube', r.status, await r.text());
    url = r.headers.get('location')!; await update('publications', pub.id, { upload_session: { url } });
  }
  const ask = await fetch(url, { method: 'PUT', headers: { 'content-range': `bytes */${blob.size}` }, signal: AbortSignal.timeout(60_000) });
  let video: any = ask.ok ? await ask.json() : null, off = ask.status === 308 ? Number(ask.headers.get('range')?.match(/-(\d+)/)?.[1] ?? -1) + 1 : 0;
  if (!video && ask.status !== 308) { await update('publications', pub.id, { upload_session: null }); throw new Error(`YouTube closed the upload session (${ask.status}); starting again`); }
  const step = 8 * 1024 * 1024;
  while (!video) {
    const end = Math.min(blob.size, off + step), r = await fetch(url, { method: 'PUT', headers: { 'content-range': `bytes ${off}-${end - 1}/${blob.size}` }, body: blob.slice(off, end), signal: AbortSignal.timeout(600_000) });
    if (r.ok) video = await r.json(); else if (r.status === 308) { off = Number(r.headers.get('range')?.match(/-(\d+)/)?.[1] ?? -1) + 1; await tick(off / blob.size); } else throw platformError('YouTube', r.status, await r.text());
  }
  let note: string | null = null;
  if (thumb) { const t = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${video.id}`, { method: 'POST', headers: { ...auth, 'content-type': 'image/jpeg' }, body: await openAsBlob(thumb), signal: AbortSignal.timeout(60_000) }); if (!t.ok) note = 'The video is uploaded, but YouTube did not accept the thumbnail. Custom thumbnails need a verified channel.'; }
  if (video.status?.privacyStatus !== m.visibility && !pub.publish_at) note = `YouTube set this video to ${video.status?.privacyStatus}. Uploads from API projects that have not passed YouTube's audit stay private.`;
  return { id: video.id as string, url: `https://youtu.be/${video.id}`, note };
}

export async function uploadFacebook(pub: Row, conn: Row, file: string, tick: (p: number) => Promise<void>) {
  const c = JSON.parse(unseal(conn.credentials)) as Tokens & { page_id: string }, m = pub.metadata as Metadata, blob = await openAsBlob(file), at = pub.publish_at && +new Date(pub.publish_at) > Date.now() ? Math.floor(+new Date(pub.publish_at) / 1000) : null;
  const post = async (f: Record<string, string | Blob>) => { const b = new FormData(); b.set('access_token', c.access_token); for (const [k, v] of Object.entries(f)) b.set(k, v as any); const r = await fetch(`${META_VIDEO}/${c.page_id}/videos`, { method: 'POST', body: b, signal: AbortSignal.timeout(600_000) }); const t = await r.text(); if (!r.ok) throw platformError('Facebook', r.status, t); return JSON.parse(t); };
  let s = pub.upload_session as any; if (!s) { s = await post({ upload_phase: 'start', file_size: String(blob.size) }); await update('publications', pub.id, { upload_session: s }); }
  while (Number(s.start_offset) < Number(s.end_offset)) { const a = Number(s.start_offset), n = await post({ upload_phase: 'transfer', upload_session_id: s.upload_session_id, start_offset: String(a), video_file_chunk: blob.slice(a, Number(s.end_offset)) }); s = { ...s, ...n }; await update('publications', pub.id, { upload_session: s }); await tick(Number(s.start_offset) / blob.size); }
  const live = m.visibility === 'public' && !at, done = await post({ upload_phase: 'finish', upload_session_id: s.upload_session_id, title: m.title, description: m.description, published: String(live), ...(at ? { scheduled_publish_time: String(at) } : {}) });
  if (!done.success) throw new Error('Facebook did not confirm the video');
  return { id: String(s.video_id), url: `https://www.facebook.com/${c.page_id}/videos/${s.video_id}`, note: live || at ? null : 'Saved as an unpublished video on your Page.' };
}
function platformError(name: string, status: number, body: string): Error {
  let msg = body.slice(0, 300); try { msg = JSON.parse(body).error?.message ?? msg; } catch { /* keep text */ }
  return status >= 500 || status === 429 ? new HttpError(status, msg) : new FatalError(`${name} refused the video: ${msg}`);
}
export const facebookPages = (token: string, base: string) => getJson(`${base}/me/accounts?fields=id,name,access_token&limit=100&access_token=${encodeURIComponent(token)}`).then((r) => r.data as { id: string; name: string; access_token: string }[]);
