/** Very small models with the shapes of the real ones, so that the tests run the studio's own code with known answers: everything between 900 and 4000 Hz is "the voice", and each letter is sung as a tone. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeWav } from './synth.ts';
import { phrase, type Sung } from './singer.ts';

// ---- the little of the ONNX file format that is needed ----
const varint = (n: number) => { const o: number[] = []; let v = BigInt.asUintN(64, BigInt(n)); do { const b = Number(v & 127n); v >>= 7n; o.push(v ? b | 128 : b); } while (v); return o; };
const int = (no: number, v: number) => Buffer.from([...varint(no << 3), ...varint(v)]);
const part = (no: number, ...b: (Buffer | string)[]) => { const x = Buffer.concat(b.map((y) => (typeof y === 'string' ? Buffer.from(y) : y))); return Buffer.concat([Buffer.from([...varint((no << 3) | 2), ...varint(x.length)]), x]); };
const floats = (name: string, dims: number[], d: Float32Array) => part(5, ...dims.map((n) => int(1, n)), int(2, 1), part(8, name), part(9, Buffer.from(d.buffer)));
const shape = (name: string, dims: number[]) => part(5, int(1, dims.length), int(2, 7), part(8, name), part(9, Buffer.from(BigInt64Array.from(dims.map(BigInt)).buffer)));
const list = (name: string, v: number[]) => part(5, part(1, name), ...v.map((n) => int(8, n)), int(20, 7)), whole = (name: string, v: number) => part(5, part(1, name), int(3, v), int(20, 2));
const node = (op: string, from: string[], to: string, ...attrs: Buffer[]) => part(1, ...from.map((n) => part(1, n)), part(2, to), part(4, op), ...attrs);
const FLOAT = 1, INT = 7, BOOL = 9, port = (no: number, name: string, dims: (number | string)[], type = FLOAT) => part(no, part(1, name), part(2, part(1, int(1, type), part(2, ...dims.map((d) => part(1, typeof d === 'number' ? int(1, d) : part(2, d)))))));
const model = (...graph: Buffer[]) => Buffer.concat([int(1, 8), part(7, part(2, 'tiny'), ...graph), part(8, part(1, ''), int(2, 13))]);

export const LETTERS = "abcdefghijklmnopqrstuvwxyz'";
const BINS = 1025, FRAMES = 1100, HZ = 44100 / 2048, SPECIAL = ['<pad>', '<s>', '</s>', '<unk>', '|'];
/** What the quick splitter leaves of the singer, so that a test can tell who took them out. */
export const QUICK = 0.8;
const splitter = (all = 1) => { // answers, for every frequency of both channels, with what to keep of it
  const keep = new Float32Array(2 * BINS * 2); for (let k = 0; k < BINS; k++) if (k * HZ > 900 && k * HZ < 4000) for (let c = 0; c < 2; c++) keep[(2 * k + c) * 2] = all;
  return model(port(11, 'stft_repr', [1, 2 * BINS, FRAMES, 2]), port(12, 'masks', [1, 2 * BINS, FRAMES, 2]), floats('z', [1], new Float32Array(1)), floats('k', [1, 2 * BINS, 1, 2], keep), node('Mul', ['stft_repr', 'z'], 'a'), node('Add', ['a', 'k'], 'masks'));
};
/** A model as they are made for graphics chips: it calculates y = x * w + b in 16 bits, and one of its weights lies in a file of its own. Between the two steps something is done to the numbers that needs no calculating, so they stay in 16 bits there. */
export function halfAsPrecise(dir: string) {
  const HALF = 10, bits = (...n: number[]) => Buffer.from(Uint16Array.from(n).buffer), weight = (name: string, ...rest: Buffer[]) => part(5, int(1, 3), int(2, HALF), part(8, name), ...rest), entry = (k: string, v: string) => part(13, part(1, k), part(2, v)), file = join(dir, 'half.onnx');
  writeFileSync(`${file}.data`, bits(0, 0x3c00, 0x3800, 0x4000)); // after two bytes that are not meant: 1, 0.5 and 2
  writeFileSync(file, model(port(11, 'x', [3]), port(12, 'y', [1, 3]), weight('w', entry('location', 'half.onnx.data'), entry('offset', '2'), entry('length', '6'), int(14, 1)), weight('b', part(9, bits(0x3400, 0, 0x4200))), shape('wide', [1, 3]), floats('one', [1], Float32Array.of(1)), // 0.25, 0 and 3
    node('Cast', ['x'], 'c', whole('to', HALF)), node('Mul', ['c', 'w'], 'd'), node('Reshape', ['d', 'wide'], 'e'), node('Add', ['e', 'b'], 'f'), node('Cast', ['f'], 'g', whole('to', FLOAT)), node('Mul', ['g', 'one'], 'y'))); return file;
}
/** How high the letter with this number is sung, in Hz. */
export const tone = (i: number) => 1000 + 100 * i;
/** `order`: in which column each letter's answer stands. */
const listener = (order = LETTERS) => {
  const K = LETTERS.length, V = K + SPECIAL.length, N = 400, w = new Float32Array(2 * K * N), pairs = new Float32Array(V * 2 * K), base = new Float32Array(V).fill(-4); base[0] = 6; base[4] = 0;
  for (let i = 0; i < K; i++) for (let n = 0; n < N; n++) { const h = (0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N)) / 100, p = (2 * Math.PI * tone(i) * n) / 16000; w[2 * i * N + n] = h * Math.sin(p); w[(2 * i + 1) * N + n] = h * Math.cos(p); }
  for (let i = 0; i < K; i++) { const v = order.indexOf(LETTERS[i]) + SPECIAL.length; pairs[v * 2 * K + 2 * i] = pairs[v * 2 * K + 2 * i + 1] = 400; }
  return model(port(11, 'input_values', [1, 'samples']), port(12, 'logits', [1, 'frames', V]), shape('s', [1, 1, -1]), floats('w', [2 * K, 1, N], w), floats('p', [V, 2 * K, 1], pairs), floats('b', [V], base),
    node('Reshape', ['input_values', 's'], 'a'), node('Conv', ['a', 'w'], 'c', list('strides', [320])), node('Mul', ['c', 'c'], 'd'), node('Conv', ['d', 'p', 'b'], 'e'), node('Transpose', ['e'], 'logits', list('perm', [0, 2, 1])));
};
/** The same listener with the alphabet of the file that the version inside Claude asks for. */
export const pageTimer = () => listener("etaonihsrdlumwcfgypbvk'xjqz");
/** In which of the 128 bands that the writer hears the tone of each letter is loudest, according to the program the real one was trained with. */
export const BAND = [42, 45, 49, 52, 56, 58, 61, 64, 66, 68, 70, 73, 74, 76, 78, 80, 81, 83, 84, 86, 87, 89, 90, 91, 93, 94, 95];
const SPACE = LETTERS.length, [END, START, EN, TRANSLATE, TRANSCRIBE, BEFORE, SILENT, NO_MARKS, MARK] = Array.from({ length: 9 }, (_, i) => SPACE + 1 + i), TOKENS = MARK + 1501;
/** Every 20 ms: how loud each letter is, and after them the loudness below which nobody sings. */
const ear = () => { const S = SPACE + 1, w = new Float32Array(S * 128), base = new Float32Array(S); BAND.forEach((b, i) => { w[i * 128 + b] = 1; }); base[SPACE] = 0.95; return model(port(11, 'input_features', [1, 128, 3000]), port(12, 'last_hidden_state', [1, 1500, S]), floats('w', [S, 128, 1], w), floats('b', [S], base), node('Conv', ['input_features', 'w', 'b'], 'c', list('strides', [2])), node('Transpose', ['c'], 'last_hidden_state', list('perm', [0, 2, 1]))); };
/** Writes "English", a mark of time, each letter that differs from the one before it, and the end. Like the real one it works out what it heard only once, and wants that back every time, together with how far it has come. */
const hand = () => model(
  port(11, 'input_ids', [1, 'n'], INT), port(11, 'encoder_hidden_states', [1, 1500, SPACE + 1]), port(11, 'use_cache_branch', [1], BOOL), port(11, 'past_key_values.0.decoder.key', [1, 1, 'past', 1]), port(11, 'past_key_values.0.encoder.key', [1, 1, 'heard', 1]),
  port(12, 'logits', [1, 'n', TOKENS]), port(12, 'present.0.decoder.key', [1, 1, 'all', 1]), port(12, 'present.0.encoder.key', [1, 1, 'kept', 1]),
  shape('flat', [-1]), shape('none', [-1]), shape('zero', [0]), shape('one', [1]), shape('two', [2]), shape('last', [1499]), shape('all', [1500]), shape('first', [EN, 0, MARK]), shape('ends', Array.from({ length: 1600 }, () => END)), shape('tokens', [TOKENS]), floats('scores', [2], Float32Array.from([-20, 5])),
  node('ArgMax', ['encoder_hidden_states'], 'a', whole('axis', 2), whole('keepdims', 0)), node('Reshape', ['a', 'flat'], 'now'), node('Slice', ['now', 'zero', 'last', 'zero'], 'b'), node('Concat', ['none', 'b'], 'before', whole('axis', 0)), node('Equal', ['now', 'before'], 'same'), node('Not', ['same'], 'new'), node('NonZero', ['new'], 'c'), node('Reshape', ['c', 'flat'], 'at'), node('Gather', ['now', 'at'], 'letters'), node('Concat', ['first', 'letters', 'ends'], 'script', whole('axis', 0)),
  node('Shape', ['input_ids'], 'd'), node('Gather', ['d', 'one'], 'n_in'), node('Shape', ['past_key_values.0.decoder.key'], 'e'), node('Gather', ['e', 'two'], 'n_past'), node('Shape', ['past_key_values.0.encoder.key'], 'f'), node('Gather', ['f', 'two'], 'n_heard'),
  node('Sub', ['all', 'n_heard'], 'lack'), node('Where', ['use_cache_branch', 'lack', 'zero'], 'lost'), node('Add', ['n_past', 'n_in'], 'g'), node('Sub', ['g', 'one'], 'h'), node('Add', ['h', 'lost'], 'i'), node('Gather', ['script', 'i'], 'next'), node('OneHot', ['next', 'tokens', 'scores'], 'row'), node('Unsqueeze', ['row', 'zero'], 'rows'), node('Concat', ['one', 'n_in', 'tokens'], 'size', whole('axis', 0)), node('Expand', ['rows', 'size'], 'logits'),
  node('Concat', ['one', 'one', 'n_in', 'one'], 'j', whole('axis', 0)), node('ConstantOfShape', ['j'], 'k'), node('Concat', ['past_key_values.0.decoder.key', 'k'], 'present.0.decoder.key', whole('axis', 2)), node('Where', ['use_cache_branch', 'zero', 'all'], 'l'), node('Concat', ['one', 'one', 'l', 'one'], 'm', whole('axis', 0)), node('ConstantOfShape', ['m'], 'present.0.encoder.key'));
