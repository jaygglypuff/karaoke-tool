/** Everything the artifact version remembers. It is kept in this browser (IndexedDB) and shared by all its tabs. */
import { ApiError } from '../web/api.ts';
import type { Design } from '../shared/design.ts';
import type { Features } from '../shared/dsp.ts';
import type { Line, Qc, Report, Status } from '../shared/types.ts';

export interface Asset { id: string; kind: 'source' | 'import' | 'instrumental' | 'sung' | 'voice' | 'video' | 'preview' | 'thumbnail' | 'background' | 'logo'; filename: string; mime: string; bytes: number; duration_sec: number | null; /** `late`: how many seconds the file lies behind the song it was made from. `video`: the name of the video that this sound comes from, and its mark. */ meta: Record<string, any>; sha256: string; created_at: string }
export interface Prompt { id: string; name: string; caption: string; exclusions: string; reasoning: string; author: 'studio' | 'claude' | 'you'; reference_mode: 'score' | 'audio'; favorite: boolean; created_at: string }
export interface Cover {
  id: string; version_no: number; /** 'sung': it still has its singer, and waits for its split files. */ status: 'queued' | 'sung' | 'ready' | 'failed'; approved_at: string | null; source_asset_id: string; prompt_id: string; caption: string; reference_mode: string; mp3_asset_id: string | null; lossless_asset_id: string | null; duration_sec: number | null; qc: Qc | null; warnings: string[]; error: string | null; origin: 'import'; created_at: string;
  /** With the singer, and the singer alone. */ sung_asset_id: string | null; voice_asset_id: string | null; /** What is sung, as its file says. */ words: string; /** The music was split off by another program. */ split_by: 'stems' | null;
  /** The music as it was handed in. */ import: { assetId: string; sha256: string } | null; /** By how many dB it was made louder after that. Kept, so that the same file becomes the same on another device. */ lift?: number;
  /** Other music that is being checked. Until it is found good, the version keeps everything it has. */ next?: { assetId: string; sha256: string; voiceId: string | null; words: string };
}
export interface Render { id: string; cover_id: string; kind: 'full' | 'preview'; status: 'queued' | 'rendering' | 'done' | 'failed' | 'superseded'; spec: Design; video_asset_id: string | null; thumbnail_asset_id: string | null; error: string | null; created_at: string }
export interface Job { id: string; type: 'analyze' | 'arrange' | 'cover' | 'sync' | 'render' | 'preview'; status: 'queued' | 'running' | 'failed'; error: string | null; attempts: number; payload: { coverId?: string; renderId?: string; preference?: string; instruction?: string }; created_at: string }
export interface Sync { lyrics_version: number; lines: Line[]; /** Lines that the singer leaves out. */ unsung: string[]; method: string; confidence: number; version: number }
/** One song with everything that belongs to it, except the files themselves. */
export interface Song {
  id: string; name: string; status: Status; status_note: string | null; auto: boolean; paused: boolean; cancelled: boolean; favorite: boolean; archived: boolean; tags: string[]; priority: number; position: number; settings: Record<string, any>; rights: Record<string, any> | null;
  song: { title: string; artist: string; album: string | null; year: number | null; version: string | null; genre: string | null; writers: string | null; about: string | null; links: string[] };
  source_asset_id: string | null; prompt_id: string | null; cover_id: string | null; assets: Record<string, Asset>; analyses: Record<string, { /** Nothing, if only the picture of its sound is needed. */ report: Report | null; peaks: number[] }>; prompts: Prompt[]; covers: Cover[];
  lyrics: { body: string; source: string; rights_note: string | null; reviewed: boolean; version: number } | null; syncs: Record<string, Sync>; design: { doc: Design; version: number } | null; renders: Render[]; jobs: Job[]; created_at: string; updated_at: string;
  /** When its text last changed. It only ever grows, so a wrong clock on one device cannot hide a later edit. */
  changed: number;
  /** Files that are on another device: the song came from there without them. */
  away?: string[];
  /** When a backup brought it back to this device. */
  restored?: number;
}
/** The files of a version that is done. */
export const filesOf = (c: Cover) => [c.mp3_asset_id, c.lossless_asset_id, c.sung_asset_id, c.voice_asset_id];
/** What a song is apart from its files and the work on them. This part can follow the user to other devices. */
export type Text = Omit<Song, 'status' | 'status_note' | 'analyses' | 'renders' | 'jobs' | 'updated_at' | 'changed' | 'away' | 'restored'>;
export function textOf(s: Song): Text {
  const { status: _s, status_note: _n, analyses: _a, renders: _r, jobs: _j, updated_at: _u, changed: _c, away: _w, restored: _b, ...text } = s, covers = s.covers.filter((c) => c.mp3_asset_id && c.status !== 'failed').map(({ next: _, ...c }) => ({ ...c, status: 'ready' as const, error: null })), used = new Set([s.source_asset_id, ...covers.flatMap(filesOf)]);
  return { ...text, covers, assets: Object.fromEntries(Object.entries(s.assets).filter(([k]) => used.has(k))) };
}
export interface Notice { id: string; kind: string; title: string; body: string | null; project_id: string | null; read_at: string | null; created_at: string }
interface Lists { prefs: Record<string, any>; templates: { id: string; name: string; doc: Design; created_at: string }[]; media: Asset[]; notices: Notice[]; /** Deleted songs, and when. */ gone: Record<string, number>; /** How the copy in the user's account is doing. */ account?: 'on' | 'waiting' | 'full' | 'off' }
const EMPTY: Lists = { prefs: {}, templates: [], media: [], notices: [], gone: {} };
type FileRow = { id: string; type: string; data: Blob | ArrayBuffer; at: number };

