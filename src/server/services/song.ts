/** What is known about a song. It can be changed at any time; its name in the studio and the names of its files follow. */
import type { z } from 'zod';
import { one, q, tx, update, type Row } from '../db.ts';
import { lock } from '../jobs/pipeline.ts';
import { fullDesign } from '../../shared/design.ts';
import { coverName, karaokeName, songName, sungName, videoTag } from '../../shared/names.ts';
import type { SongEdit } from '../../shared/schema.ts';

export const editSong = (p: Row, b: z.infer<typeof SongEdit>) => tx(async (c) => {
  await lock(p.id, c); const was = (await one('SELECT title, artist FROM songs WHERE id=$1', [p.song_id], c))!; let s = (await update('songs', p.song_id, b, c)) as any;
  if (s.title !== was.title || s.artist !== was.artist) s = await one(`UPDATE songs SET external=external-'researched' WHERE id=$1 RETURNING *`, [s.id], c); // under its right name, more may be known about it
  await update('projects', p.id, { name: songName(s), updated_at: new Date() }, c);
  const rename = (id: string | null, base: string) => id && q(`UPDATE assets SET filename=$2||coalesce(substring(filename from '\\.[A-Za-z0-9]{1,5}$'), '') WHERE id=$1`, [id, base], c);
  for (const v of await q('SELECT version_no AS no, mp3_asset_id, lossless_asset_id, sung_asset_id FROM covers WHERE project_id=$1', [p.id], c)) { await rename(v.mp3_asset_id, coverName(s, v.no)); await rename(v.lossless_asset_id, coverName(s, v.no)); await rename(v.sung_asset_id, sungName(s, v.no)); }
  for (const r of await q('SELECT kind, spec, video_asset_id, thumbnail_asset_id FROM renders WHERE project_id=$1', [p.id], c)) { await rename(r.video_asset_id, karaokeName(s) + videoTag(fullDesign(r.spec), r.kind === 'preview')); await rename(r.thumbnail_asset_id, karaokeName(s)); }
});
