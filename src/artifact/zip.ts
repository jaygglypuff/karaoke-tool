/** ZIP files: writing them, and reading back the ones this studio wrote (or a folder zipped again on a Mac or PC). */
import { downloadZip } from 'client-zip';
import { ApiError } from '../web/api.ts';

export interface Entry { name: string; input: Blob | string; lastModified?: Date }
export const zip = (files: Iterable<Entry> | AsyncIterable<Entry>): Promise<Blob> => downloadZip(files as Iterable<Entry>, { buffersAreUTF8: true }).blob();

const bad = () => new ApiError('This is not a ZIP file from the studio, or it is incomplete.', 400, 'invalid');
const view = async (b: Blob, from: number, size: number) => { if (from < 0 || from + size > b.size) throw bad(); return new DataView(await b.slice(from, from + size).arrayBuffer()); };
/** The files in a ZIP. Nothing is loaded until it is asked for, so a large backup does not fill the memory. */
export async function unzip(file: Blob): Promise<Map<string, () => Promise<Blob>>> {
  const size = Math.min(file.size, 65_557); if (size < 22) throw bad(); const end = await view(file, file.size - size, size); let at = size - 22; while (at >= 0 && end.getUint32(at, true) !== 0x06054b50) at--; if (at < 0) throw bad();
  let count = end.getUint16(at + 10, true), length = end.getUint32(at + 12, true), start = end.getUint32(at + 16, true);
  if (at >= 20 && end.getUint32(at - 20, true) === 0x07064b50) { const z = await view(file, Number(end.getBigUint64(at - 12, true)), 56); if (z.getUint32(0, true) !== 0x06064b50) throw bad(); count = Number(z.getBigUint64(32, true)); length = Number(z.getBigUint64(40, true)); start = Number(z.getBigUint64(48, true)); } // over 4 GB or 65,535 files
  const v = await view(file, start, length), out = new Map<string, () => Promise<Blob>>(), text = new TextDecoder();
  for (let p = 0, i = 0; i < count; i++) {
    if (p + 46 > v.byteLength || v.getUint32(p, true) !== 0x02014b50) throw bad(); const method = v.getUint16(p + 10, true), names = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), note = v.getUint16(p + 32, true); let packed = v.getUint32(p + 20, true), full = v.getUint32(p + 24, true), offset = v.getUint32(p + 42, true);
    const name = text.decode(new Uint8Array(v.buffer, p + 46, names)).normalize('NFC');
    for (let e = p + 46 + names, stop = e + extra; e + 4 <= stop; e += 4 + v.getUint16(e + 2, true)) if (v.getUint16(e, true) === 1) { let f = e + 4; if (full === 0xffffffff) { full = Number(v.getBigUint64(f, true)); f += 8; } if (packed === 0xffffffff) { packed = Number(v.getBigUint64(f, true)); f += 8; } if (offset === 0xffffffff) offset = Number(v.getBigUint64(f, true)); }
    if (!name.endsWith('/') && !name.startsWith('__MACOSX/')) out.set(name, async () => { const h = await view(file, offset, 30); if (h.getUint32(0, true) !== 0x04034b50) throw bad(); const from = offset + 30 + h.getUint16(26, true) + h.getUint16(28, true), raw = file.slice(from, from + packed); if (method === 0) return raw; if (method !== 8) throw bad(); return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob(); });
    p += 46 + names + extra + note;
  }
  return out;
}