// ---- the database, or plain memory where a browser refuses one ----
const TABLES = ['songs', 'files', 'features', 'lists'] as const; type Table = (typeof TABLES)[number];
let db: IDBDatabase | null = null; const memory = new Map<string, any>();
/** False when nothing survives closing the page. */
export const lasting = () => !!db;
const connect = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('cover-studio', 1); r.onupgradeneeded = () => { for (const t of TABLES) r.result.createObjectStore(t, { keyPath: 'id' }); }; r.onerror = () => no(r.error); r.onblocked = () => no(new Error('blocked'));
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); };
});
const full = (e: unknown) => ((e as DOMException)?.name === 'QuotaExceededError' ? new ApiError('This browser has no room left for more files. Save a backup and delete songs you have finished, or free some space on this device.', 507, 'full') : (e as Error) ?? new Error('The browser could not save this.'));
export const noRoom = (e: unknown) => (e as ApiError | undefined)?.code === 'full';
async function run<T>(t: Table, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, again = true): Promise<T> {
  let x: IDBTransaction; try { x = db!.transaction(t, mode); } catch (e) { if (!again) throw e; db = await connect(); return run(t, mode, fn, false); } // the browser closed the connection, for example while the computer slept
  return new Promise<T>((ok, no) => { const r = fn(x.objectStore(t)); x.oncomplete = () => ok(r.result); x.onabort = () => no(full(x.error)); x.onerror = () => no(full(x.error ?? r.error)); });
}
const key = (t: Table, id: string) => `${t}/${id}`;
const read = async <T>(t: Table, id: string): Promise<T | undefined> => (db ? run(t, 'readonly', (s) => s.get(id)) : structuredClone(memory.get(key(t, id))));
const write = async (t: Table, v: { id: string }): Promise<void> => {
  if (!db) { memory.set(key(t, v.id), t === 'files' ? v : structuredClone(v)); return; }
  try { await run(t, 'readwrite', (s) => s.put(v)); } catch (e) { if (noRoom(e)) await erase(t, '-').catch(() => {}); throw e; } // Chrome goes on counting a refused file until the next change that works, and with no room left only a deletion works
};
const erase = async (t: Table, id: string): Promise<void> => { if (db) await run(t, 'readwrite', (s) => s.delete(id)); else memory.delete(key(t, id)); };
const everything = async <T>(t: Table): Promise<T[]> => (db ? run(t, 'readonly', (s) => s.getAll()) : [...memory].filter(([k]) => k.startsWith(`${t}/`)).map(([, v]) => structuredClone(v)));

