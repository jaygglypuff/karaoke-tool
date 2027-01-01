/** Draws and encodes a karaoke video with the same renderer the server uses. */
import { ALL_FORMATS, AudioSample, AudioSampleSource, BlobSource, canEncodeAudio, canEncodeVideo, CanvasSink, CanvasSource, Input, Mp4OutputFormat, Output, Quality, StreamTarget, WebMOutputFormat } from 'mediabunny';
import { frameSize, timeline, type Design } from '../shared/design.ts';
import { KaraokeRenderer, type Show } from '../shared/karaoke.ts';
import { Final, Unreachable } from './engine.ts';

export interface Face { family: string; url: string; weight: string; range: string }
export interface VideoDone { file: Blob; mime: string; duration: number; thumbnail: Blob | null }
interface Order { show: Show; ch: Float32Array<ArrayBuffer>[]; background: Blob | null; logo: Blob | null; preview: boolean; faces: Face[] }
const RATE = 48_000, even = (n: number) => Math.max(2, Math.round(n / 2) * 2), make = (w: number, h: number) => new OffscreenCanvas(Math.max(1, w), Math.max(1, h)) as never;
const BITS = { '720p': 4_000_000, '1080p': 7_000_000, '4k': 24_000_000 };

/** A file that grows in pieces the browser can move out of memory. Long and 4K videos are hundreds of megabytes. */
class Pages {
  private list: (Uint8Array<ArrayBuffer> | Blob)[] = []; private size = 0; private static SIZE = 8 << 20;
  async write(at: number, data: Uint8Array<ArrayBuffer>) {
    for (let from = 0; from < data.length;) { const i = Math.floor((at + from) / Pages.SIZE), o = (at + from) % Pages.SIZE, n = Math.min(Pages.SIZE - o, data.length - from); while (this.list.length <= i) { const last = this.list.length - 1, p = this.list[last]; if (p instanceof Uint8Array) this.list[last] = new Blob([p]); this.list.push(new Uint8Array(Pages.SIZE)); }
      const p = this.list[i], part = data.subarray(from, from + n); if (p instanceof Uint8Array) p.set(part, o); else { const b = new Uint8Array(await p.arrayBuffer()); b.set(part, o); this.list[i] = new Blob([b]); } from += n; } this.size = Math.max(this.size, at + data.length);
  }
  blob = (type: string) => new Blob(this.list, { type }).slice(0, this.size, type);
}
/** The background clip, started again each time it ends. */
async function loop(file: Blob, w: number, h: number, begin: number, fps: number, frames: number) {
  const v = await new Input({ source: new BlobSource(file), formats: ALL_FORMATS }).getPrimaryVideoTrack(); if (!v || !(await v.canDecode())) throw new Final('This browser cannot play the background video. Choose another background.');
  const first = await v.getFirstTimestamp(), long = Math.max(0.04, (await v.computeDuration()) - first), sink = new CanvasSink(v, { width: w, height: h, fit: 'cover', poolSize: 3 }); function* times() { for (let i = 0; i < frames; i++) yield first + ((begin + i / fps) % long); }
  return { next: sink.canvasesAtTimestamps(times()), still: async () => (await sink.getCanvas(first + Math.min(2, long / 2)))?.canvas };
}
async function produce({ show, ch, background, logo, preview, faces }: Order, onProgress: (p: number) => void): Promise<VideoDone> {
  const fonts = (self as unknown as { fonts: FontFaceSet }).fonts; await Promise.all(faces.map((f) => { const x = new FontFace(f.family, `url("${f.url}")`, { weight: f.weight, unicodeRange: f.range }); fonts.add(x); return x.load(); })).catch(() => { throw new Unreachable(); });
  const d = show.design, full = frameSize(d.aspect, d.resolution), k = preview ? 480 / Math.min(...full) : 1, [w, h]: [number, number] = preview ? [even(full[0] * k), even(full[1] * k)] : full, tl = timeline(d, show.duration), sung = show.lines.find((l) => l.start !== null)?.start ?? 0;
  const begin = preview ? Math.max(0, tl.songStart + sung - 3) : 0, length = preview ? Math.min(25, tl.total - begin) : tl.total, frames = Math.round(length * d.fps), moving = background && d.background.kind === 'video' ? await loop(background, w, h, begin, d.fps, frames) : null;
  const media: { background?: any; logo?: any } = { background: background && !moving ? await createImageBitmap(background) : undefined, logo: logo ? await createImageBitmap(logo) : undefined };

  const bitrate = preview ? 1_200_000 : BITS[d.resolution], audioRate = preview ? 128_000 : 320_000, size = { width: w, height: h }, quality = new Quality({ bitrate }), h264 = await canEncodeVideo('avc', { ...size, quality }), vp9 = !h264 && (await canEncodeVideo('vp9', { ...size, quality }));
  if (!h264 && !vp9) throw new Final(`This browser cannot make a ${d.resolution} video. ${d.resolution === '720p' ? 'Open the page in a current version of Chrome, Edge or Safari.' : 'Choose a lower resolution, or open the page in Chrome or Edge on a computer.'}`);
  const sound = { codec: h264 ? ('aac' as const) : ('opus' as const), quality: new Quality({ bitrate: audioRate }) }; if (h264 && !(await canEncodeAudio('aac', { numberOfChannels: ch.length, sampleRate: RATE, quality: sound.quality }))) (await import('@mediabunny/aac-encoder').catch(() => { throw new Unreachable(); })).registerAacEncoder();
  const pages = new Pages(), mime = h264 ? 'video/mp4' : 'video/webm', out = new Output({ format: h264 ? new Mp4OutputFormat({ fastStart: 'reserve' }) : new WebMOutputFormat(), target: new StreamTarget(new WritableStream({ write: (c) => pages.write(c.position, c.data) }), { chunked: true, chunkSize: 4 << 20 }) });
  const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d', { alpha: false })!, video = new CanvasSource(canvas, { codec: h264 ? 'avc' : 'vp9', quality, keyFrameInterval: 2 }), audio = new AudioSampleSource(sound);
  out.addVideoTrack(video, { frameRate: d.fps, maximumPacketCount: frames + 10 }); out.addAudioTrack(audio, { maximumPacketCount: Math.ceil((length * RATE) / 1024) * 2 + 50 }); out.setMetadataTags({ title: show.title }); await out.start();

  const { audioIn, audioOut } = d.fades, total = Math.round(length * RATE), from = Math.round((begin - tl.songStart) * RATE), fade = (s: number) => Math.min(1, audioIn ? s / (audioIn * RATE) : 1, audioOut ? (show.duration * RATE - s) / (audioOut * RATE) : 1); let renderer: KaraokeRenderer | null = null, last = 0;
  for (let a = 0, f = 0; f < frames || a < total; ) { // a second of sound, then the pictures that go with it
    const n = Math.min(RATE, total - a); if (n > 0) { const data = new Float32Array(n * ch.length); for (let c = 0; c < ch.length; c++) for (let i = 0; i < n; i++) { const s = from + a + i; if (s >= 0 && s < ch[c].length) data[c * n + i] = ch[c][s] * Math.max(0, fade(s)); } const s = new AudioSample({ data, format: 'f32-planar', numberOfChannels: ch.length, sampleRate: RATE, timestamp: a / RATE }); await audio.add(s); s.close(); a += n; } if (a >= total) audio.close();
    for (const end = Math.min(frames, f + d.fps); f < end; f++) { if (!renderer || f % (d.fps * 15) === 0) renderer = new KaraokeRenderer(show, make, media, [w, h]); /* drops lines that are over */ if (moving) { const c = (await moving.next.next()).value; if (c) media.background = c.canvas; } renderer.draw(ctx as never, begin + f / d.fps); await video.add(f / d.fps, 1 / d.fps); }
    if (Date.now() - last > 400) { last = Date.now(); onProgress((0.97 * f) / frames); }
  }
  video.close(); await out.finalize(); const file = pages.blob(mime);

  const check = new Input({ source: new BlobSource(file), formats: ALL_FORMATS }), v = await check.getPrimaryVideoTrack(), a = await check.getPrimaryAudioTrack(), duration = v && a ? await check.computeDuration() : 0; check.dispose(); // look at the finished file, not just at whether the encoder complained
  if (Math.abs(duration - length) > 0.5) throw new Error(`The finished video is ${duration.toFixed(1)} s long but should be ${length.toFixed(1)} s`);
  return { file, mime, duration, thumbnail: preview ? null : await thumbnail(show, media, moving && (await moving.still())) };
}
/** A 720p still with the song title. */
async function thumbnail(show: Show, media: { background?: unknown; logo?: unknown }, still: unknown): Promise<Blob> {
  const [w, h] = frameSize(show.design.aspect, '720p'), bg = still ?? media.background, design: Design = { ...show.design, background: { ...show.design.background, kind: bg ? 'image' : show.design.background.kind }, intro: { ...show.design.intro, mode: 'card', seconds: 6 }, fades: { audioIn: 0, audioOut: 0, videoIn: 0, videoOut: 0 }, progressBar: false };
  const c = new OffscreenCanvas(w, h); new KaraokeRenderer({ ...show, design, lines: [] }, make, { ...media, background: bg } as never, [w, h]).draw(c.getContext('2d') as never, 3); return c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}
self.postMessage({ here: true });
self.onmessage = async (e: MessageEvent<Order>) => { try { self.postMessage({ done: await produce(e.data, (progress) => self.postMessage({ progress })) }); } catch (x) { self.postMessage({ error: (x as Error)?.message || 'The video could not be made.', final: x instanceof Final, lost: x instanceof Unreachable }); } };
