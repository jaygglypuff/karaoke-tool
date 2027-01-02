/** Models that were made for graphics chips keep their numbers in 16 bits. A processor calculates in 32, and would turn every weight into that again each time the model runs. So the plan of such a model, its small file, is changed when it is opened: every weight is turned once, and everything is calculated in 32 bits. The weights themselves stay in the other file, as they were published. */
import { InferenceSession } from 'onnxruntime-node';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// ---- the little of the ONNX file format that is needed: messages within messages, each a row of numbered fields ----
interface Field { no: number; /** The whole field, with its number. */ raw: Uint8Array; /** What it holds. */ body: Uint8Array; /** The same if it is a number. */ value: number }
function fieldsOf(b: Uint8Array): Field[] {
  const out: Field[] = []; let i = 0; const next = () => { let n = 0; for (let k = 1; ; k *= 128) { const c = b[i++]; n += (c & 127) * k; if (c < 128) return n; } };
  while (i < b.length) { const from = i, key = next(), kind = key % 8, value = kind === 0 ? next() : 0, long = kind === 2 ? next() : kind === 1 ? 8 : kind === 5 ? 4 : 0, at = i; i += long; out.push({ no: Math.floor(key / 8), raw: b.subarray(from, i), body: b.subarray(at, i), value }); }
  return out;
}
const digits = (n: number) => { const o: number[] = []; do { o.push(n % 128 | (n >= 128 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return Uint8Array.from(o); };
const int = (no: number, n: number) => Buffer.concat([digits(no * 8), digits(n)]), held = (no: number, ...parts: (Uint8Array | string)[]) => { const b = Buffer.concat(parts.map((x) => (typeof x === 'string' ? Buffer.from(x) : x))); return Buffer.concat([digits(no * 8 + 2), digits(b.length), b]); };
const GRAPH = 7, STEP = 1, WEIGHT = 5, BITS_32 = 1, BITS_16 = 10, text = (f?: Field) => Buffer.from(f?.body ?? []).toString(), cast = (from: string, to: string) => held(STEP, held(1, from), held(2, to), held(4, 'Cast'), held(5, held(1, 'to'), int(3, BITS_32), int(20, 2)));

/** The plan of a model, with everything in 32 bits. */
export function widened(plan: Uint8Array): Uint8Array {
  const graph = (g: Uint8Array) => {
    const turned: Uint8Array[] = [], weight = (f: Field) => { const x = fieldsOf(f.body), name = x.find((y) => y.no === 8); if (x.find((y) => y.no === 2)?.value !== BITS_16) return f.raw; turned.push(cast(`${text(name)}.16`, text(name))); return held(WEIGHT, ...x.map((y) => (y === name ? held(8, `${text(name)}.16`) : y.raw))); };
    const step = (f: Field) => { const x = fieldsOf(f.body); return text(x.find((y) => y.no === 4)) !== 'Cast' ? f.raw : held(STEP, ...x.map((y) => { const a = y.no === 5 ? fieldsOf(y.body) : []; return text(a.find((z) => z.no === 1)) === 'to' ? held(5, ...a.map((z) => (z.no === 3 && z.value === BITS_16 ? int(3, BITS_32) : z.raw))) : y.raw; })); };
    const rest = fieldsOf(g).map((f) => (f.no === WEIGHT ? weight(f) : f.no === STEP ? step(f) : f.raw)); return held(GRAPH, ...turned, ...rest);
  };
  return Buffer.concat(fieldsOf(plan).map((f) => (f.no === GRAPH ? graph(f.body) : f.raw)));
}
/** Opens a model like that. */
export async function openWide(file: string, options: InferenceSession.SessionOptions) { const { session, ...extra } = (options.extra ?? {}) as Record<string, object>; return InferenceSession.create(widened(await readFile(file)), { ...options, extra: { ...extra, session: { ...session, model_external_initializers_file_folder_path: dirname(file) } } }); }
