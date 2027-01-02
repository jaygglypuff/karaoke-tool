/** The models that take the singer out, write down the words and time them. They are free to use, run on this server and send nothing anywhere. */
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { env } from '../env.ts';

export interface ModelFile { file: string; url: string; bytes: number; sha256: string }
/** A Mel-Band RoFormer ("Duality" by Aname, brought into this form by musetric) separates the singer from everything else. Apache 2.0 licence. The second file holds its weights, and the first one looks for it under this name. */
const DUALITY = 'https://huggingface.co/musetric/aname-mel-band-roformer-duality-onnx/resolve/670e4f761511b1d1023d676dacc3005c0b536a0e/';
export const SPLITTER: ModelFile[] = [
  { file: 'duality_core_t1100.onnx', url: `${DUALITY}duality_core_t1100.onnx`, bytes: 7_306_315, sha256: '1ae7a97c87d854cc27259a5be5115adfe8e44d046390819a6b2fe259465f5a77' },
  { file: 'duality_core_t1100.onnx.data', url: `${DUALITY}duality_core_t1100.onnx.data`, bytes: 456_274_828, sha256: 'ba2a1daacde1608a57564c7bb24a3efe2f50388b2168143044019a6cbe3f21c6' },
];
/** The same made smaller, by musetric, who taught it with the big one. It needs a quarter of the time and takes the singer out a little less cleanly: good enough to make out their words, which is all it is used for. Apache 2.0 licence. */
const STUDENT = 'https://huggingface.co/musetric/mel-band-roformer-duality-student-onnx/resolve/741b477ba585290d0a5ca6310ad44230be544c62/';
export const QUICK: ModelFile[] = [
  { file: 'duality_student_core_t1100.onnx', url: `${STUDENT}duality_student_core_t1100.onnx`, bytes: 5_539_495, sha256: '0198c50e408bf040522aa1b12042628e3218c61c958f06fdc9bb1aad9465a594' },
  { file: 'duality_student_core_t1100.onnx.data', url: `${STUDENT}duality_student_core_t1100.onnx.data`, bytes: 213_244_940, sha256: 'd7bea7fae93748cbc210208b8b9728dc274e1cc9e0bdad852ad08294ee1c335b' },
];
/** omniASR knows the letters of about 1,600 languages. Apache 2.0 licence. */
export const LISTENER: ModelFile = { file: 'listen.onnx', url: 'https://huggingface.co/SajayR/omniasr-ctc-300m-forced-aligner/resolve/3bf7ccf2e5215a7ae70e3d64442732c6cbdde945/onnx/model_quantized.onnx', bytes: 366_697_972, sha256: 'd71a6b19e0a5300682653028bb20552984ca96f23a0b827a641e6b88a4468716' };
export const LETTERS: ModelFile = { file: 'letters.json', url: 'https://huggingface.co/SajayR/omniasr-ctc-300m-forced-aligner/resolve/3bf7ccf2e5215a7ae70e3d64442732c6cbdde945/vocab.json', bytes: 134_444, sha256: '13692bf30ce4491ff583b72b469a4ee7f6196d5c286136f7f7024dbbd9e44b7c' };

/** Whisper large-v3-turbo by OpenAI, in 4 bit (brought into this form by onnx-community), writes down what is sung, in about a hundred languages. MIT licence. One file listens, one finds the next piece of text, and the other two say what its pieces stand for. */
const WHISPER = 'https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/20ccdf3fb3c2a33b7f66a4da0ce50b4b1c2db0c0/';
export const WRITER: ModelFile[] = [
  { file: 'write-hear.onnx', url: `${WHISPER}onnx/encoder_model_q4.onnx`, bytes: 424_942_775, sha256: '7e64b20dd7b556cb7a2c1c65d9fbf31af985323c006f993d2a9dd10083547d78' },
  { file: 'write-next.onnx', url: `${WHISPER}onnx/decoder_model_merged_q4.onnx`, bytes: 334_147_222, sha256: '8b933ac24074a24a1635084d06a4ed37e387ef22d980f184a5fc27418e9ceeb8' },
  { file: 'write-pieces.json', url: `${WHISPER}vocab.json`, bytes: 1_036_558, sha256: 'e2aa043ef015641d363d8288e7c241c85e36a5c761fb303598e0710233344387' },
  { file: 'write-settings.json', url: `${WHISPER}generation_config.json`, bytes: 3_897, sha256: '16f95291d2f47c944d3c2b19390bba7965666555c1ea2a0bdc850d1fab45612f' },
];

const there = (f: string) => access(f).then(() => true, () => false), busy = new Map<string, Promise<string>>();
/** The path of a model. One that did not come with the installation is downloaded the first time, and used only if it is exactly the expected file. */
export async function ensureModel(m: ModelFile | ModelFile[], tries = 3, into = join(env.dataDir, 'models')): Promise<string> {
  const all = [m].flat(); for (const d of [env.modelsDir, into]) if ((await Promise.all(all.map((f) => there(join(d, f.file))))).every(Boolean)) return join(d, all[0].file);
  for (const f of all) if (!(await there(join(into, f.file)))) await fetchOnce(f, tries, join(into, f.file)); return join(into, all[0].file);
}
function fetchOnce(m: ModelFile, tries: number, target: string): Promise<string> {
  const now = busy.get(target) ?? (async () => { for (let n = 1; ; n++) try { return await download(m, target); } catch (e) { if (n >= tries) throw e; await new Promise((r) => setTimeout(r, 2000 * n)); } })().finally(() => busy.delete(target)); busy.set(target, now); return now;
}
async function download(m: ModelFile, target: string): Promise<string> {
  await mkdir(join(target, '..'), { recursive: true }); const part = `${target}.${randomUUID()}.part`, h = createHash('sha256'); let n = 0;
  try {
    try {
      const r = await fetch(m.url, { signal: AbortSignal.timeout(900_000) }); if (!r.ok || !r.body) throw new Error(`the site answered ${r.status}`);
      await pipeline(r.body as any, new Transform({ transform(b, _e, cb) { n += b.length; h.update(b); cb(n > m.bytes ? new Error('it is too long') : null, b); } }), createWriteStream(part));
    } catch (e) { throw new Error(`A file the studio needs for its work on the singer could not be downloaded: ${(e as Error).message}.`); }
    if (n !== m.bytes || h.digest('hex') !== m.sha256) throw new Error(`The download of ${m.file} is not the expected file, so it was thrown away.`); await rename(part, target); return target;
  } finally { await rm(part, { force: true }); }
}
