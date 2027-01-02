import { spawn } from 'node:child_process';
import { grade, unreadable, type Measured } from '../../shared/quality.ts';
import type { Qc } from '../../shared/types.ts';
import { clock, lengthProblem, NO_SOUND, NOT_A_RECORDING, NOT_AUDIO, RATE } from '../../shared/pcm.ts';
import { FatalError, UserError } from '../util.ts';
export { clock };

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

export interface Probe { duration: number; format: string; codec: string; sampleRate: number; channels: number; bitRate: number; hasVideo: boolean; /** How many sound tracks there are, and which one to use. */ tracks: number; track: number; width?: number; height?: number; /** The colour formula of the picture, in FFmpeg's words. A file that does not say gets the one that players assume. */ matrix: string }
export async function probe(file: string): Promise<Probe> {
  let j: any;
  try { j = JSON.parse((await run('ffprobe', ['-v', 'error', ...SAFE, '-show_format', '-show_streams', '-of', 'json', file])).stdout.toString()); }
  catch { throw new UserError('That file could not be read as audio or video. It may be damaged or in an unsupported format.'); }
  const sounds = (j.streams ?? []).filter((s: any) => s.codec_type === 'audio'), known = sounds.filter((s: any) => s.codec_name && s.codec_name !== 'unknown'), a = known.find((s: any) => s.disposition?.default) ?? known[0]; // newer phones store spatial sound next to the usual one, and nothing else can read it
  const v = j.streams?.find((s: any) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  return {
    duration: Number(j.format?.duration ?? a?.duration ?? 0), format: j.format?.format_name ?? '', codec: a?.codec_name ?? '', sampleRate: Number(a?.sample_rate ?? 0),
    channels: a?.channels ?? 0, bitRate: Number(j.format?.bit_rate ?? 0), hasVideo: !!v, tracks: sounds.length, track: a?.index ?? -1, width: v?.width, height: v?.height,
    matrix: !v || (v.color_space && v.color_space !== 'unknown') ? 'auto' : Math.min(v.width, v.height) >= 720 ? 'bt709' : 'bt601',
  };
}

const AUDIO: [RegExp, string, string][] = [
  [/^mp3$/, '.mp3', 'audio/mpeg'], [/wav/, '.wav', 'audio/wav'], [/flac/, '.flac', 'audio/flac'], [/mov|mp4|m4a/, '.m4a', 'audio/mp4'], [/ogg/, '.ogg', 'audio/ogg'], [/^aac$/, '.aac', 'audio/aac'], [/aiff/, '.aiff', 'audio/aiff'],
];
/** What the file really is, whatever its name says. */
export async function identifyAudio(file: string, otherwise = NOT_AUDIO): Promise<Probe & { ext: string; mime: string }> {
  const p = await probe(file);
  const m = AUDIO.find(([re]) => re.test(p.format));
  if (!p.codec || p.hasVideo || !m) throw new UserError(otherwise);
  const bad = lengthProblem(p.duration); if (bad) throw new UserError(bad);
  return { ...p, ext: m[1], mime: m[2] };
}

/** The file itself if it is a sound file. Of a video, or of sound that is wrapped like one, the sound alone as an MP3: without the picture, and without a word about where and when it was filmed. */
export async function soundOf(file: string): Promise<string> {
  const p = await probe(file); if (!p.hasVideo && p.tracks < 2 && !/matroska|webm/.test(p.format)) return file;
  if (!/mov|mp4|matroska|webm/.test(p.format)) throw new UserError(NOT_A_RECORDING); if (!p.codec) throw new UserError(p.tracks ? NOT_A_RECORDING : NO_SOUND); const bad = p.duration ? lengthProblem(p.duration) : null; if (bad) throw new UserError(bad); // before the work, not after it
  return toMp3(file, `${file}.mp3`, p.track);
}
/** The sound of a file as an MP3 of the best quality there is, 320 kbit/s. */
export async function toMp3(file: string, out: string, track?: number): Promise<string> {
  await ff([...SAFE, '-i', file, '-map', `0:${track ?? (await probe(file)).track}`, '-vn', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '320k', '-loglevel', 'error', out]); return out;
}

/** Interleaved stereo float PCM. */
export async function decode(file: string, rate = RATE): Promise<{ left: Float32Array; right: Float32Array }> {
  const { stdout } = await ff([...SAFE, '-i', file, '-vn', '-ac', '2', '-ar', String(rate), '-f', 'f32le', '-loglevel', 'error', '-']);
  const pcm = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.length & ~7)));
  const n = pcm.length / 2;
  const left = new Float32Array(n), right = new Float32Array(n);
  for (let i = 0; i < n; i++) { left[i] = pcm[2 * i]; right[i] = pcm[2 * i + 1]; }
  return { left, right };
}
/** Hands sound to FFmpeg, which writes it to one or more files: each entry of `outs` is the options of a file and its path. */
export async function encode(x: { left: Float32Array; right: Float32Array }, rate: number, gain: number, outs: string[][]): Promise<void> {
  const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'f32le', '-ar', String(rate), '-ac', '2', '-i', 'pipe:0', ...outs.flat()], { stdio: ['pipe', 'ignore', 'pipe'] }); let err = ''; p.stderr.on('data', (d) => (err = (err + d).slice(-4000))); p.stdin.on('error', () => {});
  const closed = new Promise<number>((ok, bad) => { p.on('error', bad); p.on('close', (c) => ok(c ?? 1)); }), n = x.left.length, step = rate * 5;
  for (let a = 0; a < n && p.exitCode === null; a += step) { const len = Math.min(step, n - a), b = new Float32Array(2 * len); for (let i = 0; i < len; i++) { b[2 * i] = x.left[a + i] * gain; b[2 * i + 1] = x.right[a + i] * gain; } if (!p.stdin.write(Buffer.from(b.buffer))) await Promise.race([new Promise((r) => p.stdin.once('drain', r)), closed]); }
  p.stdin.end(); if (await closed) throw new Error(`The sound could not be saved: ${err.trim().split('\n').at(-1)}`);
}
export async function loudness(file: string): Promise<{ integrated: number; truePeak: number; range: number }> {
  const { stderr } = await ff([...SAFE, '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const s = stderr.slice(stderr.lastIndexOf('Summary:'));
  const g = (re: RegExp) => Number(s.match(re)?.[1] ?? NaN);
  return { integrated: g(/I:\s+(-?[\d.]+|-inf)/), truePeak: g(/Peak:\s+(-?[\d.]+|-inf)/), range: g(/LRA:\s+(-?[\d.]+)/) };
}

/** Measures a finished file with FFmpeg. What counts as a fault is decided in shared/quality.ts. */
export async function qualityCheck(file: string, expected: number | null, warnings: string[] = [], about: Pick<Measured, 'sung' | 'words' | 'raised' | 'fit'> = {}): Promise<Qc> {
  let p: Probe, errors: number;
  try {
    p = await probe(file); const { stderr } = await ff(['-v', 'error', ...SAFE, '-i', file, '-vn', '-f', 'null', '-']);
    errors = stderr.trim().split('\n').filter(Boolean).length;
  } catch (e) { return unreadable((e as Error).message); }
  const l = await loudness(file), st = await ff([...SAFE, '-i', file, '-vn', '-af', 'astats=measure_perchannel=none:measure_overall=Flat_factor+Peak_count+Number_of_samples,silencedetect=n=-55dB:d=2.5', '-f', 'null', '-']);
  const starts = [...st.stderr.matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => +m[1]), ends = [...st.stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1]);
  const tail = await ff([...SAFE, '-sseof', '-0.4', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-']).catch(() => null);
  return grade({
    duration: p.duration, expected, errors, integrated: l.integrated, truePeak: l.truePeak, flat: Number(st.stderr.match(/Flat factor:\s*([\d.]+)/)?.[1] ?? 0),
    gaps: starts.map((s, i) => [Math.max(0, s), ends[i] ?? p.duration] as const), endLevel: Number(tail?.stderr.match(/mean_volume: (-?[\d.]+)/)?.[1] ?? -99) + 10 * Math.log10(p.channels || 1), warnings, ...about, // FFmpeg gives the mean of the channels
  });
}

/** ACE takes up to 64 MB. Larger files are packed losslessly; nothing is re-encoded lossily. */
export async function packForUpload(file: string, out: string) {
  await ff([...SAFE, '-i', file, '-vn', '-map_metadata', '-1', '-c:a', 'flac', '-compression_level', '8', '-loglevel', 'error', out]);
  const { size } = await (await import('node:fs/promises')).stat(out);
  if (size > 64 * 1024 * 1024) throw new FatalError('This recording is over 64 MB even after lossless compression, which is more than ACE Music accepts. Upload a 16-bit/44.1 kHz or MP3 version.');
}
