/** Loudness, true peak, clipping, silence and ending, measured in plain JavaScript for places without FFmpeg. Checked against FFmpeg in tests/measure.test.ts. */
type Channels = readonly Float32Array[];
const dB = (x: number) => 10 * Math.log10(x);

/** ITU-R BS.1770 K-weighting for any sample rate, as two biquads (a high shelf, then a high-pass). */
function weighting(rate: number) {
  const q = (b0: number, b1: number, b2: number, a1: number, a2: number) => ({ b0, b1, b2, a1, a2 });
  let K = Math.tan((Math.PI * 1681.974450955533) / rate); const Q = 0.7071752369554196, Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416, a0 = 1 + K / Q + K * K;
  const shelf = q((Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  K = Math.tan((Math.PI * 38.13547087602444) / rate); const P = 0.5003270373238773, c0 = 1 + K / P + K * K;
  return [shelf, q(1, -2, 1, (2 * (K * K - 1)) / c0, (1 - K / P + K * K) / c0)];
}
/** Integrated loudness in LUFS: 400 ms blocks, 75 % overlap, gated at -70 LUFS and at 10 LU below the level that remains. */
export function integratedLoudness(ch: Channels, rate: number): number {
  const hop = Math.round(rate / 10), n = Math.floor(ch[0].length / hop), power = new Float64Array(n), [s, h] = weighting(rate);
  for (const x of ch) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
    for (let b = 0; b < n; b++) {
      let sum = 0;
      for (let i = b * hop, e = i + hop; i < e; i++) {
        const v = x[i], y = s.b0 * v + s.b1 * x1 + s.b2 * x2 - s.a1 * y1 - s.a2 * y2, z = y + h.b1 * y1 + h.b2 * y2 - h.a1 * z1 - h.a2 * z2;
        x2 = x1; x1 = v; y2 = y1; y1 = y; z2 = z1; z1 = z; sum += z * z;
      }
      power[b] += sum / hop;
    }
  }
  const blocks: number[] = []; for (let b = 0; b + 4 <= n; b++) blocks.push((power[b] + power[b + 1] + power[b + 2] + power[b + 3]) / 4);
  const level = (p: number) => -0.691 + dB(p), mean = (a: number[]) => a.reduce((t, v) => t + v, 0) / a.length, loud = blocks.filter((p) => level(p) > -70); if (!loud.length) return -Infinity;
  const gate = level(mean(loud)) - 10; return level(mean(loud.filter((p) => level(p) > gate)));
}

const T = 16, TAPS = [1, 2, 3].map((p) => { const f = new Float64Array(T * 2); let sum = 0; for (let k = 0; k < T * 2; k++) { const t = k - T + 1 - p / 4, w = 0.5 + 0.5 * Math.cos((Math.PI * t) / (T + 0.5)); f[k] = (t ? Math.sin(Math.PI * t) / (Math.PI * t) : 1) * w; sum += f[k]; } return f.map((v) => v / sum); });
/** Gives the level at each sample and at three points between it and the next one. A peak between samples far above its neighbours does not occur in music, so stretches below `near` are skipped. */
export function between(x: Float32Array, near: number, each: (i: number, level: number) => void): void {
  for (let i = 0, e = x.length - T; i < x.length; i++) {
    const a = Math.abs(x[i]); if (a < near && !(Math.abs(x[i + 1]) >= near)) continue; each(i, a); if (i < T || i >= e) continue;
    for (const f of TAPS) { let v = 0; for (let k = 0; k < T * 2; k++) v += f[k] * x[i - T + 1 + k]; each(i, v < 0 ? -v : v); }
  }
}
/** The highest level between the samples too, found by oversampling four times. */
export function truePeak(ch: Channels): number {
  let top = 0; for (const x of ch) for (const v of x) if (Math.abs(v) > top) top = Math.abs(v);
  const near = top * 0.5; for (const x of ch) between(x, near, (_, v) => { if (v > top) top = v; }); return 20 * Math.log10(top);
}

/** FFmpeg's "flat factor": how long the signal stays stuck at its highest and lowest value, in dB. Zero when it never does. */
export function flatFactor(ch: Channels): number {
  let runs = 0, count = 0;
  for (const x of ch) {
    let lo = Infinity, hi = -Infinity, lc = 0, hc = 0, lr = 0, hr = 0, l2 = 0, h2 = 0, last = NaN;
    for (const d of x) {
      if (d < lo) { lo = d; lr = 1; l2 = 0; lc = 1; } else if (d === lo) { lc++; lr = d === last ? lr + 1 : 1; } else if (last === lo) l2 += lr * lr;
      if (d > hi) { hi = d; hr = 1; h2 = 0; hc = 1; } else if (d === hi) { hc++; hr = d === last ? hr + 1 : 1; } else if (last === hi) h2 += hr * hr;
      last = d;
    }
    if (last === lo) l2 += lr * lr; if (last === hi) h2 += hr * hr; runs += l2 + h2; count += lc + hc;
  }
  return count ? Math.max(0, 20 * Math.log10(runs / count)) : 0;
}

/** Stretches in which every channel stays below the threshold for long enough. */
export function silences(ch: Channels, rate: number, threshold = -55, least = 2.5): [number, number][] {
  const t = 10 ** (threshold / 20), n = ch[0].length, out: [number, number][] = []; let from = -1;
  for (let i = 0; i <= n; i++) {
    let quiet = i < n; if (quiet) for (const x of ch) if (x[i] > t || x[i] < -t) { quiet = false; break; }
    if (quiet) { if (from < 0) from = i; } else if (from >= 0) { if (i - from >= least * rate) out.push([from / rate, i / rate]); from = -1; }
  }
  return out;
}
/** Level of the last part of the file in dB, channels added up the way loudness adds them. */
export function endLevel(ch: Channels, rate: number, seconds = 0.4): number {
  let sum = 0; const n = Math.min(ch[0].length, Math.round(rate * seconds)); for (const x of ch) for (let i = x.length - n; i < x.length; i++) sum += x[i] * x[i];
  return n && sum ? Math.max(-99, dB(sum / n)) : -99;
}
const one = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : v);
export const measure = (ch: Channels, rate: number) => ({ duration: ch[0].length / rate, integrated: one(integratedLoudness(ch, rate)), truePeak: one(truePeak(ch)), flat: flatFactor(ch), gaps: silences(ch, rate), endLevel: endLevel(ch, rate) });
