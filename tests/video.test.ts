/** Renders short stretches with the real render process and compares the pictures with what the page shows while designing. */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { execFileSync, fork, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { TEMPLATES, type Design } from '../src/shared/design.ts';
import { KaraokeRenderer, type Show } from '../src/shared/karaoke.ts';
import { probe } from '../src/server/services/media.ts';
import { loadFonts } from '../src/server/services/fonts.ts';
import type { SegmentJob } from '../src/server/services/render-segment.ts';

const dir = mkdtempSync(join(tmpdir(), 'kcs-video-')), W = 1280, H = 720, base = TEMPLATES.find((t) => t.id === 'minimal')!.doc; loadFonts(); afterAll(() => rmSync(dir, { recursive: true, force: true }));
const show = (background: Partial<Design['background']>): Show => ({ design: { ...base, resolution: '720p', aspect: '16:9', fps: 30, background: { ...base.background, ...background }, intro: { ...base.intro, mode: 'none' }, fades: { audioIn: 0, audioOut: 0, videoIn: 0, videoOut: 0 } }, lines: [{ id: 'a', text: 'Walk with me', start: 1.5, end: 3, words: [{ text: 'Walk', start: 1.5, end: 2 }, { text: 'with', start: 2, end: 2.5 }, { text: 'me', start: 2.5, end: 3 }] }] as never, duration: 6, title: 'River Song', artist: 'Test', energy: [], chords: [], beats: [] });
const render = (j: Omit<SegmentJob, 'size' | 'crf' | 'preset' | 'out'>, name: string) => new Promise<string>((ok, bad) => { const out = join(dir, `${name}.mp4`), c = fork(new URL('../src/server/services/render-segment.ts', import.meta.url), { execArgv: ['--import', 'tsx'], serialization: 'advanced' }); c.on('message', (m: any) => { if (m.done) ok(out); if (m.error) bad(new Error(m.error)); }); c.on('error', bad); c.send({ ...j, size: [W, H], crf: 14, preset: 'veryfast', out } satisfies SegmentJob); });
/** One picture of a file as a player shows it. */
const picture = (file: string, frame: number) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame}),scale=in_color_matrix=bt709:in_range=tv,format=rgba`, '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1e9 });
/** The largest difference between two pictures, in blocks of 16 by 16, because a video never keeps single pixels exactly. */
function apart(a: Uint8Array, b: Uint8Array): number { let worst = 0; for (let y = 0; y < H; y += 16) for (let x = 0; x < W; x += 16) for (let c = 0; c < 3; c++) { let d = 0; for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) { const o = ((y + j) * W + x + i) * 4 + c; d += a[o] - b[o]; } worst = Math.max(worst, Math.abs(d / 256)); } return Math.round(worst * 10) / 10; }
function drawn(s: Show, t: number, background?: unknown): Uint8Array { const c = createCanvas(W, H); new KaraokeRenderer(s, (a, b) => createCanvas(Math.max(1, a), Math.max(1, b)) as never, { background } as never, [W, H]).draw(c.getContext('2d') as never, t); return c.data(); }

test.each(['#00c2a8', '#e0218a', '#2fbf2f', '#131417'])('a background of %s has that colour in the video', async (color) => {
  const s = show({ kind: 'color', scene: 'none', colors: [color, color, color] }), file = await render({ show: s, from: 0, to: 4 }, `plain${color.slice(1)}`); expect(apart(picture(file, 2), drawn(s, 2 / 30))).toBeLessThan(4);
}, 30_000);

test.each(['tagged', 'untagged'])('words over a moving background look as they do on the page (%s)', async (kind) => {
  const image = createCanvas(W, H), x = image.getContext('2d'); x.fillStyle = '#e8c8a0'; x.fillRect(0, 0, W, H); x.fillStyle = '#2f8f5f'; x.fillRect(0, H / 2, W, H / 2); const raw = Buffer.from(image.data()), bg = join(dir, `${kind}.mp4`), tags = kind === 'tagged' ? ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'] : [];
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', '30', '-i', 'pipe:0', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-crf', '10', ...tags, bg], { input: Buffer.concat(Array(30).fill(raw)) }); expect(String(r.stderr)).toBe(''); writeFileSync(join(dir, `${kind}.png`), image.toBuffer('image/png'));
  const s = show({ kind: 'video', assetId: 'x', dim: 0.25 }), still = await loadImage(join(dir, `${kind}.png`)), file = await render({ show: s, from: 0, to: 75, background: bg, backgroundDuration: 1, backgroundMatrix: (await probe(bg)).matrix }, `moving-${kind}`), at = [0, 20, 30, 40, 74]; // empty, appearing, waiting, half sung
  expect(at.map((f) => apart(picture(file, f), drawn(s, f / 30, still))).filter((d) => d >= 6)).toEqual([]);
}, 30_000);
