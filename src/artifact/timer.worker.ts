/** Times the words of a song on its singer, away from the page. It needs the file that the user adds once. */
import * as ort from 'onnxruntime-web/wasm';
import runtime from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { listen, LISTEN_RATE, timeOnVoice, type Recognizer } from '../shared/align.ts';
import { readLyrics } from '../shared/lyrics.ts';
import { singerOf } from '../shared/take.ts';
import { Unreachable } from './engine.ts';

export type TimerDone = ReturnType<typeof timeOnVoice>;
export interface TimerOrder { /** The singer, or with `music` the whole song. One channel at `LISTEN_RATE`. */ voice: Float32Array; music: { sound: Float32Array; late: number } | null; timer: Blob; lyrics: string; duration: number }
/** The letters that the file knows, in the order of its answers. Before them come nothing, start, end, unknown and the gap between words. */
const LETTERS = "etaonihsrdlumwcfgypbvk'xjqz", GAP = 4, vocab = Object.fromEntries([...LETTERS].map((c, i) => [c, i + GAP + 1]));

async function open(timer: Blob): Promise<Recognizer> {
  const r = await fetch(runtime).catch(() => { throw new Unreachable(); }); if (!r.ok) throw new Unreachable(); ort.env.wasm.wasmBinary = await r.arrayBuffer(); ort.env.wasm.numThreads = 1; // a page inside Claude may not share memory between threads
  const s = await ort.InferenceSession.create(new Uint8Array(await timer.arrayBuffer()), { executionProviders: ['wasm'], enableCpuMemArena: false, enableMemPattern: false });
  return { vocab, blank: 0, gap: GAP, scale: true, run: async (x) => { const o = (await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, x.length]) }))[s.outputNames[0]], data = (o.data as Float32Array).slice(), width = o.dims.at(-1)!; o.dispose(); return { data, width }; } };
}
async function time(m: TimerOrder): Promise<TimerDone> {
  const voice = m.music ? singerOf(m.voice, m.music.sound, m.music.late, LISTEN_RATE) : m.voice, h = await listen(voice, await open(m.timer), readLyrics(m.lyrics).lines.map((l) => l.text), { onProgress: (progress) => self.postMessage({ progress }) }); return timeOnVoice(h, m.lyrics, m.duration);
}
self.postMessage({ here: true }); self.onmessage = (e) => void time(e.data).then((done) => self.postMessage({ done }), (x) => self.postMessage({ error: (x as Error).message, lost: x instanceof Unreachable }));
