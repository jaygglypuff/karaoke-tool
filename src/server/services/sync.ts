import type { Line, TimingOrigin, Word } from '../../shared/types.ts';
import { lineWeight, newId, parseLyrics, round, spreadWords } from '../../shared/lyrics.ts';
import { CHROMA_FPS, type Features } from './dsp.ts';

export interface Note { start: number; end: number }

/** Dynamic time warping over harmony. Returns a function from source seconds to target seconds. */
export function alignAudio(src: number[][], dst: number[][]): { map: (t: number) => number; confidence: number; transpose: number } {
  const n = src.length, m = dst.length;
  const mean = (x: number[][]) => { const a = new Array(12).fill(0); for (const c of x) c.forEach((v, i) => (a[i] += v)); return a; };
  const ms = mean(src), md = mean(dst);
  const shifts = Array.from({ length: 12 }, (_, s) => ({ s, v: ms.reduce((t, v, i) => t + v * md[(i + s) % 12], 0) })).sort((a, b) => b.v - a.v).slice(0, 3);
  let best: { cost: number; path: [number, number][]; s: number } | null = null;
  for (const { s } of shifts) {
    const r = dtw(n, m, (i, j) => { let d = 0; for (let k = 0; k < 12; k++) d += src[i][k] * dst[j][(k + s) % 12]; return 1 - d; });
    if (!best || r.cost < best.cost) best = { ...r, s };
  }
  const { path, s } = best!;
  // Compare with random pairs: how much better than chance is this alignment?
  const simAt = (i: number, j: number) => { let d = 0; for (let k = 0; k < 12; k++) d += src[i][k] * dst[j][(k + s) % 12]; return d; };
  const on = path.reduce((t, [i, j]) => t + simAt(i, j), 0) / path.length;
  let off = 0; const N = 2000; for (let k = 0; k < N; k++) off += simAt((k * 7919) % n, (k * 6101 + 31) % m) / N;
  const confidence = Math.max(0, Math.min(1, (on - off) / Math.max(0.05, 1 - off) * 1.6));
  const at = new Float64Array(n), cnt = new Float64Array(n);
  for (const [i, j] of path) { at[i] += j; cnt[i]++; }
  for (let i = 0; i < n; i++) at[i] /= cnt[i] || 1;
  // Smooth over about two seconds, then force it to keep moving forward.
  const w = Math.round(CHROMA_FPS), sm = at.map((_, i) => { const r = Math.min(w, i, n - 1 - i); let t = 0; for (let j = i - r; j <= i + r; j++) t += at[j]; return t / (2 * r + 1); });
  for (let i = 1; i < n; i++) sm[i] = Math.max(sm[i], sm[i - 1]);
  return {
    confidence, transpose: s,
    map: (t) => { const f = Math.max(0, Math.min(n - 1, t * CHROMA_FPS)), lo = Math.floor(f), hi = Math.min(n - 1, lo + 1); return (sm[lo] + (sm[hi] - sm[lo]) * (f - lo)) / CHROMA_FPS; },
  };
}
function dtw(n: number, m: number, d: (i: number, j: number) => number) {
  const band = Math.max(60, Math.ceil(Math.max(n, m) * 0.2)), D = new Float32Array(n * m).fill(Infinity), B = new Uint8Array(n * m), slope = 0.05;
  for (let i = 0; i < n; i++) {
    const c = Math.round((i * m) / n);
    for (let j = Math.max(0, c - band); j < Math.min(m, c + band); j++) {
      const k = i * m + j, cost = d(i, j);
      if (!i && !j) { D[k] = cost; continue; }
      const diag = i && j ? D[k - m - 1] : Infinity, up = i ? D[k - m] + slope : Infinity, left = j ? D[k - 1] + slope : Infinity;
      if (diag <= up && diag <= left) { D[k] = diag + cost; } else if (up <= left) { D[k] = up + cost; B[k] = 1; } else { D[k] = left + cost; B[k] = 2; }
    }
  }
  const path: [number, number][] = []; let i = n - 1, j = m - 1;
  while (i >= 0 && j >= 0) { path.push([i, j]); if (!i && !j) break; const b = B[i * m + j]; if (!i) j--; else if (!j) i--; else if (b === 0) { i--; j--; } else if (b === 1) i--; else j--; }
  return { cost: D[n * m - 1] / (n + m), path: path.reverse() };
}

