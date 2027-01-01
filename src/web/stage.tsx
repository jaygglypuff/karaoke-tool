/** The live video preview. It uses the same renderer as the exported MP4. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { frameSize, timeline, type Design } from '../shared/design.ts';
import { KaraokeRenderer, type Media, type Show } from '../shared/karaoke.ts';
import { fileUrl } from './api.ts';

/** A screen that is not part of the singing, shown while its settings are being changed. */
export type Look = 'title' | 'end' | null;
const STILL = { audioIn: 0, audioOut: 0, videoIn: 0, videoOut: 0 };
/** The moment of a video at which that screen can be seen in full. */
export const momentOf = (look: Look, d: Design, duration: number) => (look === 'title' && d.intro.mode !== 'none' ? Math.min(0.8, d.intro.seconds / 2) : look === 'end' && d.outro.enabled ? timeline(d, duration).songEnd + Math.min(1, d.outro.seconds / 2) : null);
export const unfaded = (d: Design): Design => ({ ...d, fades: STILL });
const make = (w: number, h: number) => Object.assign(document.createElement('canvas'), { width: w, height: h });
/** Fetches the letters a picture needs, in the normal weight, the semi-bold one and its own. Null if they are all there. */
export function letters(family: string, weight: number, text: string) {
  const all = [...new Set(`Aa${text}`)].join(''), need = [...new Set([400, 600, weight])].map((w) => `${w} 40px "${family}"`).filter((f) => !document.fonts.check(f, all)); return need.length ? Promise.allSettled(need.map((f) => document.fonts.load(f, all))) : null;
}
const image = (id: string) => new Promise<HTMLImageElement | null>((r) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = fileUrl(id); });
export const sampleLines = (() => { const t = ['Every light is coming on', 'Hold the note and let it go', 'Sing it back to me']; return t.map((text, i) => { const w = text.split(' '), s = i * 2.6 + 0.6, d = 2.2 / w.length; return { id: `s${i}`, text, start: s, end: s + 2.2, words: w.map((x, k) => ({ text: x, start: s + k * d, end: s + (k + 1) * d })), origin: 'manual' as const, confidence: 1 }; }); })();
export function Stage({ show, time, playing = true, width = 960 }: { show: Show; time: () => number; playing?: boolean; width?: number }) {
  const c = useRef<HTMLCanvasElement>(null), d = show.design, [media, setMedia] = useState<Media>({}), [fonts, setFonts] = useState(0), tick = useRef(time); tick.current = time;
  const isMedia = d.background.kind === 'image' || d.background.kind === 'video', bg = isMedia ? d.background.assetId : null, logo = d.brand.logoAssetId;
  useEffect(() => { let on = true, video: HTMLVideoElement | null = null; (async () => { const m: Media = {}; if (bg && d.background.kind === 'video') { video = Object.assign(document.createElement('video'), { src: fileUrl(bg), muted: true, loop: true, playsInline: true }); m.background = video; await video.play().catch(() => {}); } else if (bg) m.background = await image(bg); if (logo) m.logo = await image(logo); if (on) setMedia(m); else video?.pause(); })(); return () => { on = false; video?.pause(); }; }, [bg, logo, d.background.kind]);
  const text = [show.title, show.artist, show.credit, d.intro.title, d.intro.subtitle, d.intro.small, d.outro.text, d.outro.small, d.brand.text, ...show.lines.flatMap((l) => [l.text, l.section])].join('');
  useEffect(() => { let on = true; void letters(d.type.family, d.type.weight, text)?.then(() => on && setFonts((n) => n + 1)); return () => { on = false; }; }, [d.type.family, d.type.weight, text]);
  const size = useMemo<[number, number]>(() => { const [w, h] = frameSize(d.aspect, '1080p'), k = width / Math.max(w, h); return [Math.round(w * k), Math.round(h * k)]; }, [d.aspect, width]);
  const key = JSON.stringify(d), r = useMemo(() => new KaraokeRenderer(show, make, media, size), [key, show.lines, show.title, show.artist, show.credit, show.energy, media, size, fonts]); // eslint-disable-line
  useEffect(() => { const g = c.current!.getContext('2d')!; let id = 0, last = NaN; const f = () => { const t = tick.current(); if (t !== last || d.background.kind === 'video') { last = t; r.draw(g, Math.max(0, Math.min(r.total - 0.01, t))); } id = requestAnimationFrame(f); }; f(); return () => cancelAnimationFrame(id); }, [r, playing]); // eslint-disable-line
  return <canvas ref={c} width={size[0]} height={size[1]} className="stage" style={{ aspectRatio: `${size[0]} / ${size[1]}` }} role="img" aria-label="Video preview" />;
}
/** A looping sample, for template cards. */
export function Sample({ design, title = 'Your Song', artist = 'Your Artist', still, play, look = null, width = 480 }: { design: Design; look?: Look; title?: string; artist?: string; still?: boolean; /** Runs without being pointed at. */ play?: boolean; width?: number }) {
  const t0 = useRef(performance.now()), [hover, setHover] = useState(false), show = useMemo<Show>(() => ({ design: look ? unfaded(design) : { ...unfaded(design), intro: { ...design.intro, mode: 'none' }, outro: { ...design.outro, enabled: false } }, lines: sampleLines, duration: 9, title, artist, credit: 'Written by Your Songwriter', energy: [0.3, 0.6, 0.9, 0.5], chords: [{ start: 0, end: 3, chord: 'C' }, { start: 3, end: 6, chord: 'Am' }, { start: 6, end: 9, chord: 'F' }], beats: Array.from({ length: 18 }, (_, i) => i / 2) }), [design, title, artist, !look]); // eslint-disable-line
  return <span className="sample" onPointerEnter={() => { t0.current = performance.now() - 1700; setHover(true); }} onPointerLeave={(e) => e.pointerType === 'mouse' && setHover(false)}><Stage show={show} width={width} time={() => momentOf(look, design, 9) ?? (still || !(hover || play) ? 1.7 : ((performance.now() - t0.current) / 1000) % 9)} /></span>;
}
