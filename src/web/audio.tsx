import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Pause, Play, Volume2 } from 'lucide-react';
import type { moments } from '../shared/quality.ts';
import type { Line } from '../shared/types.ts';
import { clock, fileUrl } from './api.ts';

/** Drawn on canvas so long tracks stay light. Click or drag to seek; arrow keys move by five seconds. */
export function Waveform({ peaks, duration, time, onSeek, color = '#ffb454', height = 72, sections }: { peaks?: number[]; duration: number; time: number; onSeek?: (t: number) => void; color?: string; height?: number; sections?: { start: number; label: string }[] }) {
  const c = useRef<HTMLCanvasElement>(null), [w, setW] = useState(600); useEffect(() => { const o = new ResizeObserver(([e]) => setW(Math.max(60, e.contentRect.width))); o.observe(c.current!.parentElement!); return () => o.disconnect(); }, []);
  useEffect(() => {
    const el = c.current!, d = Math.min(2, devicePixelRatio), g = el.getContext('2d')!; el.width = w * d; el.height = height * d; g.scale(d, d); g.clearRect(0, 0, w, height); const n = Math.floor(w / 4), at = (time / duration) * n;
    for (let i = 0; i < n; i++) { const a = Math.floor((i / n) * (peaks?.length ?? 0)), b = Math.max(a + 1, Math.floor(((i + 1) / n) * (peaks?.length ?? 0))); let v = 0.04; for (let k = a; k < b && peaks; k++) v = Math.max(v, peaks[k]); const h = Math.max(2, v * (height - 6)); g.fillStyle = i < at ? color : '#4a4e56'; g.beginPath(); g.roundRect(i * 4, (height - h) / 2, 2.5, h, 1.2); g.fill(); }
  }, [peaks, w, height, time, duration, color]);
  const seek = (e: React.PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(); onSeek?.(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration); };
  return <div className="wave" role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)} aria-valuetext={clock(time)} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e); }} onPointerMove={(e) => e.buttons && seek(e)} onKeyDown={(e) => { if (e.key === 'ArrowRight') onSeek?.(Math.min(duration, time + 5)); if (e.key === 'ArrowLeft') onSeek?.(Math.max(0, time - 5)); }}><canvas ref={c} style={{ width: '100%', height }} />{sections?.map((s, i) => <span key={i} className="wave-mark" style={{ left: `${(s.start / duration) * 100}%` }}>{s.label}</span>)}</div>;
}
/** What the video of a version plays: a re-produced one keeps its original singer, unless the user wants the music alone. Every other is music only. */
export const soundOf = (c: any, sound: 'singer' | 'music' = 'singer'): string => (c.mixed_asset_id && sound === 'singer' ? c.sung_asset_id : c.mp3_asset_id);
/** One audio element plus its state. `time` updates every frame while playing. */
export function useAudio(src: string | null): { ref: RefObject<HTMLAudioElement | null>; el: React.ReactElement | null; time: number; playing: boolean; toggle: () => void; seek: (t: number) => void; rate: number; setRate: (r: number) => void; volume: number; setVolume: (v: number) => void; duration: number } {
  const ref = useRef<HTMLAudioElement>(null), [time, setTime] = useState(0), [playing, setPlaying] = useState(false), [rate, setR] = useState(1), [volume, setV] = useState(1), [duration, setD] = useState(0);
  useEffect(() => { if (!playing) return; let id = 0; const f = () => { if (ref.current) setTime(ref.current.currentTime); id = requestAnimationFrame(f); }; f(); return () => cancelAnimationFrame(id); }, [playing]);
  useEffect(() => { setTime(0); setPlaying(false); }, [src]);
  const toggle = useCallback(() => { const a = ref.current; if (!a) return; if (a.paused) { document.querySelectorAll('audio').forEach((x) => x !== a && x.pause()); void a.play().catch(() => {}); } else a.pause(); }, []), seek = useCallback((t: number) => { if (ref.current) { ref.current.currentTime = t; setTime(t); } }, []);
  const el = src ? <audio ref={ref} src={src} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onLoadedMetadata={(e) => { setD(e.currentTarget.duration); e.currentTarget.playbackRate = rate; e.currentTarget.volume = volume; }} onSeeked={(e) => setTime(e.currentTarget.currentTime)} /> : null;
  return { ref, el, time, playing, toggle, seek, rate, duration, volume, setRate: (r) => { setR(r); if (ref.current) { ref.current.preservesPitch = true; ref.current.playbackRate = r; } }, setVolume: (v) => { setV(v); if (ref.current) ref.current.volume = v; } };
}
export const PlayButton = ({ playing, onClick, small }: { playing: boolean; onClick: () => void; small?: boolean }) => <button type="button" className={`play ${small ? 'small' : ''}`} onClick={onClick} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause size={small ? 14 : 20} fill="currentColor" /> : <Play size={small ? 14 : 20} fill="currentColor" />}</button>;
export function Player({ src, peaks, duration, color, label, children, sections, lines }: { src: string; peaks?: number[]; duration: number; color?: string; label?: string; children?: React.ReactNode; sections?: { start: number; label: string }[]; /** The words in time: the line that is being sung is shown. */ lines?: Line[] }) {
  const a = useAudio(src), now = lines?.findLast((l) => l.start !== null && l.start <= a.time), line = now ?? lines?.[0]; return <div className="player">{a.el}<div className="player-top"><PlayButton playing={a.playing} onClick={a.toggle} /><div className="player-wave">{label && <span className="player-label">{label}</span>}<Waveform peaks={peaks} duration={duration} time={a.time} onSeek={a.seek} color={color} sections={sections} /></div></div>{line && <p className={`sung-now ${now && !now.cue ? '' : 'dim'}`}>{line.text}</p>}<div className="player-foot"><span className="mono">{clock(a.time)} / {clock(duration)}</span><Controls a={a} />{children}</div></div>;
}
export const Controls = ({ a }: { a: ReturnType<typeof useAudio> }) => <><label className="speed"><span className="sr">Speed</span><select value={a.rate} onChange={(e) => a.setRate(+e.target.value)}>{[0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5].map((r) => <option key={r} value={r}>{r}×</option>)}</select></label><label className="volume"><Volume2 size={15} /><span className="sr">Volume</span><input type="range" min={0} max={1} step={0.01} value={a.volume} onChange={(e) => a.setVolume(+e.target.value)} style={{ '--v': `${a.volume * 100}%` } as React.CSSProperties} /></label></>;
/** Lets one sound take the place of another without starting over. Call what it returns right before the change, with the second to go on from. `on` is what changes. */
export function useSwap(a: ReturnType<typeof useAudio>, on: unknown): (to: number) => void {
  const next = useRef<{ to: number; play: boolean } | null>(null);
  useEffect(() => { const n = next.current, el = a.ref.current; if (!n || !el) return; next.current = null; const go = () => { el.currentTime = n.to; a.seek(el.currentTime); if (n.play) void el.play().catch(() => {}); }; if (el.readyState > 0) go(); else el.addEventListener('loadedmetadata', go, { once: true }); }, [on]); // eslint-disable-line
  return (to) => { next.current = { to, play: a.playing }; };
}
export interface Track { id: string; label: string; peaks?: number[]; duration: number; color: string; /** How far into the song a second of it is, and back. Without this, the song is taken to run through it evenly. */ moments?: ReturnType<typeof moments> }
/** Switches between the original and the cover at the same point in the song. */
export function Compare({ tracks }: { tracks: Track[] }) {
  const [on, setOn] = useState(tracks.length - 1), i = Math.min(on, tracks.length - 1), t = tracks[i], a = useAudio(fileUrl(t.id)), swap = useSwap(a, i);
  const pick = (k: number) => { if (k === i) return; const x = tracks[k], share = t.moments?.share(a.time) ?? a.time / t.duration; swap(a.time ? (x.moments?.place(share) ?? share * x.duration) : 0); setOn(k); };
  return <div className="player">{a.el}<div className="ab" role="radiogroup" aria-label="Compare">{tracks.map((x, k) => <button type="button" key={x.id} role="radio" aria-checked={k === i} className={k === i ? 'on' : ''} style={{ '--c': x.color } as React.CSSProperties} onClick={() => pick(k)}>{x.label}</button>)}</div><div className="player-top"><PlayButton playing={a.playing} onClick={a.toggle} /><div className="player-wave"><Waveform peaks={t.peaks} duration={t.duration} time={a.time} onSeek={a.seek} color={t.color} /></div></div><div className="player-foot"><span className="mono">{clock(a.time)} / {clock(t.duration)}</span><Controls a={a} /></div></div>;
}
