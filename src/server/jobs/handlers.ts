import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from '../env.ts';
import { insert, one, q, update, type Row } from '../db.ts';
import { FatalError, notify, safeName, usage } from '../util.ts';
import { extOf, fetchTo, hashFile, removeObject, saveAsset, toLocal, withTemp } from '../services/storage.ts';
import { decode, ffmpeg, identifyAudio, loudness, peaks, probe, qualityCheck } from '../services/media.ts';
import { analyze } from '../services/dsp.ts';
import { clearWinner, resolveUrl, search, STREAMING, type Candidate, type Query } from '../services/discovery.ts';
import { arrange } from '../services/arrange.ts';
import { aceAccount, download, ensureUpload, runAce, type Capability } from '../services/ace.ts';
import { midiNotes, synchronize, type Note } from '../services/sync.ts';
import { cleanRender, loadShow, renderVideo, thumbnail } from '../services/render.ts';
import { openDrive } from '../services/cloud.ts';
import { uploadFacebook, uploadYouTube } from '../services/publish.ts';
import { toLrc, toSrt, parseLyrics } from '../../shared/lyrics.ts';
import type { ProjectSettings } from './pipeline.ts';

import type { Report } from '../../shared/types.ts';

export interface Ctx { job: Row; signal: AbortSignal; say: (p: number | null, m?: string) => Promise<void> }
type Handler = (c: Ctx) => Promise<unknown>;
const load = async (c: Ctx) => { const p = await one('SELECT * FROM projects WHERE id=$1', [c.job.project_id]); if (!p) throw new FatalError('The project was deleted'); return p; };
const settings = (p: Row) => p.settings as ProjectSettings;
const songOf = (p: Row) => one('SELECT * FROM songs WHERE id=$1', [p.song_id]) as Promise<Row>;

