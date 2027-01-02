/** What becomes of files that are handed in together: a sung song, the same without its singer, the singer alone, or several songs. */
import { compareTakes, looksLikeVoice, stemRole, type Match } from './take.ts';

/** The files are compared as mono sound at this rate. */
export const COMPARE_RATE = 8000;
export interface Given { name: string; sound(): Promise<Float32Array> }
/** A version of the song, with its singer. `bare`: only its music alone is there to compare with. */
export interface SungVersion { no: number; sound(): Promise<Float32Array>; bare?: boolean }
/** A file by its number, and how many seconds it lies behind the song. */
export interface Placed { file: number; late: number }
/** One version: a new one, or new music for the one with this number. A song without music still has to be taken apart. */
export interface Part { version?: number; song?: number; music?: Placed; voice?: Placed }

/** `only` is the version that the files were dropped on. The answer is a text if they cannot be used: what is wrong with them. */
export async function sortFiles(files: Given[], versions: SungVersion[], only?: number): Promise<Part[] | string> {
  const known = new Map<object, Float32Array>(), hear = async (x: Given | SungVersion) => known.get(x) ?? known.set(x, await x.sound()).get(x)!;
  const against = async (song: Given | SungVersion, file: number) => compareTakes(await hear(song), await hear(files[file]), COMPARE_RATE), named = (i: number) => files[i].name;
  const roles: ('voice' | 'music' | 'song')[] = []; for (const f of files) roles.push(stemRole(f.name) ?? ((files.length > 1 || only !== undefined) && looksLikeVoice(await hear(f), COMPARE_RATE) ? 'voice' : 'song'));
  const all = (r: string) => roles.flatMap((x, i) => (x === r ? [i] : [])), songs = all('song'), musics = all('music'), voices = all('voice'), [v] = voices; let [m] = musics;
  if (musics.length > 1 || voices.length > 1) return `There is more than one ${musics.length > 1 ? 'instrumental' : 'file with only the singer'} here. Add the files of one version at a time.`;
  if (m === undefined && v !== undefined && songs.length === 1 && !(await compareTakes(await hear(files[songs[0]]), await hear(files[v]), COMPARE_RATE))) m = songs.pop()!; // the singer is not in it, so it is the music
  const lone = () => `${named(v)} is only the singer. Add the file with the music alone as well.`, sings = () => `${named(m)} still has the singer in it. Choose the file with the music alone.`;
  const bare = (x: Given | SungVersion) => 'bare' in x && !!x.bare, asLong = async () => Math.abs((await hear(files[m])).length - (await hear(files[v])).length) <= COMPARE_RATE; // files of one split lie alike
  const placed = async (song: Given | SungVersion, f: Match): Promise<Part> => { const step = (x: Match) => (Math.abs(x.late) < 0.001 ? 0 : x.late), voice = v === undefined ? null : bare(song) ? (await asLong() ? { ...f, exact: true } : null) : await against(song, v); return { music: { file: m, late: step(f) }, ...(voice?.exact ? { voice: { file: v, late: step(voice) } } : {}) }; };

  const target = versions.find((x) => x.no === only);
  if (target) {
    if (m === undefined) { if (songs.length > 1) return 'Add one instrumental at a time.'; if (!songs.length) return lone(); m = songs[0]; }
    const f = await against(target, m); if (!f) return `${named(m)} is not from version ${target.no}. It is another recording, so the words would not fit it. Use the files that were made from this version, or add yours as a new version.`; return f.same && !bare(target) ? sings() : [{ version: target.no, ...(await placed(target, f)) }];
  }
  if (m === undefined) return v === undefined ? songs.map((song) => ({ song })) : songs.length ? `There is no file with the music alone. ${lone()}` : lone();
  if (songs.length > 1) return 'Add the files of one version at a time.';
  if (songs.length) { const f = await against(files[songs[0]], m); return !f ? `${named(m)} and ${named(songs[0])} are not from the same recording.` : f.same ? sings() : [{ song: songs[0], ...(await placed(files[songs[0]], f)) }]; }
  for (const x of versions) { const f = await against(x, m); if (f) return f.same && !bare(x) ? sings() : [{ version: x.no, ...(await placed(x, f)) }]; }
  if (v === undefined) return [{ song: m }]; if (!(await asLong())) return `${named(m)} and ${named(v)} are not equally long, so they do not belong together.`;
  return [{ music: { file: m, late: 0 }, voice: { file: v, late: 0 } }];
}
