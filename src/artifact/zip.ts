/** ZIP files: writing them, and reading back the ones this studio wrote (or a folder zipped again on a Mac or PC). */
import { downloadZip } from 'client-zip';
import { readZip } from '../shared/unzip.ts';
import { ApiError } from '../web/api.ts';

export interface Entry { name: string; input: Blob | string; lastModified?: Date }
export const zip = (files: Iterable<Entry> | AsyncIterable<Entry>): Promise<Blob> => downloadZip(files as Iterable<Entry>, { buffersAreUTF8: true }).blob();

/** The files in a ZIP. Nothing is loaded until it is asked for, so a large backup does not fill the memory. `bad` is what to say about a broken one. */
export const unzip = async (file: Blob, bad: string): Promise<Map<string, () => Promise<Blob>>> => new Map([...(await readZip(file, () => new ApiError(bad, 400, 'invalid')))].map(([name, get]) => [name, async () => { const { raw, deflated } = await get(); return deflated ? new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob() : raw; }]));
