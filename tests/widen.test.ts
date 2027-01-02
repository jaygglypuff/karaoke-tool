/** Models that were made for graphics chips, calculated by a processor. */
import { afterAll, expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openWide, widened } from '../src/server/services/widen.ts';
import { halfAsPrecise, tinyModels } from './support/tiny-models.ts';

const dir = mkdtempSync(join(tmpdir(), 'kcs-widen-')); afterAll(() => rmSync(dir, { recursive: true, force: true }));
const X = Float32Array.of(1 / 3, 1 / 7, 1 / 11), Y = [X[0] + 0.25, X[1] / 2, X[2] * 2 + 3]; let n = 0;
/** Whether its answers are right, and whether numbers are still turned every time it runs. */
const look = async (open: (o: InferenceSession.SessionOptions) => Promise<InferenceSession>) => { const ready = join(dir, `ready${++n}.onnx`), s = await open({ optimizedModelFilePath: ready, logSeverityLevel: 3 }), y = (await s.run({ x: new Tensor('float32', X, [3]) })).y.data as Float32Array; await s.release(); return { exact: Y.every((v, i) => Math.abs(v - y[i]) < 5e-7), turns: readFileSync(ready).includes('Cast') }; };
test('a model with 16-bit numbers turns its weights only once, when it is opened, and calculates in 32 bits. The weights come from the same files', async () => {
  const file = halfAsPrecise(dir); expect((await look((o) => InferenceSession.create(file, o))).turns, 'as it stands').toBe(true); expect(await look((o) => openWide(file, o))).toEqual({ exact: true, turns: false });
});
test('a model that has no such numbers stays as it is', () => { const plan = readFileSync(join(tinyModels(join(dir, 'models')), 'listen.onnx')); expect(Buffer.compare(Buffer.from(widened(plan)), plan)).toBe(0); });
