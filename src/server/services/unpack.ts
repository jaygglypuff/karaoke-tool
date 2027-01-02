/** Takes the sound files out of an uploaded ZIP. */
import { createWriteStream, openAsBlob } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { readZip, soundFiles } from '../../shared/unzip.ts';
import { UserError } from '../util.ts';
import { sizeCap } from './storage.ts';

const broken = () => new UserError('This ZIP file is damaged or incomplete.');
export async function isZip(file: string) { const f = await open(file), b = Buffer.alloc(4); try { await f.read(b, 0, 4, 0); } finally { await f.close(); } return b.readUInt32LE() === 0x04034b50; }
/** The names in the ZIP only tell what a file is. It is stored under a number. */
export async function unpackSound(zip: string, dir: string): Promise<{ file: string; name: string }[]> {
  const all = soundFiles(await readZip(await openAsBlob(zip), broken)), out: { file: string; name: string }[] = []; if (typeof all === 'string') throw new UserError(all);
  for (const [i, { name, get }] of all.entries()) {
    const { raw, deflated } = await get(), file = join(dir, `${basename(zip)}-${i}`), from = Readable.fromWeb(raw.stream() as any);
    await (deflated ? pipeline(from, createInflateRaw(), sizeCap(), createWriteStream(file)) : pipeline(from, sizeCap(), createWriteStream(file))).catch((e) => { throw e instanceof UserError ? e : broken(); }); out.push({ file, name });
  }
  return out;
}
