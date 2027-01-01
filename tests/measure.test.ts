/** The browser version has no FFmpeg, so its own measurements are held against FFmpeg's here. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { measure } from '../src/shared/measure.ts';
import { grade } from '../src/shared/quality.ts';
import { qualityCheck } from '../src/server/services/media.ts';

const dir = mkdtempSync(join(tmpdir(), 'measure-')); afterAll(() => rmSync(dir, { recursive: true, force: true }));
const make = (name: string, graph: string, secs: number, rate = 44100) => { const f = join(dir, name); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', graph, '-t', String(secs), '-ar', String(rate), '-c:a', 'pcm_f32le', f]); return f; };
function pcm(file: string, rate: number, channels: number) { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-'], { maxBuffer: 1 << 29 }), all = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), n = all.length / channels; return Array.from({ length: channels }, (_, c) => Float32Array.from({ length: n }, (_, i) => all[i * channels + c])); }
const CASES: [string, string, number, number, number][] = [
  ['a steady tone', 'aevalsrc=0.3*sin(2*PI*997*t)|0.3*sin(2*PI*997*t):s=48000', 30, 48000, 2],
  ['uneven music-like noise in stereo', "aevalsrc='(0.1+0.3*abs(sin(t/3)))*sin(2*PI*220*t)*(0.5+0.5*random(0))|(0.1+0.2*abs(cos(t/5)))*sin(2*PI*331*t)*(0.5+0.5*random(1))':s=44100", 40, 44100, 2],
  ['one channel', 'aevalsrc=0.2*sin(2*PI*440*t)+0.1*sin(2*PI*3000*t):s=44100', 30, 44100, 1],
  ['peaks that fall between the samples', 'aevalsrc=0.95*sin(2*PI*12000*t+PI/4)*min(1\\,t*4)|0.95*sin(2*PI*12000*t+PI/4)*min(1\\,t*4):s=48000', 30, 48000, 2],
  ['a clipped recording', 'aevalsrc=max(-0.9\\,min(0.9\\,3*sin(2*PI*110*t)))|max(-0.9\\,min(0.9\\,3*sin(2*PI*110*t))):s=48000', 30, 48000, 2],
  ['a long gap and a fade at the end', "aevalsrc='if(between(t\\,12\\,16)\\,0\\,0.3*sin(2*PI*300*t))*min(1\\,(30-t)/4)|if(between(t\\,12\\,16)\\,0\\,0.3*sin(2*PI*300*t))*min(1\\,(30-t)/4)':s=48000", 30, 48000, 2],
  ['near silence', 'aevalsrc=0.0005*sin(2*PI*300*t)|0.0005*sin(2*PI*300*t):s=48000', 30, 48000, 2],
];
describe('measurements without FFmpeg', () => {
  it('notices a stereo song that stops at full level', async () => { expect((await qualityCheck(make('stop.wav', 'aevalsrc=0.3*sin(2*PI*997*t)|0.3*sin(2*PI*997*t):s=48000', 30, 48000), 30)).checks.find((c) => c.id === 'ending')!.status).toBe('warn'); });
  it.each(CASES)('agree with FFmpeg for %s', async (name, graph, secs, rate, channels) => {
    const f = make(`${CASES.findIndex((c) => c[0] === name)}.wav`, graph, secs, rate), theirs = await qualityCheck(f, secs), m = measure(pcm(f, rate, channels), rate), ours = grade({ ...m, expected: secs, errors: 0 });
    expect(ours.checks.map((c) => [c.id, c.status])).toEqual(theirs.checks.map((c) => [c.id, c.status])); expect(ours.verdict).toBe(theirs.verdict);
    if (Number.isFinite(theirs.loudness!)) expect(Math.abs(ours.loudness! - theirs.loudness!)).toBeLessThanOrEqual(0.15); else expect(ours.loudness).toBe(theirs.loudness);
    expect(Math.abs(ours.truePeak! - theirs.truePeak!)).toBeLessThanOrEqual(0.3); expect(ours.checks.find((c) => c.id === 'silence')!.detail).toBe(theirs.checks.find((c) => c.id === 'silence')!.detail);
    const flat = (q: typeof ours) => Number(q.checks.find((c) => c.id === 'clipping')!.detail.match(/factor ([\d.]+)/)?.[1] ?? 0); expect(Math.abs(flat(ours) - flat(theirs))).toBeLessThanOrEqual(0.2);
  }, 60_000);
});
