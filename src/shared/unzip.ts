/** Reads what is in a ZIP file. Nothing is unpacked, or even loaded, until it is asked for. Works on a file in the browser and on one that Node has opened as a Blob. */
export interface Packed { /** The bytes as they lie in the ZIP. */ raw: Blob; /** They still have to be inflated. */ deflated: boolean }

const MOST = 12, SOUND = /\.(?:mp3|wav|flac|m4a|ogg|opus|aac|aiff?)$/i;
/** The sound files in a ZIP that somebody hands in, or what is wrong with it. Their names only tell what they are. */
export function soundFiles<T>(all: Map<string, T>): { name: string; get: T }[] | string {
  const found = [...all].map(([path, get]) => ({ name: path.split('/').pop()!, get })).filter((x) => SOUND.test(x.name) && !x.name.startsWith('.'));
  return !found.length ? 'There are no sound files in this ZIP file.' : found.length > MOST ? `There are ${found.length} sound files in this ZIP file. Add the files of one version at a time.` : found;
}
export async function readZip(file: Blob, bad = () => new Error('This is not a ZIP file, or it is incomplete.')): Promise<Map<string, () => Promise<Packed>>> {
  const view = async (b: Blob, from: number, size: number) => { if (from < 0 || from + size > b.size) throw bad(); return new DataView(await b.slice(from, from + size).arrayBuffer()); };
  const size = Math.min(file.size, 65_557); if (size < 22) throw bad(); const end = await view(file, file.size - size, size); let at = size - 22; while (at >= 0 && end.getUint32(at, true) !== 0x06054b50) at--; if (at < 0) throw bad();
  let count = end.getUint16(at + 10, true), length = end.getUint32(at + 12, true), start = end.getUint32(at + 16, true);
  if (at >= 20 && end.getUint32(at - 20, true) === 0x07064b50) { const z = await view(file, Number(end.getBigUint64(at - 12, true)), 56); if (z.getUint32(0, true) !== 0x06064b50) throw bad(); count = Number(z.getBigUint64(32, true)); length = Number(z.getBigUint64(40, true)); start = Number(z.getBigUint64(48, true)); } // over 4 GB or 65,535 files
  const v = await view(file, start, length), out = new Map<string, () => Promise<Packed>>(), text = new TextDecoder();
  for (let p = 0, i = 0; i < count; i++) {
    if (p + 46 > v.byteLength || v.getUint32(p, true) !== 0x02014b50) throw bad(); const method = v.getUint16(p + 10, true), names = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), note = v.getUint16(p + 32, true); let packed = v.getUint32(p + 20, true), full = v.getUint32(p + 24, true), offset = v.getUint32(p + 42, true);
    const name = text.decode(new Uint8Array(v.buffer, p + 46, names)).normalize('NFC');
    for (let e = p + 46 + names, stop = e + extra; e + 4 <= stop; e += 4 + v.getUint16(e + 2, true)) if (v.getUint16(e, true) === 1) { let f = e + 4; if (full === 0xffffffff) { full = Number(v.getBigUint64(f, true)); f += 8; } if (packed === 0xffffffff) { packed = Number(v.getBigUint64(f, true)); f += 8; } if (offset === 0xffffffff) offset = Number(v.getBigUint64(f, true)); }
    if (!name.endsWith('/') && !name.startsWith('__MACOSX/')) out.set(name, async () => { const h = await view(file, offset, 30); if (h.getUint32(0, true) !== 0x04034b50 || (method !== 0 && method !== 8)) throw bad(); const from = offset + 30 + h.getUint16(26, true) + h.getUint16(28, true); return { raw: file.slice(from, from + packed), deflated: method === 8 }; });
    p += 46 + names + extra + note;
  }
  return out;
}
