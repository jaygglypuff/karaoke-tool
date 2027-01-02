/** Listens to a recording away from the page, so that the page stays quick. */
import { analyze, type Features } from '../shared/dsp.ts';
import { raise } from '../shared/level.ts';
import { measure } from '../shared/measure.ts';
import { peaks } from '../shared/pcm.ts';
import { synchronize, type SyncInput } from '../shared/sync.ts';
import type { Report } from '../shared/types.ts';

export interface AnalysisDone { measure: ReturnType<typeof measure>; analyze: { report: Omit<Report, 'loudness'>; features: Features; peaks: number[] }; sync: ReturnType<typeof synchronize>; raise: Float32Array<ArrayBuffer>[] }
const run = (m: { op: 'measure'; ch: Float32Array[]; rate: number } | { op: 'analyze'; ch: Float32Array[] } | { op: 'sync'; input: SyncInput } | { op: 'raise'; ch: Float32Array<ArrayBuffer>[]; rate: number; dB: number }): AnalysisDone[keyof AnalysisDone] => {
  if (m.op === 'measure') return measure(m.ch, m.rate); if (m.op === 'sync') return synchronize(m.input); if (m.op === 'raise') { raise(m.ch, m.rate, m.dB); return m.ch; }
  const pcm = { left: m.ch[0], right: m.ch[1] ?? m.ch[0] }, a = analyze(pcm), p = peaks(pcm); return { report: a.report, features: { ...a.features, peaks: p }, peaks: p };
};
self.postMessage({ here: true }); self.onmessage = (e) => { try { const done = run(e.data); self.postMessage({ done }, { transfer: Array.isArray(done) ? done.map((c) => c.buffer) : [] }); } catch (x) { self.postMessage({ error: (x as Error).message }); } };