/** Vocal-melody notes from ACE's MIDI. Times are seconds (file tempo is honoured). */
export function midiNotes(buf: Buffer, track = 'Vocal Melody'): Note[] {
  let p = 8; const format = buf.readUInt16BE(p); const count = buf.readUInt16BE(p + 2), div = buf.readUInt16BE(p + 4); void format;
  if (buf.toString('latin1', 0, 4) !== 'MThd' || div & 0x8000) return [];
  p = 8 + buf.readUInt32BE(4);
  const tempos: [number, number][] = []; let found: [number, number][] = [];
  for (let t = 0; t < count && p < buf.length; t++) {
    const end = p + 8 + buf.readUInt32BE(p + 4); p += 8;
    let tick = 0, status = 0, name = ''; const open = new Map<number, number>(), notes: [number, number][] = [];
    const vlq = () => { let v = 0, b; do { b = buf[p++]; v = (v << 7) | (b & 127); } while (b & 128); return v; };
    while (p < end) {
      tick += vlq(); if (buf[p] & 128) status = buf[p++];
      if (status === 0xff) { const type = buf[p++], len = vlq(); if (type === 3) name = buf.toString('utf8', p, p + len); if (type === 0x51) tempos.push([tick, buf.readUIntBE(p, 3)]); p += len; }
      else if (status === 0xf0 || status === 0xf7) p += vlq();
      else {
        const kind = status & 0xf0, a = buf[p++]; const v = kind === 0xc0 || kind === 0xd0 ? 0 : buf[p++];
        if (kind === 0x90 && v) open.set(a, tick); else if ((kind === 0x80 || kind === 0x90) && open.has(a)) { notes.push([open.get(a)!, tick]); open.delete(a); }
      }
    }
    p = end; if (name.trim() === track) found = notes;
  }
  tempos.sort((a, b) => a[0] - b[0]);
  const sec = (tick: number) => { let s = 0, at = 0, us = 500000; for (const [tt, u] of tempos) { if (tt >= tick) break; s += ((tt - at) * us) / div / 1e6; at = tt; us = u; } return s + ((tick - at) * us) / div / 1e6; };
  return found.map(([a, b]) => ({ start: sec(a), end: sec(b) })).sort((a, b) => a.start - b.start);
}

/** Continuous singing passages from notes, split where there is a breath. */
function phrases(notes: Note[], gap = 0.45): { start: number; end: number; notes: Note[] }[] {
  const out: { start: number; end: number; notes: Note[] }[] = [];
  for (const n of notes) { const l = out.at(-1); if (l && n.start - l.end < gap) { l.end = Math.max(l.end, n.end); l.notes.push(n); } else out.push({ start: n.start, end: n.end, notes: [n] }); }
  return out;
}
/** Assign lines, in order, to runs of phrases so that syllables match notes (or singing time). */
function placeOnPhrases(weights: number[], ph: { start: number; end: number; amount: number }[]): [number, number][] {
  const L = weights.length, P = ph.length; if (!L || !P) return [];
  const k = ph.reduce((s, p) => s + p.amount, 0) / weights.reduce((a, b) => a + b, 0), pre = [0]; ph.forEach((p) => pre.push(pre.at(-1)! + p.amount));
  if (P >= L) { // each line takes one or more whole phrases
    const C = Array.from({ length: L + 1 }, () => new Float64Array(P + 1).fill(Infinity)), B = C.map(() => new Int32Array(P + 1)); C[0][0] = 0;
    for (let l = 1; l <= L; l++) for (let p = l; p <= P; p++) for (let s = Math.max(l - 1, p - 8); s < p; s++) {
      let inner = 0; for (let g = s + 1; g < p; g++) inner += Math.min(4, ph[g].start - ph[g - 1].end); // a long breath inside a line is unlikely
      const c = C[l - 1][s] + Math.abs(Math.log((pre[p] - pre[s] + 0.5) / (weights[l - 1] * k + 0.5))) + inner * 0.6;
      if (c < C[l][p]) { C[l][p] = c; B[l][p] = s; }
    }
    if (Number.isFinite(C[L][P])) { const out: [number, number][] = []; for (let l = L, p = P; l > 0; l--) { const s = B[l][p]; out.push([ph[s].start, ph[p - 1].end]); p = s; } return out.reverse(); }
  }
  // Fewer phrases than lines: walk through singing time in proportion to syllables.
  const total = pre.at(-1)!, sum = weights.reduce((a, b) => a + b, 0), at = (x: number, end: boolean) => { let i = 0; while (i < P - 1 && (end ? pre[i + 1] < x - 1e-9 : pre[i + 1] <= x + 1e-9)) i++; return ph[i].start + ((x - pre[i]) / (ph[i].amount || 1)) * (ph[i].end - ph[i].start); };
  let acc = 0; return weights.map((w) => { const a = at((acc / sum) * total, false); acc += w; return [a, at((acc / sum) * total, true)] as [number, number]; });
}

