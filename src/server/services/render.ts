import { createCanvas, loadImage } from '@napi-rs/canvas';
import { fork } from 'node:child_process';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from '../env.ts';
import { one, type Row } from '../db.ts';
import { FatalError, sha256 } from '../util.ts';
import { frameSize, timeline, type Design } from '../../shared/design.ts';
import { firstSung, KaraokeRenderer, type Show } from '../../shared/karaoke.ts';
import { creditOf } from '../../shared/names.ts';
import { toLocal } from './storage.ts';
import { ffmpeg, probe } from './media.ts';
import { loadFonts } from './fonts.ts';
import type { SegmentJob } from './render-segment.ts';

const exists = (p: string) => access(p).then(() => true, () => false);
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export async function loadShow(projectId: string, cover: Row, design: Design): Promise<Show> {
  const p = (await one('SELECT s.title, s.artist, s.writers FROM projects p JOIN songs s ON s.id=p.song_id WHERE p.id=$1', [projectId]))!;
  const sync = await one('SELECT lines FROM syncs WHERE cover_id=$1', [cover.id]);
  const a = await one('SELECT report, features FROM analyses WHERE asset_id=$1', [cover.mp3_asset_id]);
  return { design, lines: sync?.lines ?? [], duration: cover.duration_sec, title: p.title, artist: p.artist, credit: creditOf(p), energy: a?.report.energy ?? [], chords: a?.report.chords ?? [], beats: a?.features.beats ?? [] };
}
async function mediaFor(userId: string, d: Design, dir: string) {
  const get = async (id: string | null) => (id ? one('SELECT * FROM assets WHERE id=$1 AND user_id=$2', [id, userId]) : undefined);
  const bg = ['image', 'video'].includes(d.background.kind) ? await get(d.background.assetId) : undefined, logo = await get(d.brand.logoAssetId);
  if (['image', 'video'].includes(d.background.kind) && !bg) throw new FatalError('The background file for this video is missing. Choose another background.');
  const background = bg && (await toLocal(bg, dir));
  return { background, backgroundDuration: bg?.duration_sec ?? undefined, backgroundMatrix: background && d.background.kind === 'video' ? (await probe(background)).matrix : undefined, logo: logo && (await toLocal(logo, dir)) };
}