/** Decode, measure and store everything later stages need from a recording. */
export async function analyzeAsset(asset: Row): Promise<{ report: Report }> {
  const have = await one('SELECT report FROM analyses WHERE asset_id=$1', [asset.id]); if (have) return have as any;
  return withTemp(async (dir) => {
    const file = await toLocal(asset, dir), pcm = await decode(file), r = analyze(pcm), l = await loudness(file);
    const report: Report = { ...r.report, loudness: Number.isFinite(l.integrated) ? l.integrated : null };
    await q('INSERT INTO analyses (asset_id,project_id,report,features) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [asset.id, asset.project_id, JSON.stringify(report), JSON.stringify({ ...r.features, peaks: peaks(pcm) })]);
    return { report };
  });
}
async function ace(c: Ctx, p: Row, purpose: string, refId: string, asset: Row, capability: Capability, params: object = {}) {
  const acc = await aceAccount(p.user_id);
  if (!acc) throw new FatalError('No ACE Music API key is set. Add one in Settings, then retry.');
  const known = await one(`SELECT 1 FROM ace_tasks WHERE purpose=$1 AND ref_id=$2 AND status NOT IN ('failed')`, [purpose, refId]); // do not re-upload for a task already sent
  if (!known) await c.say(null, 'Sending your recording to ACE Music');
  const audio_url = known ? '' : await ensureUpload(acc, p.user_id, asset);
  return runAce({ acc, userId: p.user_id, projectId: p.id, purpose, refId, capability, params: { audio_url, ...params }, onLive: async () => { await q(`UPDATE jobs SET payload=payload||'{"inflight":true}' WHERE id=$1`, [c.job.id]); } });
}

export const handlers: Record<string, Handler> = {
  async identify(c) {
    const p = await load(c), s = await songOf(p);
    let query: Query = { title: s.title, artist: s.artist || undefined, album: s.album ?? undefined, year: s.year ?? undefined, version: s.version ?? undefined, durationSec: s.duration_sec ?? undefined };
    let candidates: Candidate[] = [], unavailable: string[] = [], exact = false;
    if (s.source_url && s.external.linkOnly) { // imported as a bare link: the link says which song it is
      const r = await resolveUrl(s.source_url); query = r.query; candidates = r.candidates; exact = !!r.exact;
      await update('songs', s.id, { title: query.title, artist: query.artist ?? '', artwork_url: r.artworkUrl ?? null, source_platform: r.platform }); await q('UPDATE projects SET name=$2 WHERE id=$1', [p.id, [query.artist, query.title].filter(Boolean).join(' - ')]);
    } else ({ candidates, unavailable } = await search(query));
    const win = exact ? candidates[0] : clearWinner(candidates, query);
    await update('songs', s.id, { candidates, external: { ...s.external, searched: true, unavailable }, ...(win ? { title: win.title, artist: win.artist, album: win.album ?? s.album, year: win.year ?? s.year, genre: win.genre ?? s.genre, duration_sec: win.durationSec ?? null, artwork_url: win.artworkUrl ?? s.artwork_url, isrc: win.isrc ?? null, version: win.version, confirmed_at: new Date() } : {}) });
    if (win) await q('UPDATE projects SET name=$2 WHERE id=$1', [p.id, `${win.artist} - ${win.title}`]);
  },

  async fetch_source(c) {
    const p = await load(c), url = settings(p).sourceUrl!;
    if (STREAMING.test(new URL(url).hostname)) throw new FatalError('Streaming links identify a song but are not a downloadable source. Upload a recording you are allowed to use.');
    await withTemp(async (dir) => {
      const raw = join(dir, 'in'); await fetchTo(url, raw);
      await attachSource(p, raw, safeName(decodeURIComponent(new URL(url).pathname.split('/').pop() || 'source')));
    });
  },

  async analyze(c) {
    const p = await load(c); await c.say(0.1, 'Measuring tempo, key, chords and structure');
    await analyzeAsset((await one('SELECT * FROM assets WHERE id=$1', [p.source_asset_id]))!);
  },

  /** Optional and paid: ACE's own transcription. Better structure and the sung melody, which makes sync much more accurate. */
  async detail(c) {
    const p = await load(c), asset = (await one('SELECT * FROM assets WHERE id=$1', [p.source_asset_id]))!;
    const t = await ace(c, p, 'detail', asset.id, asset, 'score_transcribe'); let notes: Note[] = [];
    if (t.melody_mid_url) await withTemp(async (dir) => { const f = join(dir, 'm.mid'); await download(t.melody_mid_url, f); notes = midiNotes(await (await import('node:fs/promises')).readFile(f)); });
    const a = (await one('SELECT report FROM analyses WHERE asset_id=$1', [asset.id]))!, r = a.report as Report, chord = (x: string) => x.replace(/:min.*/, 'm').replace(/:.*/, '').replace('D#', 'Eb').replace('G#', 'Ab').replace('A#', 'Bb').replace('Db', 'C#').replace('Gb', 'F#');
    const level = (s: number, e: number) => { const n = r.energy.length, x = r.energy.slice(Math.floor((s / r.durationSec) * n), Math.max(1, Math.ceil((e / r.durationSec) * n))); return Math.round((x.reduce((m, v) => m + v, 0) / (x.length || 1)) * 100) / 100; };
    const report: Report = { ...r, tempo: t.bpm || r.tempo, tempoConfidence: t.bpm ? 0.95 : r.tempoConfidence, key: t.keys?.[0] ? t.keys[0].key.replace(':', ' ') : r.key, keyConfidence: t.keys?.[0] ? 0.9 : r.keyConfidence,
      chords: t.chords?.length ? t.chords.filter((x: any) => x.chord !== 'N').map((x: any) => ({ ...x, chord: chord(x.chord) })) : r.chords, sections: t.structures?.length ? t.structures.map((x: any) => ({ start: x.start, end: x.end, label: x.structure, energy: level(x.start, x.end) })) : r.sections, detail: { ...r.detail, structureFromAce: !!t.structures?.length } };
    await q('UPDATE analyses SET report=$2, detailed=$3 WHERE asset_id=$1', [asset.id, JSON.stringify(report), JSON.stringify({ notes, abc: t.abc, warnings: t.warnings })]);
  },

  async arrange(c) {
    const p = await load(c), s = settings(p), a = (await one('SELECT report FROM analyses WHERE asset_id=$1', [p.source_asset_id]))!;
    const before = await q('SELECT name FROM prompts WHERE project_id=$1', [p.id]); await c.say(0.3, 'Writing an arrangement for this song');
    const prefs = (await one('SELECT prefs FROM users WHERE id=$1', [p.user_id]))!.prefs;
    const r = await arrange({ song: await songOf(p), report: a.report, preference: c.job.payload.preference ?? s.preference ?? prefs.arrangement, melodyRole: s.melodyRole ?? prefs.melodyRole, instruction: c.job.payload.instruction, avoid: before.map((b) => b.name) });
    const row = await insert('prompts', { user_id: p.user_id, project_id: p.id, name: r.name, caption: r.caption, exclusions: r.exclusions, reasoning: r.reasoning, author: r.author, reference_mode: s.referenceMode ?? 'score' });
    await q('UPDATE projects SET prompt_id=$2 WHERE id=$1', [p.id, row.id]);
  },

  async cover(c) {
    const p = await load(c), cv = (await one('SELECT * FROM covers WHERE id=$1', [c.job.payload.coverId]))!; if (cv.status === 'ready') { await analyzeAsset((await one('SELECT * FROM assets WHERE id=$1', [cv.mp3_asset_id]))!); return dropUpload(cv); } // done before its worker stopped: only tidying up is left
    await dropLeftovers(p, cv); if (cv.origin === 'import') return importCover(c, p, cv);
    const src = (await one('SELECT * FROM assets WHERE id=$1', [cv.source_asset_id]))!, lossless = settings(p).lossless === undefined ? 'flac' : settings(p).lossless;
    const want = Math.min(360, Math.max(30, Math.round(src.duration_sec)));
    // No `lyrics` field: that is how the API defines an instrumental.
    const r = await ace(c, p, 'cover', cv.id, src, 'song_cover', { caption: cv.caption, reference_mode: cv.reference_mode, duration_sec: want, formats: lossless ? ['mp3', lossless] : ['mp3'] });
    await c.say(0.9, 'Saving the instrumental'); const song = r.songs[0], base = coverName(await songOf(p), cv);
    await withTemp(async (dir) => {
      const keep = async (url: string, name: string) => {
        const f = join(dir, name); await download(url, f); const i = await probe(f), ext = /mp3/.test(i.format) ? '.mp3' : /wav/.test(i.format) ? '.wav' : '.flac';
        return { f, i, asset: () => saveAsset({ userId: p.user_id, projectId: p.id, kind: 'instrumental', file: f, filename: base + ext, mime: { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac' }[ext]!, duration: i.duration, meta: { coverId: cv.id, version: cv.version_no } }) };
      };
      if (!song.audio_url) throw new FatalError('ACE Music finished but returned no audio file.');
      const mp3 = await keep(song.audio_url, 'a'), ll = song.flac_url ?? song.wav_url, hq = ll ? await keep(ll, 'b') : null;
      const qc = await qualityCheck(hq?.f ?? mp3.f, want, r.warnings), ma = await mp3.asset(), ha = hq && (await hq.asset());
      await update('covers', cv.id, { status: 'ready', mp3_asset_id: ma.id, lossless_asset_id: ha?.id ?? null, duration_sec: mp3.i.duration, qc, warnings: r.warnings ?? [], error: null });
      await usage(p.user_id, 'audio_seconds', mp3.i.duration, 0, p.id); await c.say(0.97, 'Checking the result'); await analyzeAsset(ma);
    });
  },

  async sync(c) {
    const p = await load(c), cv = (await one('SELECT * FROM covers WHERE id=$1', [p.cover_id]))!, ly = (await one('SELECT * FROM lyrics WHERE project_id=$1', [p.id]))!;
    await c.say(0.2, 'Matching the lyrics to this version');
    const src = (await one('SELECT a.duration_sec, n.features, n.detailed FROM assets a JOIN analyses n ON n.asset_id=a.id WHERE a.id=$1', [cv.source_asset_id ?? p.source_asset_id]))!;
    await analyzeAsset((await one('SELECT * FROM assets WHERE id=$1', [cv.mp3_asset_id]))!);
    const dst = (await one('SELECT features FROM analyses WHERE asset_id=$1', [cv.mp3_asset_id]))!;
    const r = synchronize({ lyrics: ly.body, source: { ...src.features, duration: src.duration_sec }, target: { ...dst.features, duration: cv.duration_sec }, notes: src.detailed?.notes });
    if (!r.lines.length) throw new FatalError('The lyrics have no sung lines.');
    await q(`INSERT INTO syncs (cover_id,project_id,lyrics_version,lines,method,confidence) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (cover_id) DO UPDATE SET lyrics_version=$3, lines=$4, method=$5, confidence=$6, version=syncs.version+1, updated_at=now()`, [cv.id, p.id, ly.version, JSON.stringify(r.lines), r.method, r.confidence]);
  },

  async render(c) { await render(c, false); },
  async preview(c) { await render(c, true); },

  /** Optional and paid: machine transcription of the lyrics in the user's own recording. Always needs review. */
  async describe(c) {
    const p = await load(c), asset = (await one('SELECT * FROM assets WHERE id=$1', [p.source_asset_id]))!, r = await ace(c, p, 'describe', asset.id, asset, 'song_describe');
    if (!parseLyrics(r.lyrics ?? '').length) throw new FatalError('No sung words were found in this recording.');
    await q(`INSERT INTO lyrics (project_id,body,source,rights_note,reviewed) VALUES ($1,$2,'transcribed',$3,false) ON CONFLICT (project_id) DO UPDATE SET body=$2, source='transcribed', rights_note=$3, reviewed=false, version=lyrics.version+1, updated_at=now()`, [p.id, r.lyrics, r.warnings?.length ? `ACE Music: ${r.warnings.join(' ')}` : null]);
    await notify(p.user_id, 'lyrics_ready', `Lyrics transcribed · ${p.name}`, 'Check every line before using them.', p.id);
  },
  /** Optional and paid: asks ACE to transcribe the instrumental. Any words mean there is a voice in it. */
  async vocal_check(c) {
    const p = await load(c), cv = (await one('SELECT * FROM covers WHERE id=$1', [c.job.payload.coverId]))!, asset = (await one('SELECT * FROM assets WHERE id=$1', [cv.mp3_asset_id]))!;
    const r = await ace(c, p, 'vocal_check', cv.id, asset, 'song_describe'), lines = parseLyrics(r.lyrics ?? '').length, qc = structuredClone(cv.qc), k = qc.checks.find((x: any) => x.id === 'instrumental');
    Object.assign(k, lines ? { status: 'fail', detail: `ACE Music heard ${lines} line${lines > 1 ? 's' : ''} of singing in this track.` } : { status: 'pass', detail: 'ACE Music found no sung words in this track.' });
    qc.verdict = qc.checks.some((x: any) => x.status === 'fail') ? 'fail' : qc.checks.some((x: any) => x.status === 'warn') ? 'warn' : 'pass'; await update('covers', cv.id, { qc });
  },

  async cloud(c) {
    const p = await load(c), conn = await one('SELECT * FROM connections WHERE id=$1', [c.job.payload.connectionId]); if (!conn) throw new FatalError('That storage connection was removed.');
    const files = await projectFiles(p, conn.outputs), drive = await openDrive(conn), root = (settings(p).outputFolder || conn.folder).split('/').map((x: string) => safeName(x)).filter(Boolean);
    const need = files.reduce((n, f) => n + f.bytes, 0), quota = await drive.quota().catch(() => null);
    if (quota?.total && quota.total - quota.used < need) throw new FatalError(`There is not enough free space in ${conn.label}: ${mb(need)} needed, ${mb(Math.max(0, quota.total - quota.used))} free.`);
    await withTemp(async (dir) => {
      for (const [i, f] of files.entries()) {
        if (c.signal.aborted) throw new Error('Stopped');
        const path = [...root, ...f.path], key = path.join('/'), local = f.asset ? await toLocal(f.asset, dir) : join(dir, `t${i}`); if (!f.asset) await writeFile(local, f.text!);
        const sha = f.asset?.sha256 ?? (await hashFile(local)), old = await one('SELECT * FROM cloud_files WHERE connection_id=$1 AND path=$2', [conn.id, key]);
        await c.say(i / files.length, `Copying ${path.at(-1)} (${i + 1} of ${files.length})`);
        const there = old?.remote_id ? await drive.stat(old.remote_id) : null;
        if (there && old!.sha256 === sha && there.rev === old!.remote_rev) continue;
        const row = old ?? (await insert('cloud_files', { user_id: p.user_id, project_id: p.id, connection_id: conn.id, path: key }));
        await update('cloud_files', row.id, { status: 'uploading', error: null, updated_at: new Date() });
        try {
          // Someone changed the copy in the cloud since we wrote it: keep theirs and write ours beside it.
          const conflict = there && old!.remote_rev && there.rev !== old!.remote_rev, ext = extOf(path.at(-1)!), target = conflict ? [...path.slice(0, -1), `${path.at(-1)!.slice(0, ext ? -ext.length : undefined)} (studio copy ${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')})${ext}`] : path;
          const r = await drive.put(target, local, f.mime, conflict ? null : there?.id);
          if (r.bytes !== f.bytes) throw new Error(`${conn.label} stored ${r.bytes} bytes instead of ${f.bytes}`);
          await update('cloud_files', row.id, { status: 'confirmed', remote_id: r.id, remote_rev: r.rev, remote_url: r.url ?? null, bytes: r.bytes, sha256: sha, confirmed_at: new Date(), updated_at: new Date(), error: conflict ? 'The cloud copy had been edited, so this was saved next to it.' : null });
        } catch (e) { await update('cloud_files', row.id, { status: 'failed', error: (e as Error).message }); throw e; }
      }
    });
    await notify(p.user_id, 'upload_completed', `Saved to ${conn.label} · ${p.name}`, `${files.length} files confirmed.`, p.id);
  },

  async publish(c) {
    const pub = (await one('SELECT * FROM publications WHERE id=$1', [c.job.payload.publicationId]))!; if (pub.remote_id) return;
    const conn = await one('SELECT * FROM connections WHERE id=$1', [pub.connection_id]), rn = await one(`SELECT * FROM renders WHERE id=$1 AND status='done'`, [pub.render_id]);
    if (!conn || !rn?.video_asset_id) throw new FatalError('The account or the finished video is no longer available.'); if (!pub.rights_confirmed_at) throw new FatalError('Rights were not confirmed.');
    await update('publications', pub.id, { status: 'uploading', error: null });
    const v = (await one('SELECT * FROM assets WHERE id=$1', [rn.video_asset_id]))!, th = rn.thumbnail_asset_id ? await one('SELECT * FROM assets WHERE id=$1', [rn.thumbnail_asset_id]) : null, tick = (n: number) => c.say(n, 'Uploading the video');
    const r = await withTemp(async (dir) => pub.platform === 'youtube' ? uploadYouTube(pub, conn, await toLocal(v, dir), th ? await toLocal(th, dir) : null, tick) : uploadFacebook(pub, conn, await toLocal(v, dir), tick));
    const later = pub.publish_at && +new Date(pub.publish_at) > Date.now();
    await update('publications', pub.id, { status: later ? 'scheduled' : 'published', remote_id: r.id, remote_url: r.url, error: r.note, published_at: new Date(), upload_session: null });
    await notify(pub.user_id, 'published', `${later ? 'Scheduled' : 'Uploaded'} to ${conn.label}`, r.note ?? r.url, pub.project_id);
  },
};
const mb = (n: number) => `${(n / 1048576).toFixed(0)} MB`;

async function render(c: Ctx, preview: boolean) {
  const p = await load(c), rn = (await one('SELECT * FROM renders WHERE id=$1', [c.job.payload.renderId]))!; if (rn.status === 'done') return;
  const cv = (await one('SELECT * FROM covers WHERE id=$1', [rn.cover_id]))!, show = await loadShow(p.id, cv, rn.spec), t0 = Date.now();
  if (!show.lines.length) throw new FatalError('Synchronize the lyrics before rendering.');
  await update('renders', rn.id, { status: 'rendering', error: null });
  const audio = (await one('SELECT * FROM assets WHERE id=$1', [cv.lossless_asset_id ?? cv.mp3_asset_id]))!;
  const { file, dir, total } = await renderVideo({ renderId: rn.id, userId: p.user_id, show, audio, preview, signal: c.signal, onProgress: async (n) => { await q('UPDATE renders SET progress=$2 WHERE id=$1', [rn.id, n]); await c.say(n, preview ? 'Rendering a short preview' : 'Rendering the video'); } });
  const s = await songOf(p), base = safeName(`${s.artist ? `${s.artist} - ` : ''}${s.title} - Karaoke`), tag = preview ? ' preview' : ` ${rn.spec.resolution}${rn.spec.aspect === '16:9' ? '' : ` ${rn.spec.aspect.replace(':', 'x')}`}`;
  const v = await saveAsset({ userId: p.user_id, projectId: p.id, kind: preview ? 'preview' : 'video', file, filename: `${base}${tag}.mp4`, mime: 'video/mp4', duration: total, meta: { renderId: rn.id, coverId: cv.id } }); let th: Row | null = null;
  if (!preview) { const f = join(dir, 'thumb.jpg'); await thumbnail(p.user_id, show, f, dir); th = await saveAsset({ userId: p.user_id, projectId: p.id, kind: 'thumbnail', file: f, filename: `${base}.jpg`, mime: 'image/jpeg', meta: { renderId: rn.id } }); }
  const secs = (Date.now() - t0) / 1000; await update('renders', rn.id, { status: 'done', progress: 1, video_asset_id: v.id, thumbnail_asset_id: th?.id ?? null, render_seconds: secs, finished_at: new Date() });
  await usage(p.user_id, 'render_seconds', secs, 0, p.id); await cleanRender(rn.id);
}

/** Validates, stores and links a recording. Earlier covers stay as they are. */
const coverName = (s: Row, cv: Row) => safeName(`${s.artist ? `${s.artist} - ` : ''}${s.title} - Instrumental Cover`) + (cv.version_no > 1 ? ` v${cv.version_no}` : '');
/** An instrumental that Claude or the user hands in. It goes through the same checks as one ordered through the API. */
async function importCover(c: Ctx, p: Row, cv: Row) {
  await c.say(0.1, 'Fetching the instrumental'); const src = (await one('SELECT duration_sec FROM assets WHERE id=$1', [cv.source_asset_id]))!, held = cv.import.assetId ? await one('SELECT * FROM assets WHERE id=$1', [cv.import.assetId]) : undefined;
  await withTemp(async (dir) => {
    const raw = held ? await toLocal(held, dir) : join(dir, 'in'); if (!held) { if (!cv.import.url) throw new FatalError('The file for this version is gone. Add it again.'); await fetchTo(cv.import.url, raw); }
    const i = await identifyAudio(raw), base = coverName(await songOf(p), cv), mp3 = i.ext === '.mp3' ? raw : join(dir, 'out.mp3'); await c.say(0.5, 'Checking the instrumental');
    if (mp3 !== raw) await ffmpeg(['-loglevel', 'error', '-i', raw, '-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '320k', mp3]);
    const save = (file: string, ext: string, mime: string) => saveAsset({ userId: p.user_id, projectId: p.id, kind: 'instrumental', file, filename: base + ext, mime, duration: i.duration, meta: { coverId: cv.id, version: cv.version_no } });
    const qc = await qualityCheck(raw, src.duration_sec), ma = await save(mp3, '.mp3', 'audio/mpeg'), ha = ['.wav', '.flac'].includes(i.ext) ? await save(raw, i.ext, i.mime) : null;
    await update('covers', cv.id, { status: 'ready', mp3_asset_id: ma.id, lossless_asset_id: ha?.id ?? null, duration_sec: i.duration, qc, error: null });
    await usage(p.user_id, 'audio_seconds', i.duration, 0, p.id); await analyzeAsset(ma);
  });
  await dropUpload(cv);
}
const drop = async (rows: Row[]) => { for (const a of rows) await removeObject(a.storage_key).catch(() => {}); };
/** A worker that died between storing a file and recording it leaves that file behind. */
const dropLeftovers = async (p: Row, cv: Row) => drop(await q(`DELETE FROM assets WHERE project_id=$1 AND kind='instrumental' AND meta->>'coverId'=$2 RETURNING storage_key`, [p.id, cv.id]));
/** The file as it was handed in is not needed once the version is stored. */
const dropUpload = async (cv: Row) => { if (cv.import?.assetId) await drop(await q(`DELETE FROM assets WHERE id=$1 AND kind='import' RETURNING storage_key`, [cv.import.assetId])); };

export async function attachSource(p: Row, file: string, name: string): Promise<Row> {
  const info = await identifyAudio(file), a = await saveAsset({ userId: p.user_id, projectId: p.id, kind: 'source', file, filename: safeName(name).replace(/\.[a-z0-9]{1,5}$/i, '') + info.ext, mime: info.mime, duration: info.duration, meta: { codec: info.codec, sampleRate: info.sampleRate, channels: info.channels, bitRate: info.bitRate } });
  await q('UPDATE projects SET source_asset_id=$2, prompt_id=NULL, cover_id=NULL, updated_at=now() WHERE id=$1', [p.id, a.id]);
  return a;
}

export interface ProjectFile { path: string[]; mime: string; bytes: number; asset?: Row; text?: string }
/** The folder layout used for cloud copies and ZIP downloads alike. */
export async function projectFiles(p: Row, outputs: string[]): Promise<ProjectFile[]> {
  const s = (await songOf(p))!, cv = p.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [p.cover_id]) : undefined, root = [safeName(s.artist || 'Unknown Artist'), safeName(s.title)], out: ProjectFile[] = [], ids: [string, string | null | undefined, string][] = [];
  const rn = cv ? await one(`SELECT * FROM renders WHERE cover_id=$1 AND kind='full' AND status='done' ORDER BY created_at DESC LIMIT 1`, [cv.id]) : undefined;
  ids.push(['original', p.source_asset_id, 'Original Audio'], ['instrumental', cv?.mp3_asset_id, 'Generated Instrumental'], ['instrumental', cv?.lossless_asset_id, 'Generated Instrumental'], ['video', rn?.video_asset_id, 'Karaoke Video'], ['thumbnail', rn?.thumbnail_asset_id, 'Thumbnail']);
  for (const [k, id, folder] of ids) if (id && outputs.includes(k)) { const a = await one('SELECT * FROM assets WHERE id=$1', [id]); if (a) out.push({ path: [...root, folder, a.filename], mime: a.mime, bytes: Number(a.bytes), asset: a }); }
  const text = (folder: string, name: string, body: string, mime = 'text/plain') => out.push({ path: [...root, folder, name], mime, bytes: Buffer.byteLength(body), text: body });
  const ly = await one('SELECT * FROM lyrics WHERE project_id=$1', [p.id]), sy = cv ? await one('SELECT * FROM syncs WHERE cover_id=$1', [cv.id]) : undefined, t = safeName(s.title);
  if (outputs.includes('lyrics')) { if (ly) text('Lyrics', `${t}.txt`, ly.body); if (sy) { text('Lyrics', `${t}.lrc`, toLrc(sy.lines, s as any, true)); text('Lyrics', `${t}.srt`, toSrt(sy.lines)); } }
  if (outputs.includes('prompt')) { const pr = await q('SELECT * FROM prompts WHERE project_id=$1 ORDER BY created_at', [p.id]); if (pr.length) text('Prompts', 'Arrangements.txt', pr.map((x) => `${x.name}${x.id === cv?.prompt_id ? ' (used for this version)' : ''}\n${x.caption}\nAvoid: ${x.exclusions}\n`).join('\n')); }
  if (outputs.includes('metadata')) {
    const an = p.source_asset_id ? await one('SELECT report FROM analyses WHERE asset_id=$1', [p.source_asset_id]) : undefined, d = await one('SELECT doc FROM designs WHERE project_id=$1', [p.id]);
    text('Metadata', 'song.json', JSON.stringify({ title: s.title, artist: s.artist, album: s.album, year: s.year, version: s.version, isrc: s.isrc, rights: p.rights, analysis: an?.report, quality: cv?.qc }, null, 2), 'application/json');
    text('Project Files', 'project.json', JSON.stringify({ format: 'karaoke-cover-studio/1', name: p.name, settings: p.settings, cover: cv && { version: cv.version_no, caption: cv.caption, referenceMode: cv.reference_mode }, lyrics: ly?.body, sync: sy?.lines, design: d?.doc }, null, 2), 'application/json');
  }
  return out;
}