export interface SyncInput {
  lyrics: string;
  source: Pick<Features, 'chroma' | 'vocal'> & { duration: number };
  target: Pick<Features, 'chroma' | 'beats'> & { duration: number };
  notes?: Note[];
}
export function synchronize(inp: SyncInput): { lines: Line[]; method: string; confidence: number } {
  const parsed = parseLyrics(inp.lyrics), { source, target } = inp;
  if (!parsed.length) return { lines: [], method: 'No sung lines in the lyrics', confidence: 0 };
  const warp = alignAudio(source.chroma, target.chroma);
  let spans: [number, number][], origin: TimingOrigin, base: number, how: string;
  let words: (Word[] | undefined)[] = [];
  if (parsed.every((l) => l.start !== undefined)) {
    origin = 'provided'; base = 1; how = 'supplied timestamps';
    words = parsed.map((l) => l.words);
    spans = parsed.map((l, i) => { const next = parsed[i + 1]?.start ?? source.duration, want = Math.max(1, lineWeight(l.text) * 0.34 + 0.4); return [l.start!, l.words?.length ? l.words.at(-1)!.end : Math.min(next - 0.05, l.start! + want * 1.5)]; });
  } else {
    const weights = parsed.map((l) => lineWeight(l.text));
    if (inp.notes && inp.notes.length >= parsed.length) {
      origin = 'melody'; base = 0.8; how = 'the transcribed vocal melody';
      spans = placeOnPhrases(weights, phrases(inp.notes).map((p) => ({ start: p.start, end: p.end, amount: p.notes.length })));
    } else {
      origin = 'estimated'; base = 0.4; how = 'estimated singing activity';
      const runs: Note[] = []; source.vocal.forEach((v, i) => { if (v <= 0.4) return; const t = i / CHROMA_FPS, l = runs.at(-1); if (l && t - l.end < 0.3) l.end = t + 1 / CHROMA_FPS; else runs.push({ start: t, end: t + 1 / CHROMA_FPS }); });
      let ph = runs.filter((r) => r.end - r.start > 0.5).map((r) => ({ ...r, amount: r.end - r.start }));
      if (ph.reduce((s, p) => s + p.amount, 0) < parsed.length * 0.8) ph = [{ start: source.duration * 0.08, end: source.duration * 0.92, amount: 1 }];
      spans = placeOnPhrases(weights, ph);
    }
  }
  const beats = target.beats, half = beats.length > 2 ? median(beats.slice(1).map((b, i) => b - beats[i])) / 2 : 0;
  const snap = (t: number) => { if (!half || origin === 'provided') return t; let b = t, d = Infinity; for (const x of beats) for (const y of [x, x + half]) if (Math.abs(y - t) < d) { d = Math.abs(y - t); b = y; } return d < 0.14 ? b : t; };
  const confidence = round(base * (0.35 + 0.65 * warp.confidence));
  let prev = 0;
  const lines: Line[] = parsed.map((l, i) => {
    let s = Math.max(prev, snap(warp.map(spans[i][0]))), e = warp.map(spans[i][1]);
    const next = spans[i + 1] ? warp.map(spans[i + 1][0]) : target.duration;
    if (e < s + 0.4) e = s + Math.max(0.4, lineWeight(l.text) * 0.2);
    e = Math.min(e, Math.max(s + 0.3, next), target.duration); s = Math.min(s, e - 0.2); prev = s;
    const given = words[i]?.map((w) => ({ text: w.text, start: round(warp.map(w.start)), end: round(Math.max(warp.map(w.start) + 0.05, warp.map(w.end))) }));
    return { id: newId(), text: l.text, section: l.section, start: round(s), end: round(e), words: given ?? spreadWords(l.text, s, e), origin, confidence };
  });
  return { lines, confidence, method: `Timed from ${how}, mapped to this version by harmony${warp.transpose ? ` (transposed ${warp.transpose > 6 ? warp.transpose - 12 : `+${warp.transpose}`} semitones)` : ''}` };
}
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