/** One change at a time to the same thing, across all tabs. */
const line = new Map<string, Promise<unknown>>();
export function alone<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) return navigator.locks.request(`cover-studio/${name}`, fn) as Promise<T>;
  const p = (line.get(name) ?? Promise.resolve()).then(fn, fn); line.set(name, p.catch(() => {})); return p;
}

// ---- telling the screen, here and in other tabs ----
export type Message = { t: 'project'; id: string } | { t: 'progress'; id: string; job: string; progress: number; message: string } | { t: 'lists' };
const ears = new Set<(m: Message) => void>(), channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('cover-studio');
export const listen = (f: (m: Message) => void) => { ears.add(f); return () => { ears.delete(f); }; };
export function tell(m: Message, away = true) { for (const f of ears) f(m); if (away) channel?.postMessage(m); }

// ---- songs. `songs` holds what was last saved; nobody changes these objects, they are replaced. ----
const songs = new Map<string, Song>(); let lists = structuredClone(EMPTY);
export const allSongs = () => [...songs.values()], getSong = (id: string) => songs.get(id), getLists = () => lists;
export const missing = () => new ApiError('Song not found.', 404, 'not_found');
/** Reads the newest state, changes it and saves it as one step. Returning false leaves it as it was. Files that the song no longer names go afterwards. */
export async function edit(id: string, fn: (s: Song) => void | false): Promise<Song> {
  return alone(`song/${id}`, async () => {
    const s = await read<Song>('songs', id); if (!s) throw missing(); const before = JSON.stringify(textOf(s)), had = Object.keys(s.assets); if (fn(s) === false) return s; if (JSON.stringify(textOf(s)) !== before) s.changed = Math.max(Date.now(), (s.changed ?? 0) + 1);
    await write('songs', s); songs.set(id, s); for (const x of had) if (!s.assets[x]) await dropFile(x).catch(() => {}); tell({ t: 'project', id }); return s;
  });
}
export async function addSong(s: Song) { await alone(`song/${s.id}`, async () => { await write('songs', s); songs.set(s.id, s); }); tell({ t: 'project', id: s.id }); }
/** Saves a song as it came from elsewhere. `fn` sees what is here now; null leaves that alone. */
export async function receive(id: string, fn: (mine: Song | undefined) => Song | null) {
  if (await alone(`song/${id}`, async () => { const s = fn(await read<Song>('songs', id)); if (!s) return false; await write('songs', s); songs.set(id, s); return true; })) tell({ t: 'project', id });
}
export async function dropSong(id: string) {
  const s = await alone(`song/${id}`, async () => { const x = await read<Song>('songs', id); if (x) await erase('songs', id); songs.delete(id); return x; }); if (!s) return;
  for (const a of Object.keys(s.assets)) await dropFile(a); tell({ t: 'project', id });
}
/** What counts although there was no room to save it. It is saved together with the next change that fits. */
let owed: ((l: Lists) => void)[] = [];
const readLists = async () => { const l: Lists = { ...structuredClone(EMPTY), ...(await read<Lists & { id: string }>('lists', 'all')) }; for (const f of owed) f(l); return l; };
/** With `must`, the change counts even if there is no room to save it now. */
export async function editLists(fn: (l: Lists) => void, must = false): Promise<Lists> {
  return alone('lists', async () => {
    const l = await readLists(); fn(l); try { await write('lists', { ...l, id: 'all' } as Lists & { id: string }); owed = []; } catch (e) { if (!must || !noRoom(e)) throw e; owed.push(fn); } lists = l; tell({ t: 'lists' }); return l;
  });
}
/** Deleting has to work above all when there is no room left. Then the files go first, and the note about it is saved when it fits. */
export async function clear(note: (l: Lists) => void, drop: () => Promise<void>) { try { await editLists(note); } catch (e) { if (!noRoom(e)) throw e; await drop(); await editLists(note, true); } await drop(); }