/** Draws in parallel 15-second segments. Finished segments stay on disk, so an interrupted render continues where it stopped. */
export async function renderVideo(o: { renderId: string; userId: string; show: Show; audio: Row; preview?: boolean; onProgress: (p: number) => Promise<void>; signal: AbortSignal }): Promise<{ file: string; dir: string; total: number }> {
  const { show } = o, d = show.design, full = frameSize(d.aspect, d.resolution), k = o.preview ? 480 / Math.min(...full) : 1;
  const size: [number, number] = o.preview ? [even(full[0] * k), even(full[1] * k)] : full, tl = timeline(d, show.duration);
  const first = firstSung(show.lines), begin = o.preview ? Math.max(0, tl.songStart + first - 3) : 0, length = o.preview ? Math.min(25, tl.total - begin) : tl.total;
  const dir = join(env.dataDir, 'work', o.renderId); await mkdir(dir, { recursive: true });
  const media = await mediaFor(o.userId, d, dir), audio = await toLocal(o.audio, dir), F0 = Math.round(begin * d.fps), F1 = F0 + Math.round(length * d.fps), step = d.fps * 15;
  const segs: { from: number; to: number; out: string }[] = [];
  for (let f = F0; f < F1; f += step) segs.push({ from: f, to: Math.min(F1, f + step), out: join(dir, `seg-${String(segs.length).padStart(4, '0')}-${sha256(JSON.stringify([show, size, f])).slice(0, 10)}.mp4`) });
  let frames = 0; const todo: typeof segs = [];
  for (const s of segs) (await exists(s.out)) ? (frames += s.to - s.from) : todo.push(s);
  let last = 0; const tick = (n: number) => { frames += n; if (Date.now() - last > 1000) { last = Date.now(); void o.onProgress(Math.min(0.95, (0.95 * frames) / (F1 - F0))); } };
  const queue = [...todo], stop = new AbortController(), signal = AbortSignal.any([o.signal, stop.signal]);
  await Promise.all(Array.from({ length: Math.min(env.renderProcesses, queue.length) }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      try { await segment({ show, size, ...s, ...media, crf: o.preview ? 26 : 19, preset: o.preview ? 'ultrafast' : 'veryfast' }, tick, signal); } catch (e) { stop.abort(); throw e; }
    }
  }));
  const list = join(dir, 'list.txt'), file = join(dir, 'final.mp4'); await writeFile(list, segs.map((s) => `file '${s.out}'`).join('\n'));
  const af = [`adelay=${Math.round(tl.songStart * 1000)}:all=1`, d.fades.audioIn && `afade=t=in:st=${tl.songStart}:d=${d.fades.audioIn}`, d.fades.audioOut && `afade=t=out:st=${Math.max(0, tl.songEnd - d.fades.audioOut)}:d=${d.fades.audioOut}`, `apad=whole_dur=${tl.total}`, `atrim=${begin}:${begin + length}`, 'asetpts=PTS-STARTPTS'].filter(Boolean).join(',');
  await ffmpeg(['-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-i', audio, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-af', af, '-c:a', 'aac', '-b:a', o.preview ? '128k' : '320k', '-ar', '48000', '-movflags', '+faststart', '-metadata', `title=${show.title}`, file]);
  const p = await probe(file); // check the finished file, not just the exit code
  if (!p.hasVideo || !p.codec || Math.abs(p.duration - length) > 0.5) throw new Error(`The finished video is ${p.duration.toFixed(1)} s long but should be ${length.toFixed(1)} s`);
  return { file, dir, total: length };
}
function segment(job: SegmentJob, tick: (n: number) => void, signal: AbortSignal): Promise<void> {
  return new Promise((ok, bad) => {
    const c = fork(new URL('./render-segment.ts', import.meta.url), { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], serialization: 'advanced' });
    let result: Error | null | undefined; const kill = () => c.kill('SIGKILL'); signal.addEventListener('abort', kill, { once: true });
    if (signal.aborted) kill();
    c.on('message', (m: any) => { if (m.frames) tick(m.frames); if (m.done) result = null; if (m.error) result = new Error(m.error); });
    c.on('error', (e) => { result = e; }); c.on('close', () => { signal.removeEventListener('abort', kill); result === null ? ok() : bad(result ?? new Error(signal.aborted ? 'Rendering was stopped' : 'A render process ended unexpectedly')); });
    c.send(job);
  });
}
export const cleanRender = (id: string) => rm(join(env.dataDir, 'work', id), { recursive: true, force: true });

/** 1280×720 (or matching shape) still with the song title. */
export async function thumbnail(userId: string, show: Show, out: string, dir: string) {
  loadFonts(); await mkdir(dir, { recursive: true });
  const full = frameSize(show.design.aspect, '720p'), media = await mediaFor(userId, show.design, dir); let bg = media.background;
  if (bg && show.design.background.kind === 'video') { const still = join(dir, 'still.png'); await ffmpeg(['-loglevel', 'error', '-ss', String(Math.min(2, (media.backgroundDuration ?? 4) / 2)), '-i', bg, '-vf', `scale=in_color_matrix=${media.backgroundMatrix}`, '-frames:v', '1', still]); bg = still; }
  const design: Design = { ...show.design, background: { ...show.design.background, kind: bg ? 'image' : show.design.background.kind }, intro: { ...show.design.intro, mode: 'card', seconds: 6 }, fades: { audioIn: 0, audioOut: 0, videoIn: 0, videoOut: 0 }, progressBar: false };
  const c = createCanvas(...full), r = new KaraokeRenderer({ ...show, design, lines: [] }, (a, b) => createCanvas(Math.max(1, a), Math.max(1, b)) as any, { background: bg && (await loadImage(bg)), logo: media.logo && (await loadImage(media.logo)) }, full);
  r.draw(c.getContext('2d') as any, 3); await writeFile(out, await c.encode('jpeg', 90));
}
