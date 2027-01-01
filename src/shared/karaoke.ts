/** Draws one frame of a karaoke video on any Canvas 2D context. The browser preview and the exported MP4 both use this file. */
import { frameSize, timeline, type Design, type SceneName } from './design.ts';
import type { Line } from './types.ts';
import { needsSpaces, splitWords } from './lyrics.ts';

type Ctx = CanvasRenderingContext2D;
export interface Surface { width: number; height: number; getContext(k: '2d'): any }
export type MakeCanvas = (w: number, h: number) => Surface;
export interface Show { design: Design; lines: Line[]; duration: number; title: string; artist: string; /** Who wrote the song, for the small line on the title screen. */ credit?: string; energy: number[]; chords: { start: number; end: number; chord: string }[]; beats: number[] }
export interface Media { background?: any; logo?: any }
/** When the singing starts. */
export const firstSung = (lines: Line[]) => lines.find((l) => l.start !== null && !l.cue)?.start ?? 0;

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const ease = (x: number) => { x = clamp(x); return x * x * (3 - 2 * x); };
const TAU = Math.PI * 2;
function seeded(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }
function rgb(hex: string): [number, number, number] { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
export const rgba = (hex: string, a: number) => `rgba(${rgb(hex).join(',')},${clamp(a).toFixed(3)})`;
export const mix = (a: string, b: string, t: number) => { const x = rgb(a), y = rgb(b); return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`; };

interface Page { lines: Line[]; from: number; until: number; /** Seconds to appear and to leave. */ fadeIn: number; fadeOut: number; gapBefore: number }
/** Groups lines into screens. A long pause always starts a new one, and a marker has one to itself. A screen leaves after its last word, never during it, and the shorter the pause the quicker the change. */
export function paginate(lines: Line[], per: number, lead: number): Page[] {
  const timed = lines.filter((l) => l.start !== null && l.end !== null).sort((a, b) => a.start! - b.start!), groups: Line[][] = [];
  for (const l of timed) { const g = groups.at(-1); if (g && !l.cue && !g[0].cue && g.length < per && l.start! - g.at(-1)!.end! < 6 && (g.length < 2 || l.section === g[0].section || per > 3)) g.push(l); else groups.push([l]); }
  const begin = (i: number) => { const g = groups[i]; return !g ? Infinity : g[0].cue ? Math.max(g[0].start!, Math.min((groups[i - 1]?.at(-1)!.end ?? -1) + 0.9, g[0].end! - 0.5)) : g[0].start!; }, pages: Page[] = []; let sung = 0; // a marker waits until the last words have gone
  groups.forEach((g, i) => {
    const last = g.at(-1)!, end = last.end!, start = begin(i), next = begin(i + 1), cue = !!g[0].cue, after = cue && !groups[i + 1]?.[0].cue ? next - lead : next, before = pages.at(-1)?.until ?? 0;
    if (cue) { const from = Math.max(start, before), until = Math.max(from + 0.3, Math.min(end, after)); pages.push({ lines: g, from, until, fadeIn: Math.min(0.5, (until - from) / 3), fadeOut: Math.min(0.4, (until - from) / 3), gapBefore: 0 }); return; }
    const fadeOut = Math.min(0.3, Math.max(0.08, (next - end) * 0.4)), from = Math.max(start - lead, before);
    pages.push({ lines: g, from, until: Math.min(end + 0.8, Math.max(next - lead, Math.min(end + fadeOut, Math.max(next, last.start! + 0.2)))), fadeIn: Math.min(0.4, Math.max(0.1, start - from)), fadeOut, gapBefore: start - sung }); sung = end;
  });
  return pages;
}

export class KaraokeRenderer {
  readonly w: number; readonly h: number;
  private u: number; private pages: Page[]; private titleEnd: number; private starts = new Set<Page>(); private cache = new Map<string, Plate>(); private scene: Scene; private tl: ReturnType<typeof timeline>;
  constructor(private show: Show, private make: MakeCanvas, private media: Media = {}, size?: [number, number]) {
    [this.w, this.h] = size ?? frameSize(show.design.aspect, show.design.resolution);
    this.u = Math.min(this.w, this.h) / 1080;
    const d = show.design, first = show.lines.find((l) => !l.cue && l.start !== null)?.start ?? 99, over = d.intro.mode === 'overlay'; this.tl = timeline(d, show.duration);
    this.titleEnd = d.intro.mode === 'none' ? 0 : over ? Math.min(d.intro.seconds, Math.max(1.5, first - d.lead)) : d.intro.seconds; const from = over ? this.titleEnd : 0; // a marker at the very start waits for the title to go
    this.pages = paginate(show.lines.flatMap((l) => (!l.cue || l.start === null ? [l] : d.parts === 'none' || l.end! - Math.max(from, l.start) < (from > l.start ? 1.5 : 0) ? [] : [{ ...l, start: Math.max(from, l.start) }])), d.layout === 'scroll' ? 1 : d.lines, d.lead);
    if (d.parts === 'all') { let part: string | undefined; for (const p of this.pages) { if (p.lines[0].cue) continue; if (p.lines[0].section && p.lines[0].section !== part) this.starts.add(p); part = p.lines[0].section; } }
    const b = show.design.background;
    this.scene = (b.kind === 'scene' ? SCENES[b.scene] : SCENES.none)({ w: this.w, h: this.h, u: this.u, c: b.colors, make, show });
  }
  get total() { return this.tl.total; }

  /** `t` is video time in seconds. With `overlayOnly` the background is left transparent for FFmpeg to fill in. */
  draw(ctx: Ctx, t: number, overlayOnly = false) {
    const { design: d } = this.show, { w, h } = this, s = t - this.tl.songStart;
    ctx.save(); ctx.globalAlpha = 1; ctx.clearRect(0, 0, w, h);
    if (!overlayOnly) this.background(ctx, t, s);
    if (d.background.dim > 0) { ctx.fillStyle = `rgba(0,0,0,${d.background.dim})`; ctx.fillRect(0, 0, w, h); }
    if (t < this.titleEnd) this.card(ctx, Math.min(ease(t / 0.8), ease((this.titleEnd - t) / 0.7)), { ...d.intro, title: d.intro.title ?? this.show.title, subtitle: d.intro.subtitle ?? this.show.artist, small: d.intro.small ?? this.show.credit ?? '' });
    if (s >= 0 && s <= this.show.duration) (d.layout === 'scroll' ? this.scroll : this.page).call(this, ctx, s);
    if (d.outro.enabled && t > this.tl.songEnd) this.card(ctx, ease((t - this.tl.songEnd) / 0.7), { ...d.intro, title: d.outro.text, subtitle: '', small: d.outro.small, size: 112, y: 0.5 });
    this.brand(ctx);
    if (d.progressBar && s >= 0) { ctx.fillStyle = rgba(d.type.color, 0.18); ctx.fillRect(0, h - 6 * this.u, w, 6 * this.u); ctx.fillStyle = d.type.sungColor; ctx.fillRect(0, h - 6 * this.u, w * clamp(s / this.show.duration), 6 * this.u); }
    const dark = Math.max(d.fades.videoIn ? 1 - t / d.fades.videoIn : 0, d.fades.videoOut ? 1 - (this.total - t) / d.fades.videoOut : 0);
    if (dark > 0) { ctx.fillStyle = `rgba(0,0,0,${clamp(dark)})`; ctx.fillRect(0, 0, w, h); }
    ctx.restore();
  }

  private background(ctx: Ctx, t: number, s: number) {
    const { background: b } = this.show.design, { w, h } = this, img = this.media.background;
    ctx.fillStyle = b.colors[0]; ctx.fillRect(0, 0, w, h);
    if ((b.kind === 'image' || b.kind === 'video') && img) {
      const iw = img.videoWidth || img.width, ih = img.videoHeight || img.height; if (!iw) return;
      const z = b.kind === 'image' ? 1 + 0.06 * b.motion * (0.5 - 0.5 * Math.cos(t / 18)) : 1, k = Math.max(w / iw, h / ih) * z;
      ctx.drawImage(img, (w - iw * k) / 2, (h - ih * k) / 2, iw * k, ih * k); return;
    }
    if (b.kind === 'gradient') { const g = ctx.createLinearGradient(0, 0, w * 0.3, h); b.colors.forEach((c, i) => g.addColorStop(i / 2, c)); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); return; }
    if (b.kind === 'color') return;
    const e = this.show.energy, x = clamp(s / this.show.duration) * (e.length - 1), i = Math.floor(x), level = e.length ? e[i] + ((e[i + 1] ?? e[i]) - e[i]) * (x - i) : 0.5;
    this.scene(ctx, t * b.motion, level, s);
  }

  private font(px: number, weight: number = this.show.design.type.weight) { return `${weight} ${px}px "${this.show.design.type.family}", "Noto Sans CJK SC", "Noto Sans", sans-serif`; }
  /** Pre-draws a line in both colours so each frame only copies pixels. */
  private plate(ctx: Ctx, l: Line, sizeMul = 1): Plate {
    const key = `${l.id}:${sizeMul}`, hit = this.cache.get(key); if (hit) return hit;
    const ty = this.show.design.type, up = (x: string) => (ty.uppercase ? x.toUpperCase() : x), max = this.w * 0.88, spaced = needsSpaces(l.text);
    const words = (l.words.length ? l.words : splitWords(l.text).map((x) => ({ text: x, start: l.start!, end: l.end! })));
    const portrait = this.h > this.w ? 1.1 : 1; let px = ty.size * this.u * sizeMul * portrait;
    ctx.font = this.font(px); const whole = ctx.measureText(up(words.map((x) => x.text).join(spaced ? ' ' : ''))).width;
    if (whole > max) px *= Math.max(this.h > this.w ? 0.95 : 0.78, max / whole);
    ctx.font = this.font(px);
    const gap = spaced ? ctx.measureText(' ').width : 0, rows: { x: number; w: number; i: number }[][] = [[]]; let x = 0;
    words.forEach((wd, i) => { const ww = ctx.measureText(up(wd.text)).width; if (x + ww > max && rows.at(-1)!.length) { rows.push([]); x = 0; } rows.at(-1)!.push({ x, w: ww, i }); x += ww + gap; });
    const rowH = px * 1.22, pad = px * 0.45 + 30 * this.u * ty.shadow, width = Math.ceil(max + pad * 2), height = Math.ceil(rows.length * rowH + pad * 2);
    const boxes: Plate['boxes'] = [], widths = rows.map((r) => r.at(-1)!.x + r.at(-1)!.w);
    rows.forEach((r, ri) => { const off = ty.align === 'center' ? (max - widths[ri]) / 2 : ty.align === 'right' ? max - widths[ri] : 0; r.forEach((b) => { boxes[b.i] = { x: pad + off + b.x, y: pad + ri * rowH, w: b.w, h: rowH, start: words[b.i].start, end: words[b.i].end }; }); });
    const paint = (color: string) => {
      const c = this.make(width, height), g = c.getContext('2d') as Ctx; g.font = this.font(px); g.textBaseline = 'middle'; g.lineJoin = 'round';
      const each = (f: (text: string, x: number, y: number) => void) => words.forEach((wd, i) => f(up(wd.text), boxes[i].x, boxes[i].y + rowH / 2));
      if (ty.shadow) { g.shadowColor = `rgba(0,0,0,${clamp(ty.shadow)})`; g.shadowBlur = 22 * this.u * ty.shadow; g.shadowOffsetY = 3 * this.u; }
      if (ty.outline) { g.strokeStyle = ty.outlineColor; g.lineWidth = ty.outline * 2 * this.u; each((a, b, y) => g.strokeText(a, b, y)); g.shadowColor = 'transparent'; }
      g.fillStyle = color; each((a, b, y) => g.fillText(a, b, y)); return c;
    };
    const p: Plate = { base: paint(ty.color), sung: paint(ty.sungColor), boxes, width, height, pad, inner: height - pad * 2, rtl: /[\u0590-\u08ff]/.test(l.text) };
    this.cache.set(key, p); if (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value!);
    return p;
  }
  private put(ctx: Ctx, l: Line, top: number, s: number, alpha: number, sizeMul = 1): number {
    const p = this.plate(ctx, l, sizeMul), x = (this.w - p.width) / 2, y = top - p.pad, mode = this.show.design.highlight;
    if (alpha <= 0.003) return p.inner;
    ctx.globalAlpha = clamp(alpha); ctx.drawImage(p.base as any, x, y);
    if (s >= l.start!) {
      if (mode === 'line') ctx.drawImage(p.sung as any, x, y);
      else for (const b of p.boxes) {
        const k = clamp((s - b.start) / Math.max(0.05, b.end - b.start)); if (s < b.start) continue;
        const grow = b.h * 0.12, ww = (b.w + grow * 2) * (mode === 'sweep' ? k : 1), sx = b.x - grow + (p.rtl && mode === 'sweep' ? b.w + grow * 2 - ww : 0);
        if (mode === 'word') ctx.globalAlpha = clamp(alpha * ease((s - b.start) / 0.12));
        if (ww >= 1) ctx.drawImage(p.sung as any, sx, b.y - grow, ww, b.h + grow * 2, x + sx, y + b.y - grow, ww, b.h + grow * 2);
      }
    }
    ctx.globalAlpha = 1; return p.inner;
  }
  private page(ctx: Ctx, s: number) {
    const d = this.show.design, i = this.pages.findIndex((p) => s >= p.from && s < p.until); if (i < 0) return;
    const p = this.pages[i]; if (p.lines[0].cue) { const a = d.transition === 'none' ? 1 : Math.min(ease((s - p.from) / p.fadeIn), ease((p.until - s) / p.fadeOut)), half = this.markHeight() / 2; this.mark(ctx, p.lines[0], clamp(d.type.y * this.h, half + this.h * 0.04, this.h * 0.96 - half) - half, s, a); return; }
    const lead = d.type.lineSpacing - 1.22, gap = d.type.size * this.u * lead, hs = p.lines.map((l) => this.plate(ctx, l).inner), total = hs.reduce((a, b) => a + b, 0) + gap * (hs.length - 1);
    const fade = d.transition === 'none' ? 1 : Math.min(ease((s - p.from) / p.fadeIn), ease((p.until - s) / p.fadeOut)), rise = d.transition === 'rise' ? (1 - ease((s - p.from) / (p.fadeIn * 1.5))) * 26 * this.u : 0;
    let y = clamp(d.type.y * this.h - total / 2, this.h * 0.04, Math.max(this.h * 0.04, this.h * 0.96 - total)) + rise;
    if (d.countdown && p.gapBefore > 5) this.dots(ctx, p.lines[0].start! - s, y - 46 * this.u, fade);
    if (this.starts.has(p)) this.partName(ctx, p.lines[0].section!, y - (d.countdown && p.gapBefore > 5 ? 96 : 40) * this.u, fade);
    p.lines.forEach((l, k) => { const past = l.end! < s && p.lines.length > 1; this.put(ctx, l, y, s, fade * (past ? 0.55 : 1)); y += hs[k] + gap; });
  }
  private markSize() { return this.show.design.type.size * this.u * 0.62 * (this.h > this.w ? 1.1 : 1); }
  private markHeight() { return this.markSize() * 2.1; }
  /** A break: its name, and a bar that fills until the singing goes on. */
  private mark(ctx: Ctx, l: Line, top: number, s: number, alpha: number): number {
    const ty = this.show.design.type, text = ty.uppercase ? l.text.toUpperCase() : l.text, { w, u } = this, px = this.markSize(), high = this.markHeight(); if (alpha <= 0.003) return high;
    const wide = Math.min(w * 0.3, 560 * u), thick = Math.max(2, 6 * u), y = top + px * 1.65, k = clamp((s - l.start!) / Math.max(0.1, l.end! - l.start!)), bar = (len: number) => { ctx.beginPath(); ctx.roundRect((w - wide) / 2, y, len, thick, thick / 2); ctx.fill(); };
    ctx.save(); ctx.globalAlpha = clamp(alpha); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; this.fit(ctx, text, px, w * 0.8, ty.weight);
    if (ty.outline) { ctx.strokeStyle = ty.outlineColor; ctx.lineJoin = 'round'; ctx.lineWidth = ty.outline * 1.4 * u; ctx.strokeText(text, w / 2, top + px * 0.65); } else if (ty.shadow) { ctx.shadowColor = `rgba(0,0,0,${clamp(ty.shadow)})`; ctx.shadowBlur = 18 * u * ty.shadow; }
    ctx.fillStyle = ty.color; ctx.fillText(text, w / 2, top + px * 0.65); ctx.fillStyle = rgba(ty.color, 0.28); bar(wide); if (k > 0) { ctx.fillStyle = ty.sungColor; bar(Math.max(thick, wide * k)); } ctx.restore(); return high;
  }
  private partName(ctx: Ctx, name: string, y: number, alpha: number) {
    const ty = this.show.design.type; ctx.save(); ctx.globalAlpha = clamp(alpha * 0.8); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; this.fit(ctx, name, ty.size * this.u * 0.4, this.w * 0.8, 600); if (ty.shadow) { ctx.shadowColor = `rgba(0,0,0,${clamp(ty.shadow)})`; ctx.shadowBlur = 12 * this.u; } ctx.fillStyle = ty.sungColor; ctx.fillText(name, this.w / 2, y); ctx.restore();
  }
  /** Sets the font so that the text is at most `max` wide, and returns the size used. */
  private fit(ctx: Ctx, text: string, px: number, max: number, weight = this.show.design.type.weight): number { ctx.font = this.font(px, weight); const m = ctx.measureText(text).width; if (m > max) { px *= max / m; ctx.font = this.font(px, weight); } return px; }
  private tall(ctx: Ctx, l: Line) { return l.cue ? this.markHeight() : this.plate(ctx, l).inner; }
  private lay(ctx: Ctx, l: Line, top: number, s: number, alpha: number) { return l.cue ? this.mark(ctx, l, top, s, alpha) : this.put(ctx, l, top, s, alpha); }
  private scroll(ctx: Ctx, s: number) {
    const d = this.show.design, all = this.pages.flatMap((p) => p.lines); if (!all.length) return;
    let cur = all.findIndex((l) => s < l.end! + 0.1); if (cur < 0) cur = all.length - 1;
    const gap = d.type.size * this.u * (d.type.lineSpacing - 1) + 8 * this.u, prev = all[cur - 1], k = prev ? ease((s - prev.end! - 0.1) / 0.45) : 1;
    if (s < all[0].start! - 4 || s > all.at(-1)!.end! + 1.5) return;
    const hc = this.tall(ctx, all[cur]), shift = prev ? (1 - k) * (this.tall(ctx, prev) + gap) : 0; let y = d.type.y * this.h - hc / 2 + shift;
    if (d.countdown && all[cur].start! - (prev?.end ?? 0) > 5) this.dots(ctx, all[cur].start! - s, y - 46 * this.u, 1);
    if (prev) this.lay(ctx, prev, y - this.tall(ctx, prev) - gap, s, 0.3 * (1 - 0.3 * k));
    for (let i = cur; i < Math.min(all.length, cur + d.lines); i++) y += this.lay(ctx, all[i], y, s, i === cur ? 1 : 0.45 - (i - cur) * 0.1) + gap;
  }
  private dots(ctx: Ctx, left: number, y: number, alpha: number) {
    if (left > 3.2 || left < 0) return;
    for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(this.w / 2 + (i - 1) * 40 * this.u, y, 10 * this.u, 0, TAU); ctx.globalAlpha = alpha * (left > 2 - i ? 0.95 : 0.2); ctx.fillStyle = left > 2 - i ? this.show.design.type.sungColor : this.show.design.type.color; ctx.fill(); }
    ctx.globalAlpha = 1;
  }
  /** A screen of text in the middle: a title on one or two lines, a second line, and small lines under it. */
  private card(ctx: Ctx, alpha: number, c: { title: string; subtitle: string; small: string; size: number; y: number; color: string | null; subtitleColor: string | null }) {
    const ty = this.show.design.type, { w, h, u } = this, lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean), wide = (t: string, px: number, weight: number) => { ctx.font = this.font(px, weight); return ctx.measureText(t).width; };
    const shrink = (rows: string[], px: number, max: number, weight: number) => px * Math.min(1, max / Math.max(1, ...rows.map((r) => wide(r, px, weight)))); ctx.save();
    let title = lines(c.title), px = shrink(title, c.size * u, w * 0.86, ty.weight); if (title.length === 1 && px < c.size * u * 0.75) { const ws = title[0].split(' '), two = ws.slice(1).map((_, i) => [ws.slice(0, i + 1).join(' '), ws.slice(i + 1).join(' ')]).map((rows) => ({ rows, px: shrink(rows, c.size * u, w * 0.86, ty.weight) })).sort((x, y) => y.px - x.px)[0]; if (two && two.px > px * 1.15) { title = two.rows; px = two.px; } }
    const sub = lines(c.subtitle), small = lines(c.small).slice(0, 5), k = Math.max(px, c.size * u * 0.6), p2 = shrink(sub, 0.41 * k, w * 0.8, 400), p3 = shrink(small, 0.25 * k, w * 0.8, 400);
    const rows = [...title.map((text) => ({ text, px, tall: px * 1.12, gap: 0, weight: ty.weight as number, color: c.color ?? ty.color, a: 1 })), ...sub.map((text, i) => ({ text, px: p2, tall: p2 * 1.2, gap: !i && title.length ? 0.17 * k : 0, weight: 400, color: c.subtitleColor ?? ty.sungColor, a: 1 })), ...small.map((text, i) => ({ text, px: p3, tall: p3 * 1.45, gap: !i && title.length + sub.length ? 0.26 * k : 0, weight: 400, color: c.color ?? ty.color, a: 0.82 }))];
    const all = rows.reduce((s, r) => s + r.tall + r.gap, 0); let y = clamp(c.y * h - all / 2, h * 0.04, Math.max(h * 0.04, h * 0.96 - all)); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 24 * u;
    for (const r of rows) { y += r.gap; ctx.font = this.font(r.px, r.weight); ctx.globalAlpha = clamp(alpha * r.a); ctx.fillStyle = r.color; ctx.fillText(r.text, w / 2, y + r.tall / 2); y += r.tall; }
    ctx.restore();
  }
  private brand(ctx: Ctx) {
    const b = this.show.design.brand, { w, h, u } = this, m = 44 * u, right = b.corner.endsWith('r'), low = b.corner.startsWith('b'); let x = right ? w - m : m; ctx.save(); ctx.globalAlpha = 0.8;
    if (this.media.logo?.width) { const l = this.media.logo, lh = 64 * u, lw = Math.min((l.width / l.height) * lh, w * 0.25); ctx.drawImage(l, right ? x - lw : x, low ? h - m - lh : m, lw, lh); x += (right ? -1 : 1) * (lw + 18 * u); }
    if (b.text) { ctx.font = this.font(28 * u, 600); ctx.textAlign = right ? 'right' : 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = this.show.design.type.color; ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 8 * u; ctx.fillText(b.text, x, low ? h - m - 32 * u : m + 32 * u); }
    ctx.restore();
  }
}
interface Plate { base: Surface; sung: Surface; boxes: { x: number; y: number; w: number; h: number; start: number; end: number }[]; width: number; height: number; pad: number; inner: number; rtl: boolean }

// ---------- backgrounds: pure functions of time, so separately rendered segments join without a seam ----------
interface Env { w: number; h: number; u: number; c: [string, string, string]; make: MakeCanvas; show: Show }
type Scene = (ctx: Ctx, t: number, level: number, song: number) => void;
const still = (e: Env, f: (g: Ctx) => void): Surface => { const c = e.make(e.w, e.h); f(c.getContext('2d')); return c; };
const wash = (g: Ctx, e: Env, stops: [number, string][]) => { const l = g.createLinearGradient(0, 0, 0, e.h); stops.forEach(([p, c]) => l.addColorStop(p, c)); g.fillStyle = l; g.fillRect(0, 0, e.w, e.h); };
const sprite = (e: Env, r: number, color: string, hard = 0): Surface => { const c = e.make(Math.ceil(r * 2), Math.ceil(r * 2)), g = c.getContext('2d') as Ctx, l = g.createRadialGradient(r, r, 0, r, r, r); l.addColorStop(0, rgba(color, 1)); if (hard) { l.addColorStop(hard, rgba(color, 0.8)); } l.addColorStop(1, rgba(color, 0)); g.fillStyle = l; g.fillRect(0, 0, r * 2, r * 2); return c; };
const vignette = (g: Ctx, e: Env, a: number) => { const r = Math.hypot(e.w, e.h) / 2, l = g.createRadialGradient(e.w / 2, e.h / 2, r * 0.45, e.w / 2, e.h / 2, r); l.addColorStop(0, 'rgba(0,0,0,0)'); l.addColorStop(1, `rgba(0,0,0,${a})`); g.fillStyle = l; g.fillRect(0, 0, e.w, e.h); };

export const SCENES: Record<SceneName, (e: Env) => Scene> = {
  none: () => () => {},
  velvet: (e) => {
    const bg = still(e, (g) => { wash(g, e, [[0, e.c[0]], [0.6, mix(e.c[0], e.c[1], 0.7)], [1, e.c[0]]]); vignette(g, e, 0.55); }), R = e.w * 0.5, glow = sprite(e, 400, e.c[2]);
    return (c, t, lv) => { c.drawImage(bg as any, 0, 0); for (const [p, a] of [[0, 0.34], [2.4, 0.22]]) { c.globalAlpha = a * (0.6 + 0.5 * lv); c.drawImage(glow as any, e.w * (0.5 + 0.32 * Math.sin(t * 0.07 + p)) - R, e.h * (0.35 + 0.25 * Math.cos(t * 0.05 + p * 2)) - R * 0.7, R * 2, R * 1.4); } c.globalAlpha = 1; };
  },
  ridges: (e) => {
    const sky = still(e, (g) => { wash(g, e, [[0, e.c[0]], [0.45, e.c[1]], [0.72, e.c[2]], [1, e.c[2]]]); const r = seeded(7); for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(255,255,255,${0.15 + r() * 0.5})`; g.fillRect(r() * e.w, r() * e.h * 0.35, 2 * e.u, 2 * e.u); } });
    const layers = [0, 1, 2, 3].map((k) => { const W = Math.ceil(e.w * 2), c = e.make(W, e.h), g = c.getContext('2d') as Ctx, r = seeded(11 + k * 5), f = [1, 3, 5, 9, 16].map((n, i) => [n + Math.floor(r() * 2), r() * TAU, 1 / (1.35 + i)]); const top = 0.54 + k * 0.105, amp = (0.13 - k * 0.018) * e.h; g.beginPath(); g.moveTo(0, e.h); for (let x = 0; x <= W; x += 3) { const a = (x / e.w) * TAU; g.lineTo(x, top * e.h - (amp * f.reduce((s, [n, p, m]) => s + Math.sin(a * n + p) * m * 0.55, 0)) / 1.3); } g.lineTo(W, e.h); g.closePath(); const l = g.createLinearGradient(0, e.h * (top - 0.12), 0, e.h); l.addColorStop(0, mix(e.c[1], '#0a0d14', 0.15 + k * 0.24)); l.addColorStop(1, mix(mix(e.c[2], e.c[1], 0.5), '#0a0d14', 0.25 + k * 0.24)); g.fillStyle = l; g.fill(); return c; });
    const sun = sprite(e, 300, mix(e.c[2], '#ffffff', 0.5), 0.12);
    return (c, t, lv) => { c.drawImage(sky as any, 0, 0); const r = e.h * 0.36; c.globalAlpha = 0.75 + 0.25 * lv; c.drawImage(sun as any, e.w * 0.66 - r, e.h * (0.52 - 0.0002 * t) - r, r * 2, r * 2); c.globalAlpha = 1; layers.forEach((l, k) => { const x = (t * (2 + k * 3.5) * e.u) % e.w; c.drawImage(l as any, -x, 0); }); };
  },
  bokeh: (e) => {
    const bg = still(e, (g) => { wash(g, e, [[0, e.c[0]], [0.7, mix(e.c[0], e.c[1], 0.65)], [1, e.c[1]]]); vignette(g, e, 0.5); }), r = seeded(21), disc = [e.c[2], mix(e.c[1], e.c[2], 0.4), '#ffe2c8'].map((col) => { const c = e.make(200, 200), g = c.getContext('2d') as Ctx; g.beginPath(); g.arc(100, 100, 92, 0, TAU); g.fillStyle = rgba(col, 0.5); g.fill(); g.lineWidth = 4; g.strokeStyle = rgba(col, 0.85); g.stroke(); return c; });
    const ps = Array.from({ length: 44 }, () => ({ x: r(), y: r(), s: 0.02 + r() * 0.085, v: 0.004 + r() * 0.01, p: r() * TAU, k: Math.floor(r() * 3) }));
    return (c, t, lv) => { c.drawImage(bg as any, 0, 0); for (const p of ps) { const y = (((p.y - t * p.v) % 1.2) + 1.2) % 1.2 - 0.1, z = p.s * e.h; c.globalAlpha = (0.16 + 0.3 * (0.5 + 0.5 * Math.sin(t * 0.6 + p.p))) * (0.6 + 0.6 * lv); c.drawImage(disc[p.k] as any, (p.x + 0.02 * Math.sin(t * 0.2 + p.p)) * e.w - z, y * e.h - z, z * 2, z * 2); } c.globalAlpha = 1; };
  },
  strings: (e) => {
    const bg = still(e, (g) => { wash(g, e, [[0, mix(e.c[0], '#000000', 0.25)], [0.6, e.c[0]], [1, mix(e.c[0], e.c[1], 0.6)]]); const r = seeded(5); for (let i = 0; i < 130; i++) { g.strokeStyle = rgba(i % 2 ? e.c[1] : '#000000', 0.05 + r() * 0.1); g.lineWidth = (1 + r() * 5) * e.u; const y = r() * e.h; g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(e.w * 0.3, y + (r() - 0.5) * 60 * e.u, e.w * 0.6, y + (r() - 0.5) * 60 * e.u, e.w, y + (r() - 0.5) * 30 * e.u); g.stroke(); } vignette(g, e, 0.6); });
    const near = beatAge(e.show.beats);
    return (c, t, lv, s) => { c.drawImage(bg as any, 0, 0); const age = near(s); for (let i = 0; i < 6; i++) { const y = e.h * (0.7 + i * 0.045), pluck = Math.exp(-Math.max(0, age - i * 0.03) * 3.2), a = (1.5 + 15 * lv) * pluck * e.u, ph = Math.sin(t * (38 + i * 5)); c.strokeStyle = mix(e.c[2], '#ffffff', i / 9); c.globalAlpha = 0.75; c.lineWidth = (4.6 - i * 0.62) * e.u; c.beginPath(); c.moveTo(0, y); c.quadraticCurveTo(e.w * (0.35 + 0.06 * i), y + a * ph * 2, e.w, y); c.stroke(); } c.globalAlpha = 1; };
  },
  keys: (e) => {
    const n = e.w > e.h ? 28 : 14, kw = e.w / n, top = e.h * 0.76, whites = [0, 2, 4, 5, 7, 9, 11], bg = still(e, (g) => { wash(g, e, [[0, e.c[0]], [1, e.c[1]]]); vignette(g, e, 0.45); for (let i = 0; i < n; i++) { const l = g.createLinearGradient(0, top, 0, e.h); l.addColorStop(0, '#b9bdbb'); l.addColorStop(0.2, '#eceae4'); l.addColorStop(1, '#d6d3cb'); g.fillStyle = l; g.fillRect(i * kw + 1, top, kw - 2, e.h - top); } });
    const pcs = (ch: string) => { const r = NAMES[ch.replace(/m$/, '')] ?? 0; return [r, (r + (ch.endsWith('m') ? 3 : 4)) % 12, (r + 7) % 12]; }, beam = sprite(e, 200, e.c[2]);
    return (c, t, lv, s) => {
      c.drawImage(bg as any, 0, 0); const ch = e.show.chords.find((x) => s >= x.start && s < x.end), on = ch ? pcs(ch.chord) : [], k = ch ? Math.min(1, (s - ch.start) / 0.12) * Math.max(0.35, 1 - (s - ch.start) * 0.22) : 0;
      for (let i = 0; i < n; i++) if (on.includes(whites[i % 7])) { c.globalAlpha = k * 0.7; c.fillStyle = e.c[2]; c.fillRect(i * kw + 1, top, kw - 2, e.h - top); c.globalAlpha = k * 0.3 * (0.5 + lv); c.drawImage(beam as any, i * kw - kw, top - e.h * 0.34, kw * 3, e.h * 0.5); }
      c.globalAlpha = 1; for (let i = 0; i < n; i++) if (![2, 6].includes(i % 7)) { const pc = whites[i % 7] + 1, lit = on.includes(pc); c.fillStyle = lit ? mix('#15181a', e.c[2], 0.75 * k) : '#15181a'; c.fillRect((i + 0.69) * kw, top, kw * 0.62, (e.h - top) * 0.6); }
      c.fillStyle = '#0a0c0d'; c.fillRect(0, top - 8 * e.u, e.w, 9 * e.u);
    };
  },
  ribbons: (e) => {
    const bg = still(e, (g) => { wash(g, e, [[0, e.c[0]], [1, mix(e.c[0], e.c[1], 0.4)]]); vignette(g, e, 0.4); });
    return (c, t, lv) => { c.drawImage(bg as any, 0, 0); for (let k = 0; k < 7; k++) { const col = mix(e.c[1], e.c[2], k / 6), mid = e.h * (0.5 + 0.1 * Math.sin(t * 0.11 + k)), A = e.h * (0.1 + 0.16 * lv), y = (x: number, o: number) => mid + A * Math.sin(x * 3.1 + t * 0.32 + k * 0.5 + o) * Math.sin(x * 1.3 - t * 0.17 + k * 0.9); c.beginPath(); for (let i = 0; i <= 40; i++) { const x = i / 40; i ? c.lineTo(x * e.w, y(x, 0)) : c.moveTo(0, y(0, 0)); } for (let i = 40; i >= 0; i--) { const x = i / 40; c.lineTo(x * e.w, y(x, 0.5 + 0.25 * Math.sin(t * 0.1 + k)) + 10 * e.u); } c.closePath(); c.globalAlpha = 0.2; c.fillStyle = col; c.fill(); c.globalAlpha = 0.55; c.strokeStyle = col; c.lineWidth = 1.5 * e.u; c.stroke(); } c.globalAlpha = 1; };
  },
  lake: (e) => {
    const hz = e.h * 0.62, sx = e.w * 0.5, bg = still(e, (g) => { const l = g.createLinearGradient(0, 0, 0, hz); l.addColorStop(0, e.c[0]); l.addColorStop(0.6, e.c[1]); l.addColorStop(1, e.c[2]); g.fillStyle = l; g.fillRect(0, 0, e.w, hz); const w = g.createLinearGradient(0, hz, 0, e.h); w.addColorStop(0, mix(e.c[2], e.c[1], 0.45)); w.addColorStop(0.35, mix(e.c[1], e.c[0], 0.5)); w.addColorStop(1, mix(e.c[0], '#000000', 0.35)); g.fillStyle = w; g.fillRect(0, hz, e.w, e.h - hz); const r = e.h * 0.5, s = g.createRadialGradient(sx, hz - e.h * 0.09, 0, sx, hz - e.h * 0.09, r); s.addColorStop(0, '#fffbe9'); s.addColorStop(0.1, '#fff3cf'); s.addColorStop(0.13, rgba(e.c[2], 0.55)); s.addColorStop(1, rgba(e.c[2], 0)); g.fillStyle = s; g.fillRect(0, 0, e.w, hz); for (let k = 0; k < 3; k++) { g.beginPath(); g.moveTo(0, hz); for (let x = 0; x <= e.w; x += 4) { const a = (x / e.w) * TAU; g.lineTo(x, hz - e.h * (0.05 - k * 0.012) * (1.2 + Math.sin(a * (1.3 + k) + k * 2) + 0.35 * Math.sin(a * 5.3 + k) + 0.12 * Math.sin(a * 23 + k))); } g.lineTo(e.w, hz); g.fillStyle = mix(mix(e.c[1], e.c[2], 0.25), e.c[0], 0.3 + k * 0.32); g.fill(); } });
    const r = seeded(33), gl = Array.from({ length: 150 }, () => ({ y: r() ** 1.5, o: (r() - 0.5) * 2, p: r() * TAU, s: 0.6 + r() * 1.3 }));
    return (c, t, lv) => { c.drawImage(bg as any, 0, 0); c.fillStyle = '#fff1cb'; for (const g of gl) { const y = hz + 4 * e.u + g.y * (e.h - hz), spread = (0.03 + 0.17 * g.y) * e.w, ww = (16 + 70 * g.y) * e.u * g.s; c.globalAlpha = Math.max(0, Math.sin(t * g.s * 1.3 + g.p)) * (0.34 + 0.4 * lv) * (1 - g.y * 0.55); c.fillRect(sx + g.o * spread + 8 * e.u * Math.sin(t * 0.5 + g.p) - ww / 2, y, ww, (1.4 + 3 * g.y) * e.u); } c.globalAlpha = 1; };
  },
  grid: (e) => {
    const hz = e.h * 0.66, bg = still(e, (g) => { const l = g.createLinearGradient(0, 0, 0, hz); l.addColorStop(0, e.c[0]); l.addColorStop(1, e.c[1]); g.fillStyle = e.c[0]; g.fillRect(0, 0, e.w, e.h); g.fillStyle = l; g.fillRect(0, 0, e.w, hz); const r = seeded(3); for (let i = 0; i < 120; i++) { g.fillStyle = `rgba(216,247,255,${0.15 + r() * 0.5})`; g.fillRect(r() * e.w, r() * hz * 0.8, 2 * e.u, 2 * e.u); } }), glow = sprite(e, 300, e.c[2]);
    return (c, t, lv) => { c.drawImage(bg as any, 0, 0); c.globalAlpha = 0.35 + 0.4 * lv; c.drawImage(glow as any, -e.w * 0.1, hz - e.h * 0.22, e.w * 1.2, e.h * 0.44); c.globalAlpha = 1; c.fillStyle = e.c[0]; c.fillRect(0, hz, e.w, e.h - hz); c.lineWidth = 2.2 * e.u; c.strokeStyle = e.c[2]; const f = (t * 0.55) % 1; for (let i = 0; i < 14; i++) { const z = (i + 1 - f) / 14, y = hz + (e.h - hz) * (0.055 / z) * 1.3; if (y > e.h || z <= 0) continue; c.globalAlpha = clamp(1.1 - z) * 0.9; c.beginPath(); c.moveTo(0, y); c.lineTo(e.w, y); c.stroke(); } c.globalAlpha = 0.5; for (let i = -14; i <= 14; i++) { c.beginPath(); c.moveTo(e.w / 2 + i * e.w * 0.035, hz); c.lineTo(e.w / 2 + i * e.w * 0.24, e.h); c.stroke(); } c.globalAlpha = 1; c.fillStyle = '#ffd7e6'; c.fillRect(0, hz - 1.5 * e.u, e.w, 3 * e.u); };
  },
  leaks: (e) => {
    const bg = still(e, (g) => { wash(g, e, [[0, e.c[0]], [1, mix(e.c[0], e.c[1], 0.45)]]); vignette(g, e, 0.55); }), a = sprite(e, 300, e.c[1]), b = sprite(e, 300, e.c[2]), r = seeded(9), dust = Array.from({ length: 50 }, () => [r(), r(), r()]);
    return (c, t, lv) => { c.drawImage(bg as any, 0, 0); c.globalCompositeOperation = 'lighter'; const put = (s: Surface, x: number, y: number, z: number, al: number) => { c.globalAlpha = al; c.drawImage(s as any, x * e.w - z * e.w, y * e.h - z * e.w, z * 2 * e.w, z * 2 * e.w); }; put(a, 0.08 + 0.1 * Math.sin(t * 0.06), 0.5, 0.48, 0.55); put(b, 1.02 + 0.07 * Math.sin(t * 0.09 + 1), 0.2 + 0.2 * Math.cos(t * 0.05), 0.34, 0.22 + 0.22 * lv); c.fillStyle = '#ffe9cf'; for (const [x, y, s] of dust) { c.globalAlpha = 0.12 + 0.28 * Math.max(0, Math.sin(t * (0.3 + s) + x * 20)); const z = (1.5 + 3 * s) * e.u; c.fillRect(((x + t * 0.004 * (s - 0.3)) % 1 + 1) % 1 * e.w, ((y - t * 0.006 * (0.4 + s)) % 1 + 1) % 1 * e.h, z, z); } c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1; };
  },
};
const NAMES: Record<string, number> = { C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
function beatAge(beats: number[]) { return (s: number) => { let lo = 0, hi = beats.length - 1; if (hi < 0 || s < beats[0]) return 9; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (beats[m] <= s) lo = m; else hi = m - 1; } return s - beats[lo]; }; }
