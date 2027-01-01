/** The words of a sung cover. ACE Music writes them into its MP3 files, as they were given to it to sing. */
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { readId3, tagSize } from '../../shared/id3.ts';
import { parseLyrics, sungWords } from '../../shared/lyrics.ts';
import { fetchTo, withTemp } from './storage.ts';

export async function wordsIn(file: string): Promise<string> {
  const f = await open(file);
  try { const head = Buffer.alloc(10); await f.read(head, 0, 10, 0); const tag = Buffer.alloc(Math.min(tagSize(head), 16 * 2 ** 20)); await f.read(tag, 0, tag.length, 0); const t = sungWords(readId3(tag).lyrics ?? ''); return parseLyrics(t).length ? t : ''; } finally { await f.close(); }
}
export const wordsAt = (url: string) => withTemp(async (dir) => { const f = join(dir, 'words'); await fetchTo(url, f); return wordsIn(f); });