/** Puts the models and the alphabets into a folder, under the names the studio looks for. */
export function tinyModels(dir: string) {
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'duality_core_t1100.onnx'), splitter()); writeFileSync(join(dir, 'duality_core_t1100.onnx.data'), ''); writeFileSync(join(dir, 'duality_student_core_t1100.onnx'), splitter(QUICK)); writeFileSync(join(dir, 'duality_student_core_t1100.onnx.data'), ''); writeFileSync(join(dir, 'listen.onnx'), listener()); writeFileSync(join(dir, 'write-hear.onnx'), ear()); writeFileSync(join(dir, 'write-next.onnx'), hand());
  writeFileSync(join(dir, 'write-pieces.json'), JSON.stringify(Object.fromEntries([...LETTERS, 'Ġ'].map((c, i) => [c, i])))); writeFileSync(join(dir, 'write-settings.json'), JSON.stringify({ eos_token_id: END, decoder_start_token_id: START, no_timestamps_token_id: NO_MARKS, lang_to_id: { '<|en|>': EN }, task_to_id: { translate: TRANSLATE, transcribe: TRANSCRIBE }, suppress_tokens: [START, TRANSLATE, TRANSCRIBE, BEFORE, SILENT], begin_suppress_tokens: [END] }));
  writeFileSync(join(dir, 'letters.json'), JSON.stringify(Object.fromEntries([...SPECIAL, ...LETTERS].map((c, i) => [c, i])))); return dir;
}

