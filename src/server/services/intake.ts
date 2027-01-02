/** Files that somebody hands in for a song: covers with a singer, finished instrumentals, and what other programs made of a version, as they are or in a ZIP. */
import { basename } from 'node:path';
import { one, q, type Row } from '../db.ts';
import { UserError } from '../util.ts';
import { exchangeMusic, importCovers, type Delivery, type Stems } from '../jobs/pipeline.ts';
import { dropAssets } from '../jobs/queue.ts';
import { stemRole } from '../../shared/take.ts';
import { identifyAudio } from './media.ts';
import { saveAsset, toLocal, withTemp } from './storage.ts';
import { isZip, unpackSound } from './unpack.ts';
import { sortParts } from './voice.ts';

export interface Upload { file: string; name: string }
/** What the files are, and whether they fit, is found out right away, so that the person who hands them in can do something about it. `cover` is the version they were dropped on. */
export const takeFiles = (p: Row, given: Upload[], cover?: string): Promise<{ versions: number[] }> => withTemp(async (dir) => {
  const files = (await Promise.all(given.map(async (f) => ((await isZip(f.file)) ? unpackSound(f.file, dir) : [f])))).flat();
  const heard = await Promise.all(files.map(async (f) => ({ ...f, ...(await identifyAudio(f.file).catch((e) => { throw e instanceof UserError ? new UserError(`${basename(f.name)}: ${e.message}`) : e; })) })));
  const target = cover ? await one('SELECT version_no, sung_asset_id, origin FROM covers WHERE id=$1 AND project_id=$2', [cover, p.id]) : undefined; if (cover && !target) throw new UserError('Version not found.', 404, 'not_found');
  if (target && !target.sung_asset_id) throw new UserError(`Version ${target.version_no} was handed in without a singer, so there is nothing to compare your files with. Add them as a new version.`);
  if (target?.origin === 'reproduced') throw new UserError(`Version ${target.version_no} was made for your own singer. Add another file from ACE Music as a new version instead.`);
  const plain = !target && files.length === 1 && stemRole(files[0].name) === null, others = plain ? [] : await q(`SELECT c.version_no, a.* FROM covers c JOIN assets a ON a.id=c.sung_asset_id WHERE c.project_id=$1 AND c.origin<>'reproduced' AND ($2::int IS NULL OR c.version_no=$2) ORDER BY c.id=$3 DESC, c.version_no DESC LIMIT 6`, [p.id, target?.version_no ?? null, p.cover_id]);
  const parts = plain ? [{ song: 0 }] : await sortParts(files, await Promise.all(others.map(async (a) => ({ no: a.version_no, file: await toLocal(a, dir) }))), target?.version_no); if (typeof parts === 'string') throw new UserError(parts);
  const saved: string[] = [], keep = async (i: number) => { const f = heard[i], a = await saveAsset({ userId: p.user_id, projectId: p.id, kind: 'import', file: f.file, filename: `import${f.ext}`, mime: f.mime, duration: f.duration }); saved.push(a.id); return a.id as string; };
  try {
    const fresh: Delivery[] = [], versions: number[] = [];
    for (const x of parts) {
      const stems: Stems | undefined = x.music && { music: { asset: await keep(x.music.file), late: x.music.late }, ...(x.voice ? { voice: { asset: await keep(x.voice.file), late: x.voice.late } } : {}) };
      if (x.version && stems) { await exchangeMusic(p, x.version, stems); versions.push(x.version); } else fresh.push({ ...(x.song === undefined ? {} : { assetId: await keep(x.song) }), ...(stems ? { stems } : {}) });
    }
    return { versions: [...versions, ...(fresh.length ? (await importCovers(p, fresh)).versions : [])] };
  } catch (e) { if (saved.length) await dropAssets(`kind='import' AND id=ANY($1)`, [saved]); throw e; }
});