// ---- files. A file is saved before the song that names it, so a song never points to nothing. ----
const urls = new Map<string, string>(); let present = new Set<string>();
/** Whether the file itself is in this browser. */
export const has = (id: string | null | undefined) => !!id && present.has(id);
const count = async () => { present = new Set(db ? ((await run('files', 'readonly', (s) => s.getAllKeys())) as string[]) : [...memory.keys()].filter((k) => k.startsWith('files/')).map((k) => k.slice(6))); };
export const fileUrl = (id: string) => urls.get(id) ?? '';
const PIECE = 16 * 2 ** 20;
/** In a private window, a browser keeps only a pointer to a file that the user picked. The song needs its own copy, or it falls silent once they tidy up their downloads. */
async function own(file: Blob, type: string): Promise<Blob> { if (!(file instanceof File)) return file.type === type ? file : new Blob([file], { type }); const parts: Blob[] = []; for (let at = 0; at < file.size; at += PIECE) parts.push(new Blob([await file.slice(at, at + PIECE).arrayBuffer()])); return new Blob(parts, { type }); }
export async function putFile(id: string, file: Blob, mime: string): Promise<void> {
  const data = await own(file, mime), row: FileRow = { id, type: mime, data, at: Date.now() };
  await write('files', row).catch(async (e) => { if ((e as DOMException).name !== 'DataCloneError') throw e; await write('files', { ...row, data: await data.arrayBuffer() } as FileRow); }); present.add(id); // some private windows cannot store a Blob
}
/** Recognises a file that is added again on another device. */
/** For a video, which can be too big to be read as a whole: its size, its start and its end. */
export const brief = (f: Blob) => mark(new Blob([`${f.size}|`, f.slice(0, 2 ** 20), f.slice(-(2 ** 20))]));
export const mark = async (f: Blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('');
export async function getFile(id: string): Promise<Blob | null> { const f = await read<FileRow>('files', id); return f ? (f.data instanceof Blob ? f.data : new Blob([f.data], { type: f.type })) : null; }
export async function dropFile(id: string) { await erase('files', id); await erase('features', id); present.delete(id); const u = urls.get(id); if (u) { URL.revokeObjectURL(u); urls.delete(id); } }
/** Players and pictures need an address at once, so it is made before the screen hears about the file. */
export const expose = (ids: (string | null | undefined)[]) => Promise.all(ids.map(async (id) => { if (!id || urls.has(id)) return; const f = await getFile(id).catch(() => null); if (f && !urls.has(id)) urls.set(id, URL.createObjectURL(f)); }));
export const putFeatures = (id: string, f: Features) => write('features', { id, ...f } as Features & { id: string });
export const getFeatures = (id: string) => read<Features>('features', id);

export async function open(): Promise<void> {
  try { db = await connect(); } catch { db = null; }
  for (const s of await everything<Song>('songs')) songs.set(s.id, s); lists = await readLists(); await count();
  if (channel) channel.onmessage = async ({ data: m }: MessageEvent<Message>) => {
    if (m.t === 'project') { const s = await read<Song>('songs', m.id); if (s) songs.set(m.id, s); else songs.delete(m.id); } else if (m.t === 'lists') lists = await readLists();
    if (m.t !== 'progress') await count(); tell(m, false);
  };
}
/** The word timer: one file for all songs, added once by the user. */
export const TIMER = 'timer';
const named = () => new Set([TIMER, ...allSongs().flatMap((s) => Object.keys(s.assets)), ...lists.media.map((a) => a.id)]);
/** Files saved for something that then could not be saved itself. */
export async function takeBack(ids: string[]) { const used = named(); for (const id of ids) if (!used.has(id)) await dropFile(id).catch(() => {}); }
/** Files nobody points to any more, left by a page that closed half-way. Recent ones may belong to an upload in another tab. */
export async function sweep() {
  const used = named(), ids = [...present];
  for (const id of ids) if (!used.has(id)) { const f = await read<FileRow>('files', id); if (f && Date.now() - f.at > 86_400_000) await dropFile(id); }
}
