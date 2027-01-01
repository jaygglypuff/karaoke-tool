import { spawn } from 'node:child_process';
import type { Qc, QcCheck } from '../../shared/types.ts';
import { FatalError, UserError } from '../util.ts';

export async function run(cmd: string, args: string[], opts: { onStderr?: (s: string) => void; timeoutMs?: number; binary?: boolean } = {}): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((ok, bad) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeoutMs ?? 600_000);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { const s = String(d); err = (err + s).slice(-200_000); opts.onStderr?.(s); });
    p.on('error', (e) => { clearTimeout(timer); bad(new Error(`${cmd} could not start: ${e.message}`)); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) ok({ stdout: Buffer.concat(out), stderr: err });
      else bad(new Error(`${cmd} failed (${code}): ${err.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}
const ff = (args: string[], o = {}) => run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], o);
export { ff as ffmpeg };
/** Local files only: a crafted media file must not make FFmpeg open network addresses. */
const SAFE = ['-protocol_whitelist', 'file,pipe,crypto,data'];

export interface Probe { duration: number; format: string; codec: string; sampleRate: number; channels: number; bitRate: number; hasVideo: boolean; width?: number; height?: number }
export async function probe(file: string): Promise<Probe> {
  let j: any;
  try { j = JSON.parse((await run('ffprobe', ['-v', 'error', ...SAFE, '-show_format', '-show_streams', '-of', 'json', file])).stdout.toString()); }
  catch { throw new UserError('That file could not be read as audio or video. It may be damaged or in an unsupported format.'); }
  const a = j.streams?.find((s: any) => s.codec_type === 'audio');
  const v = j.streams?.find((s: any) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  return {
    duration: Number(j.format?.duration ?? a?.duration ?? 0), format: j.format?.format_name ?? '', codec: a?.codec_name ?? '', sampleRate: Number(a?.sample_rate ?? 0),
    channels: a?.channels ?? 0, bitRate: Number(j.format?.bit_rate ?? 0), hasVideo: !!v, width: v?.width, height: v?.height,
  };
}

const AUDIO: [RegExp, string, string][] = [
  [/^mp3$/, '.mp3', 'audio/mpeg'], [/wav/, '.wav', 'audio/wav'], [/flac/, '.flac', 'audio/flac'], [/mov|mp4|m4a/, '.m4a', 'audio/mp4'], [/ogg/, '.ogg', 'audio/ogg'], [/^aac$/, '.aac', 'audio/aac'], [/aiff/, '.aiff', 'audio/aiff'],
];
/** What the file really is, whatever its name says. */
export async function identifyAudio(file: string): Promise<Probe & { ext: string; mime: string }> {
  const p = await probe(file);
  const m = AUDIO.find(([re]) => re.test(p.format));
  if (!p.codec || p.hasVideo || !m) throw new UserError('Please choose an audio file: MP3, WAV, FLAC, M4A, OGG, AAC or AIFF.');
  if (p.duration < 10) throw new UserError('That recording is shorter than 10 seconds.');
  if (p.duration > 480) throw new UserError(`That recording is ${Math.ceil(p.duration / 60)} minutes long. ACE Music accepts up to 8 minutes; please trim it first.`);
  return { ...p, ext: m[1], mime: m[2] };
}

export const RATE = 22050;
/** Interleaved stereo float PCM. */
export async function decode(file: string): Promise<{ left: Float32Array; right: Float32Array }> {
  const { stdout } = await ff([...SAFE, '-i', file, '-vn', '-ac', '2', '-ar', String(RATE), '-f', 'f32le', '-loglevel', 'error', '-']);
  const pcm = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.length & ~7)));
  const n = pcm.length / 2;
  const left = new Float32Array(n), right = new Float32Array(n);
  for (let i = 0; i < n; i++) { left[i] = pcm[2 * i]; right[i] = pcm[2 * i + 1]; }
  return { left, right };
}
export function peaks(ch: { left: Float32Array; right: Float32Array }, points = 1600): number[] {
  const n = ch.left.length, out: number[] = [];
  let max = 0.0001;
  for (let i = 0; i < points; i++) {
    let m = 0;
    for (let j = Math.floor((i * n) / points); j < Math.floor(((i + 1) * n) / points); j++) m = Math.max(m, Math.abs(ch.left[j]), Math.abs(ch.right[j]));
    out.push(m); max = Math.max(max, m);
  }
  return out.map((v) => Math.round((v / max) * 100) / 100);
}

export async function loudness(file: string): Promise<{ integrated: number; truePeak: number; range: number }> {
  const { stderr } = await ff([...SAFE, '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const s = stderr.slice(stderr.lastIndexOf('Summary:'));
  const g = (re: RegExp) => Number(s.match(re)?.[1] ?? NaN);
  return { integrated: g(/I:\s+(-?[\d.]+|-inf)/), truePeak: g(/Peak:\s+(-?[\d.]+|-inf)/), range: g(/LRA:\s+(-?[\d.]+)/) };
}

/** Technical checks. They find broken files, not bad music: a person still has to listen. */
export async function qualityCheck(file: string, expected: number | null, warnings: string[] = []): Promise<Qc> {
  const checks: QcCheck[] = [];
  const add = (id: string, label: string, status: QcCheck['status'], detail: string) => checks.push({ id, label, status, detail });
  let p: Probe;
  try {
    p = await probe(file);
    const { stderr } = await ff(['-v', 'error', ...SAFE, '-i', file, '-vn', '-f', 'null', '-']);
    const errs = stderr.trim().split('\n').filter(Boolean).length;
    add('integrity', 'File integrity', errs ? 'warn' : 'pass', errs ? `${errs} decoding errors` : 'Decodes from start to end without errors');
  } catch (e) {
    add('integrity', 'File integrity', 'fail', (e as Error).message);
    return { verdict: 'fail', checks };
  }
  if (expected) {
    const off = Math.abs(p.duration - expected) / expected;
    add('duration', 'Length', off < 0.08 ? 'pass' : off < 0.3 ? 'warn' : 'fail', `${p.duration.toFixed(1)} s, requested ${expected.toFixed(0)} s`);
  } else add('duration', 'Length', p.duration >= 25 ? 'pass' : 'fail', `${p.duration.toFixed(1)} s`);

  const l = await loudness(file);
  add('loudness', 'Loudness', !Number.isFinite(l.integrated) || l.integrated < -40 ? 'fail' : l.integrated < -24 || l.integrated > -7 ? 'warn' : 'pass', `${l.integrated} LUFS integrated`);
  add('peak', 'True peak', l.truePeak > 1.5 ? 'warn' : 'pass', `${l.truePeak} dBTP`);

  const st = await ff([...SAFE, '-i', file, '-vn', '-af', 'astats=measure_perchannel=none:measure_overall=Flat_factor+Peak_count+Number_of_samples,silencedetect=n=-55dB:d=2.5', '-f', 'null', '-']);
  const flat = Number(st.stderr.match(/Flat factor:\s*([\d.]+)/)?.[1] ?? 0);
  add('clipping', 'Clipping', flat > 20 ? 'fail' : flat > 3 ? 'warn' : 'pass', flat > 3 ? `Flattened peaks found (flat factor ${flat.toFixed(1)})` : 'No runs of flattened peaks');
  const starts = [...st.stderr.matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => +m[1]);
  const ends = [...st.stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1]);
  const gaps = starts.map((s, i) => [Math.max(0, s), ends[i] ?? p.duration] as const);
  const middle = gaps.filter(([s, e]) => s > 1 && e < p.duration - 1);
  const silent = gaps.reduce((n, [s, e]) => n + e - s, 0);
  add('silence', 'Silence', silent > p.duration * 0.5 ? 'fail' : middle.length ? 'warn' : 'pass', middle.length ? `Gap${middle.length > 1 ? 's' : ''} at ${middle.map(([s]) => clock(s)).join(', ')}` : 'No unexpected gaps');

  const tail = await ff([...SAFE, '-sseof', '-0.4', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-']).catch(() => null);
  const end = Number(tail?.stderr.match(/mean_volume: (-?[\d.]+)/)?.[1] ?? -99);
  const cut = end > l.integrated - 3;
  add('ending', 'Complete ending', cut ? 'warn' : 'pass', cut ? 'The track is still at full level when it stops. It may be cut off.' : 'Ends with a decay or fade');
  add('instrumental', 'Instrumental only', 'unknown', 'Requested without lyrics, which ACE Music documents as instrumental. Not verified by ear: please listen for stray vocals.');
  for (const w of warnings) add('ace', 'ACE Music note', 'warn', w);
  const verdict = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
  return { verdict, checks, loudness: l.integrated, truePeak: l.truePeak, duration: p.duration };
}
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** ACE takes up to 64 MB. Larger files are packed losslessly; nothing is re-encoded lossily. */
export async function packForUpload(file: string, out: string) {
  await ff([...SAFE, '-i', file, '-vn', '-map_metadata', '-1', '-c:a', 'flac', '-compression_level', '8', '-loglevel', 'error', out]);
  const { size } = await (await import('node:fs/promises')).stat(out);
  if (size > 64 * 1024 * 1024) throw new FatalError('This recording is over 64 MB even after lossless compression, which is more than ACE Music accepts. Upload a 16-bit/44.1 kHz or MP3 version.');
}
