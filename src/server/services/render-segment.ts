/** Child process: draws one stretch of video and pipes raw frames to FFmpeg. */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rename } from 'node:fs/promises';
import { KaraokeRenderer, type Show } from '../../shared/karaoke.ts';
import { loadFonts } from './fonts.ts';

export interface SegmentJob { show: Show; size: [number, number]; from: number; to: number; out: string; background?: string; backgroundDuration?: number; /** For a moving background: the colour formula it was made with. */ backgroundMatrix?: string; logo?: string; crf: number; preset: string }

/** Players read HD video with the HD colour formula. FFmpeg would use the one for old television unless told. */
const HD = 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p';

process.once('message', async (j: SegmentJob) => {
  try {
    loadFonts();
    const fps = j.show.design.fps, [w, h] = j.size, video = j.show.design.background.kind === 'video' && !!j.background;
    const media = { background: j.background && !video ? await loadImage(j.background) : undefined, logo: j.logo ? await loadImage(j.logo) : undefined };
    const r = new KaraokeRenderer(j.show, (a, b) => createCanvas(Math.max(1, a), Math.max(1, b)) as any, media, j.size);
    const canvas = createCanvas(w, h), ctx = canvas.getContext('2d') as any;
    const raw = ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', 'pipe:0'];
    // The canvas hands out colours already multiplied by their opacity. FFmpeg lays those over the moving picture correctly only in packed RGB (tests/video.test.ts measures it).
    const args = video
      ? ['-stream_loop', '-1', '-ss', String((j.from / fps) % Math.max(0.1, j.backgroundDuration ?? 1)), '-i', j.background!, ...raw, '-filter_complex', `[0:v]fps=${fps},scale=${w}:${h}:force_original_aspect_ratio=increase:in_color_matrix=${j.backgroundMatrix ?? 'auto'},crop=${w}:${h},setsar=1,format=rgb24[b];[b][1:v]overlay=format=rgb:alpha=premultiplied:shortest=1,${HD}[v]`, '-map', '[v]']
      : [...raw, '-vf', HD];
    const tmp = `${j.out}.tmp.mp4`;
    const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, '-frames:v', String(j.to - j.from), '-an', '-c:v', 'libx264', '-threads', '4', '-preset', j.preset, '-crf', String(j.crf), '-g', String(fps * 2), '-video_track_timescale', '90000', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', tmp], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = ''; ff.stderr.on('data', (d) => (err += d)); ff.stdin.on('error', () => {});
    const closed = once(ff, 'close');
    for (let f = j.from; f < j.to; f++) {
      r.draw(ctx, f / fps, video);
      if (ff.exitCode !== null) break;
      if (!ff.stdin.write(canvas.data())) await Promise.race([once(ff.stdin, 'drain'), closed]);
      if (f % fps === 0) process.send?.({ frames: fps });
    }
    ff.stdin.end();
    const [code] = await closed; if (code) throw new Error(err.trim().split('\n').slice(-2).join(' ') || `ffmpeg exited with ${code}`);
    await rename(tmp, j.out); // a finished name means a finished segment, so a restart can skip it
    process.send?.({ done: true }, () => process.exit(0));
  } catch (e) { process.send?.({ error: (e as Error).message }, () => process.exit(1)); }
});
