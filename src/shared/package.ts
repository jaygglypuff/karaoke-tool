/** The folder layout used for cloud copies and ZIP downloads, on a server and in the browser version alike. */
import { safeName } from './names.ts';
import { toLrc, toSrt } from './lyrics.ts';
import type { Line } from './types.ts';
export interface FileOf<A> { path: string[]; mime: string; bytes: number; asset?: A; text?: string }
interface AssetLike { filename: string; mime: string; bytes: number | string }
export interface Contents<A extends AssetLike> {
  project: { name: string; settings: unknown; rights: unknown };
  song: { title: string; artist?: string | null; album?: string | null; year?: number | null; version?: string | null; isrc?: string | null };
  source?: A | null; /** The cover with its singer. */ sung?: A | null; /** The same, lossless: only of music that was made again for the original singer. */ mixed?: A | null; mp3?: A | null; lossless?: A | null; video?: A | null; thumbnail?: A | null;
  cover?: { version_no: number; caption: string; reference_mode: string; prompt_id: string | null; qc: unknown } | null;
  lyrics?: { body: string } | null; lines?: Line[] | null; prompts: { id: string; name: string; caption: string; exclusions: string }[]; report?: unknown; design?: unknown;
  /** Only the browser version adds this: everything needed to open the song again from its ZIP file. */
  restore?: unknown;
}
export const ALL_OUTPUTS = ['original', 'instrumental', 'video', 'thumbnail', 'lyrics', 'prompt', 'metadata'];
export function layout<A extends AssetLike>(c: Contents<A>, outputs: string[] = ALL_OUTPUTS): FileOf<A>[] {
  const s = c.song, root = [safeName(s.artist || 'Unknown Artist'), safeName(s.title)], out: FileOf<A>[] = [], t = safeName(s.title);
  const file = (kind: string, folder: string, a?: A | null) => { if (a && outputs.includes(kind)) out.push({ path: [...root, folder, a.filename], mime: a.mime, bytes: Number(a.bytes), asset: a }); };
  const text = (folder: string, name: string, body: string, mime = 'text/plain') => out.push({ path: [...root, folder, name], mime, bytes: new TextEncoder().encode(body).length, text: body });
  file('original', 'Original Audio', c.source); file('instrumental', c.mixed ? 'With the Singer' : 'Sung Cover', c.sung); file('instrumental', 'With the Singer', c.mixed); file('instrumental', 'Generated Instrumental', c.mp3); file('instrumental', 'Generated Instrumental', c.lossless); file('video', 'Karaoke Video', c.video); file('thumbnail', 'Thumbnail', c.thumbnail);
  if (outputs.includes('lyrics')) { if (c.lyrics) text('Lyrics', `${t}.txt`, c.lyrics.body); if (c.lines) { text('Lyrics', `${t}.lrc`, toLrc(c.lines, s as any, true)); text('Lyrics', `${t}.srt`, toSrt(c.lines)); } }
  if (outputs.includes('prompt') && c.prompts.length) text('Prompts', 'Arrangements.txt', c.prompts.map((x) => `${x.name}${x.id === c.cover?.prompt_id ? ' (used for this version)' : ''}\n${x.caption}\nAvoid: ${x.exclusions}\n`).join('\n'));
  if (outputs.includes('metadata')) {
    text('Metadata', 'song.json', JSON.stringify({ title: s.title, artist: s.artist, album: s.album, year: s.year, version: s.version, isrc: s.isrc, rights: c.project.rights, analysis: c.report, quality: c.cover?.qc }, null, 2), 'application/json');
    text('Project Files', 'project.json', JSON.stringify({ format: 'karaoke-cover-studio/1', name: c.project.name, settings: c.project.settings, cover: c.cover && { version: c.cover.version_no, caption: c.cover.caption, referenceMode: c.cover.reference_mode }, lyrics: c.lyrics?.body, sync: c.lines ?? undefined, design: c.design, ...(c.restore ? { restore: c.restore } : {}) }, null, 2), 'application/json');
  }
  return out;
}
