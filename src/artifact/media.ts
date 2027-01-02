/** The heavy work, done by the browser itself: reading, measuring and encoding. Nothing leaves the device. */
import { LISTEN_RATE } from '../shared/align.ts';
import { liftFor } from '../shared/level.ts';
import { COMPARE_RATE } from '../shared/parts.ts';
import { RATE } from '../shared/pcm.ts';
import { grade } from '../shared/quality.ts';
import type { measure } from '../shared/measure.ts';
import { Final, Unreachable, type AudioInfo, type Engine, type Studied } from './engine.ts';
import type { Face, VideoDone } from './video.worker.ts';
import type { AnalysisDone } from './analysis.worker.ts';
import { unwrap } from '../shared/unwrap.ts';
import type { TimerDone, TimerOrder } from './timer.worker.ts';

const part = <T,>(p: Promise<T>) => p.catch(() => { throw new Unreachable(); });
/** Reads and writes sound and video files. Too big to hold up the first screen. */
export const lib = () => part(import('mediabunny'));
const TYPES = 'Please choose an audio file: MP3, WAV, FLAC, M4A, OGG or AAC.', UNREADABLE = 'This browser cannot read that file. Save it as MP3 or WAV and add it again.', stopped = () => new Error('Stopped');

/** Runs one task in its own worker and closes it afterwards, so that its memory is given back at once. */
function task<T>(w: Worker, ask: unknown, give: Transferable[], signal: AbortSignal, onProgress?: (p: number) => void): Promise<T> {
  return new Promise<T>((ok, no) => {
    const end = () => { w.terminate(); signal.removeEventListener('abort', stop); }, stop = () => { end(); no(stopped()); };
    let here = false; w.onmessage = ({ data: m }) => { if (m.here) { here = true; return; } if (m.progress !== undefined) return onProgress?.(m.progress); end(); if (m.error !== undefined) no(m.lost ? new Unreachable() : m.final ? new Final(m.error) : new Error(m.error)); else ok(m.done); };
    w.onerror = (e) => { end(); no(here || e.message ? new Error(e.message || 'A background task stopped. The browser may be short of memory.') : new Unreachable()); };
    signal.addEventListener('abort', stop); if (signal.aborted) return stop(); w.postMessage(ask, give);
  });
}
const analysis = <K extends keyof AnalysisDone>(op: K, ask: object, give: Transferable[], signal: AbortSignal) => task<AnalysisDone[K]>(new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' }), { op, ...ask }, give, signal);
/** One or two channels of sound at the wanted rate. */
async function decode(file: Blob, rate: number): Promise<Float32Array<ArrayBuffer>[]> {
  const b = await new OfflineAudioContext(2, 1, rate).decodeAudioData(await file.arrayBuffer()).catch(() => { throw new Final(UNREADABLE); });
  return Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, i) => b.getChannelData(i));
}
const buffers = (ch: Float32Array<ArrayBuffer>[]) => ch.map((c) => c.buffer), mono = async (file: Blob, rate: number) => { const [a, b] = await decode(file, rate); return b ? a.map((v, i) => (v + b[i]) / 2) : a; };
async function identify(file: Blob): Promise<AudioInfo> {
  const m = await lib(), input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS });
  try {
    const f = await input.getFormat().catch(() => null), kinds: [object, string, string][] = [[m.MP3, '.mp3', 'audio/mpeg'], [m.WAVE, '.wav', 'audio/wav'], [m.FLAC, '.flac', 'audio/flac'], [m.MP4, '.m4a', 'audio/mp4'], [m.QTFF, '.m4a', 'audio/mp4'], [m.OGG, '.ogg', 'audio/ogg'], [m.ADTS, '.aac', 'audio/aac']], k = kinds.find(([x]) => x === f);
    const a = k && (await input.getPrimaryAudioTrack()); if (!k || !a || (await input.getPrimaryVideoTrack())) throw new Final(TYPES);
    return { ext: k[1], mime: k[2], duration: await a.computeDuration(), codec: a.codec ?? 'unknown', sampleRate: a.sampleRate, channels: a.numberOfChannels };
  } catch (e) { throw e instanceof Final ? e : new Final(UNREADABLE); } finally { input.dispose(); }
}
/** Loudness and peaks need the original sample rate; everything musical is found at 22,050 Hz. */
async function study(file: Blob, signal: AbortSignal): Promise<Studied & { measured: ReturnType<typeof measure> }> {
  const rate = Math.min(96_000, Math.max(8000, (await identify(file)).sampleRate)); let ch = await decode(file, rate); const measured = await analysis('measure', { ch, rate }, buffers(ch), signal);
  ch = await decode(file, RATE); const a = await analysis('analyze', { ch }, buffers(ch), signal), l = measured.integrated; return { ...a, report: { ...a.report, loudness: Number.isFinite(l) ? l : null }, measured };
}
/** The page's own font files for one family, so the video is drawn with the same letters. */
function faces(family: string, weights: number[]): Face[] {
  const out: Face[] = []; for (const sheet of document.styleSheets) { let rules: CSSRule[] = []; try { rules = [...sheet.cssRules]; } catch { continue; } // a style sheet from elsewhere
    for (const r of rules) if (r instanceof CSSFontFaceRule) { const g = (p: string) => r.style.getPropertyValue(p).replace(/^["']|["']$/g, ''), url = g('src').match(/url\(["']?([^"')]+)/)?.[1]; if (url && g('font-family') === family && weights.includes(Number(g('font-weight')))) out.push({ family, url: new URL(url, sheet.href ?? document.baseURI).href, weight: g('font-weight'), range: g('unicode-range') || 'U+0-10FFFF' }); } } return out;
}
let mp3: Promise<unknown> | null = null;
/** MP3 knows few sample rates. */
const rateOf = async (file: Blob) => { const r = (await identify(file)).sampleRate; return [44_100, 48_000].includes(r) ? r : 48_000; };
/** Writes sound into a file: an MP3, or a WAV that loses nothing. */
async function write(ch: Float32Array[], rate: number, codec: 'mp3' | 'pcm-s16' | 'pcm-s24', signal: AbortSignal, onProgress: (p: number) => void): Promise<Blob> {
  const m = await lib(), n = ch[0].length; if (codec === 'mp3') await (mp3 ??= part(import('@mediabunny/mp3-encoder')).then((x) => x.registerMp3Encoder(), (e) => { mp3 = null; throw e; }));
  const target = new m.BufferTarget(), out = new m.Output({ format: codec === 'mp3' ? new m.Mp3OutputFormat() : new m.WavOutputFormat(), target }), src = new m.AudioSampleSource(codec === 'mp3' ? { codec, quality: new m.Quality({ bitrate: 320_000 }) } : { codec }); out.addAudioTrack(src); await out.start();
  for (let at = 0; at < n; at += rate) { if (signal.aborted) { await out.cancel(); throw stopped(); } const len = Math.min(rate, n - at), data = new Float32Array(len * ch.length); ch.forEach((c, k) => data.set(c.subarray(at, at + len), k * len)); const s = new m.AudioSample({ data, format: 'f32-planar', numberOfChannels: ch.length, sampleRate: rate, timestamp: at / rate }); await src.add(s); s.close(); onProgress(at / n); }
  await out.finalize(); return new Blob([target.buffer!], { type: codec === 'mp3' ? 'audio/mpeg' : 'audio/wav' });
}
const PICTURES: [string, (b: Uint8Array) => boolean][] = [['image/png', (b) => b[0] === 0x89 && b[1] === 0x50], ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8], ['image/webp', (b) => b[0] === 0x52 && b[8] === 0x57 && b[9] === 0x45]];

export const engine: Engine = {
  identify, study: async (f, signal) => { const { measured: _, ...r } = await study(f, signal); return r; },
  async inspect(f, { expected, sung, raised }, signal) { const { measured, ...r } = await study(f, signal); return { ...r, qc: grade({ ...measured, expected, sung, raised, errors: 0 }) }; },
  sound: (f) => mono(f, COMPARE_RATE),
  async picture(file, logo) {
    const b = new Uint8Array(await file.slice(0, 12).arrayBuffer()), mime = PICTURES.find(([, is]) => is(b))?.[0], sorry = () => new Final(logo ? 'Use a PNG, JPEG or WebP image for the logo.' : 'Use a PNG, JPEG or WebP image, or an MP4, MOV or WebM video.');
    if (mime) { const i = await createImageBitmap(file).catch(() => { throw sorry(); }), r = { mime, still: true, duration: null, width: i.width, height: i.height }; i.close(); return r; } if (logo) throw sorry();
    const m = await lib(), input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS }); try { const f = await input.getFormat().catch(() => null), v = f && (await input.getPrimaryVideoTrack()); if (!v || ![m.MP4, m.QTFF, m.WEBM, m.MATROSKA].some((x) => x === f)) throw sorry(); if (!(await v.canDecode())) throw new Final('This browser cannot play that video. Save it as an MP4 (H.264) and add it again.'); return { mime: f === m.WEBM || f === m.MATROSKA ? 'video/webm' : 'video/mp4', still: false, duration: await v.computeDuration(), width: v.displayWidth, height: v.displayHeight }; } finally { input.dispose(); }
  },
  async soundOf(file) { const s = await unwrap(await lib(), file); if (!s) return null; const rate = await rateOf(s); return write(await decode(s, rate), rate, 'mp3', new AbortController().signal, () => {}); },
  toMp3: async (file, signal, onProgress) => { const rate = await rateOf(file); return write(await decode(file, rate), rate, 'mp3', signal, onProgress); },
  async lift(music, { file, late }, signal) {
    const rate = 44_100, loud = (ch: Float32Array<ArrayBuffer>[]) => analysis('measure', { ch, rate }, buffers(ch), signal); let song = await decode(file, rate);
    if (late !== null) { const by = Math.round(late * rate), voice = song; song = await decode(music, rate); song.forEach((c, k) => { const v = voice[k] ?? voice[0]; for (let i = Math.max(0, -by), e = Math.min(c.length, v.length - by); i < e; i++) c[i] += v[i + by]; }); } // both together are the song
    const want = (await loud(song)).integrated; song = []; const has = await loud(await decode(music, rate)); return liftFor(want, has.integrated, has.truePeak);
  },
  async raise(file, dB, signal, onProgress) {
    const rate = await rateOf(file), i = await identify(file), was = await decode(file, rate), ch = await analysis('raise', { ch: was, rate, dB }, buffers(was), signal), wav = ['.wav', '.flac'].includes(i.ext);
    return { mp3: await write(ch, rate, 'mp3', signal, (p) => onProgress(wav ? 0.8 * p : p)), wav: wav ? await write(ch, rate, i.codec === 'pcm-s16' ? 'pcm-s16' : 'pcm-s24', signal, (p) => onProgress(0.8 + 0.2 * p)) : null };
  },
  synchronize: (input, signal) => analysis('sync', { input }, [], signal),
  timer: { file: 'model_quantized.onnx', url: 'https://huggingface.co/Xenova/wav2vec2-base-960h/resolve/a19f851b3d42865797e410752b4c570c871e4825/onnx/model_quantized.onnx?download=true', bytes: 95_286_046, sha256: 'cd5040c147381580ed73258143dd8e0c28e800a09e74ee42ee2b3e8cb4d760a3' },
  async time({ voice, music, ...rest }, signal, onProgress) {
    const x = await mono(voice, LISTEN_RATE), y = music && { sound: await mono(music.file, LISTEN_RATE), late: music.late };
    return task<TimerDone>(new Worker(new URL('./timer.worker.ts', import.meta.url), { type: 'module' }), { voice: x, music: y, ...rest } satisfies TimerOrder, buffers(y ? [x, y.sound] : [x]), signal, onProgress);
  },
  async video({ show, audio, background, logo, preview, signal, onProgress }) {
    if (typeof OffscreenCanvas === 'undefined' || typeof VideoEncoder === 'undefined') throw new Final('This browser cannot make videos. Open the page in a current version of Chrome, Edge or Safari.');
    const t = show.design.type, ch = await decode(audio, 48_000);
    return task<VideoDone>(new Worker(new URL('./video.worker.ts', import.meta.url), { type: 'module' }), { show, ch, background, logo, preview, faces: faces(t.family, [t.weight, 400, 600]) }, buffers(ch), signal, onProgress);
  },
};