const SR = 44100;
/** A band that plays below 800 Hz, and a singer who sings every letter as its tone at the given times. */
export function sungSong(seconds: number, words: Sung[], o: { voice?: number; music?: number } = {}) {
  const n = Math.round(seconds * SR), L = new Float32Array(n), R = new Float32Array(n), chords = [[131, 165, 196], [98, 123, 147], [110, 131, 165], [87, 110, 131]], level = o.music ?? 0.12;
  for (let i = 0; i < n; i++) { const t = i / SR, c = chords[Math.floor(t / 2) % 4], x = t % 2, e = Math.min(1, x / 0.02) * Math.min(1, (2 - x) / 0.05) * Math.min(1, (seconds - t) / 1.5), b = t % 0.5; L[i] = level * e * (Math.sin(2 * Math.PI * c[0] * t) + Math.sin(2 * Math.PI * c[1] * t)) + level * 2 * e * Math.sin(2 * Math.PI * 60 * b) * Math.exp(-b * 20); R[i] = level * e * (Math.sin(2 * Math.PI * c[2] * t) + Math.sin(2 * Math.PI * c[0] * t)) + level * 2 * e * Math.sin(2 * Math.PI * 60 * b) * Math.exp(-b * 20); }
  for (const [word, a, b] of words) { const ls = [...word.toLowerCase()].filter((c) => LETTERS.includes(c)), each = (b - a) / ls.length; ls.forEach((c, k) => { const s = a + k * each, e = s + each - (ls[k + 1] === c ? 0.045 : 0), f = tone(LETTERS.indexOf(c)); for (let i = Math.round(s * SR); i < Math.min(n, e * SR); i++) { const t = i / SR, v = (o.voice ?? 0.3) * Math.min(1, (t - s) / 0.004, (e - t) / 0.004) * Math.sin(2 * Math.PI * f * t); L[i] += v; R[i] += v; } }); }
  return { L, R, duration: seconds };
}
/** The same song and its music alone, with an instrument in both that plays louder than the singer, and just where the singer's letters are. */
export function withSolo(seconds: number, words: Sung[]) { const solo: Sung[] = phrase(0.5, Array.from({ length: seconds * 2 - 2 }, (_, i) => ['vexed', 'jumbo', 'quickly'][i % 3]).join(' ')), made = (sung: Sung[]) => { const a = sungSong(seconds, sung, { voice: 0.2, music: 0.08 }), b = sungSong(seconds, solo, { voice: 0.3, music: 0 }); return { L: a.L.map((v, i) => v + b.L[i]), R: a.R.map((v, i) => v + b.R[i]) }; }; return { song: made(words), music: made([]) }; }
export const writeSung = (file: string, seconds: number, words: Sung[], o = {}) => { const s = sungSong(seconds, words, o); writeWav(file, s.L, s.R); return file; };
