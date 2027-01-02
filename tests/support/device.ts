/** A device with the artifact version on it, and the account its user shares between devices. The audio work is a stand-in; everything else is the real code. */
import { vi } from 'vitest';
import { parseLyrics, spreadWords } from '../../src/shared/lyrics.ts';
import { COMPARE_RATE } from '../../src/shared/parts.ts';
import type { Engine, Studied } from '../../src/artifact/engine.ts';
import { phrase, type Sung } from './singer.ts';
import { tagged } from './tags.ts';
import { sungSong } from './tiny-models.ts';

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
/** Claude's private storage as its contract describes it: whole documents, live listeners, nothing certain until confirmed. */
export class Account {
  docs = new Map<string, any>(); writes: { id: string; data: any }[] = []; refuse: string | null = null; certain = true; private ears = new Set<() => void>();
  private tell() { for (const f of this.ears) setTimeout(f, 1); }
  confirm() { this.certain = true; this.tell(); }
  put(id: string, data: any) { this.docs.set(id, copy(data)); this.tell(); }
  use(name: string) {
    if (name === 'user') return { id: async () => 'u1' }; if (name !== 'db') return null; const id = (p: string) => { const s = p.split('/'); if (s.length !== 4 || p.slice(0, 14) !== 'data/users/u1/') throw new TypeError(`wrong path ${p}`); return s[3]; };
    return {
      doc: (p: string) => { const i = id(p); return { set: async (data: any) => { await new Promise((r) => setTimeout(r, 2)); if (this.refuse) throw { code: this.refuse }; if (JSON.stringify(data).length > 262_144) throw { code: 'invalid_argument' }; this.writes.push({ id: i, data: copy(data) }); this.put(i, data); } }; },
      collection: (p: string) => { if (p !== 'data/users/u1') throw new TypeError(`wrong path ${p}`); return { onSnapshot: (next: (s: any) => void) => { const f = () => next({ docs: this.certain ? [...this.docs].map(([i, d]) => ({ id: i, exists: true, data: () => copy(d), metadata: { fromCache: false } })) : [], metadata: { fromCache: !this.certain } }); this.ears.add(f); setTimeout(f, 1); return () => this.ears.delete(f); } }; },
    };
  }
}
/**
 * A browser's database with a limit, as Chrome's was seen to behave: the space of a refused file stays taken until the next change that works,
 * and while more is taken than allowed, only deletions work.
 */
export class Disk {
  tables = new Map<string, Map<string, any>>(); room = Infinity; refused = 0; deny: (table: string, row: any) => boolean = () => false; private stuck = 0;
  private size = (row: any) => (row.data?.size ?? 0) + JSON.stringify(row).length;
  used() { let n = this.stuck; for (const t of this.tables.values()) for (const row of t.values()) n += this.size(row); return n; }
  rows = (table: string) => [...(this.tables.get(table)?.values() ?? [])];
  private db() {
    const clone = (x: any) => (x?.data ? { ...x } : structuredClone(x)), soon = (f: () => void) => { setTimeout(f, 0); };
    return { createObjectStore: (t: string) => { this.tables.set(t, new Map()); }, close() {}, transaction: (t: string) => {
      const x: any = { error: null }, rows = this.tables.get(t)!, done = (r: any, result?: unknown) => soon(() => { r.result = result; x.oncomplete?.(); });
      x.objectStore = () => ({
        get: (id: string) => { const r = {}; done(r, clone(rows.get(id))); return r; }, getAll: () => { const r = {}; done(r, [...rows.values()].map(clone)); return r; }, getAllKeys: () => { const r = {}; done(r, [...rows.keys()]); return r; },
        delete: (id: string) => { const r = {}; rows.delete(id); this.stuck = 0; done(r); return r; },
        put: (row: any) => { const r = {}, n = this.size(row), old = rows.has(row.id) ? this.size(rows.get(row.id)) : 0; if (this.deny(t, row) || this.used() - old + n > this.room) { this.refused++; this.stuck += row.data?.size ?? 0; soon(() => { x.error = new DOMException('full', 'QuotaExceededError'); x.onabort?.(); }); return r; } rows.set(row.id, clone(row)); this.stuck = 0; done(r); return r; },
      }); return x;
    } };
  }
  indexedDB = { open: () => { const r: any = {}, fresh = !this.tables.size; r.result = this.db(); setTimeout(() => { if (fresh) r.onupgradeneeded?.(); r.onsuccess?.(); }, 0); return r; } };
}
/** The word timer that the stand-in asks for, and the file that is it. */
const TIMER = { file: 'words.onnx', url: 'https://example.com/words.onnx', bytes: 5, sha256: '677220b4cfae1f3a130d1be3fbe74524fadb25b751fc9de7da8da3eb2e24c4ee' };
export const timerFile = (text = 'TIMER') => new File([text], 'words.onnx');
/** "Audio" that says what it is: its kind, its length and a name. */
export const audio = (ext: string, seconds: number, name: string, file = `${name}.${ext}`) => new File([`AUDIO|${ext}|${seconds}|${name}`], file, { type: '' });
/** A "video": its sound is what counts. */
export const film = (seconds: number, name: string, file = `${name}.mp4`) => new File([`VIDEO|${seconds}|${name}`], file);
/** What ACE Music hands out: the song with its singer, whose MP3 carries the words, and the two files of its split. Each take has a sound of its own. */
export const HEARD = '[Verse]\nMorning light is moving\nOver silver water\n\n[Chorus]\nGolden rivers carry home', SECONDS = 40;
export const sung = (take: number, o: { words?: string; name?: string; ext?: string } = {}) => { const ext = o.ext ?? 'mp3', body = Buffer.from(`AUDIO|${ext}|${SECONDS}|take${take}:song`); return new File([ext === 'mp3' ? new Uint8Array(tagged(body, { title: 'River Song', comment: 'Made with ACE Music; id=so_0123abcd', lyrics: o.words ?? HEARD })) : new Uint8Array(body)], o.name ?? `River Song (${take}).${ext}`); };
export const stem = (take: number, part: 'music' | 'voice', o: { ext?: string; late?: number; name?: string } = {}) => audio(o.ext ?? 'wav', SECONDS, `take${take}:${part}${o.late ? `@${o.late}` : ''}`, o.name ?? `${part === 'music' ? 'Instrumental' : 'Vocal'}.${o.ext ?? 'wav'}`);
const LINES: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(10, 'over silver water'), ...phrase(24, 'golden rivers carry home')], sounds = new Map<string, Float32Array>();
/** A shaker: without something in it that never repeats, no music can be told from itself a bar later. */
const shaker = (n: number) => { let h = Math.imul(n, 2654435761); h = Math.imul(h ^ (h >>> 15), 2246822519); return (((h ^ (h >>> 13)) >>> 0) / 2 ** 32 - 0.5) * 0.2; };
/** The sound of such a file. A second take is the same piece, played again: every beat a little earlier or later. */
function soundOf(name: string): Float32Array {
  const [, take, part, late] = name.match(/^take(\d+):(song|music|voice)(?:@([\d.]+))?/) ?? [, '0', 'music', '0'], made = sounds.get(name); if (made) return made; const s = sungSong(SECONDS, part === 'music' ? [] : LINES, part === 'voice' ? { music: 0 } : {}), x = new Float32Array(SECONDS * COMPARE_RATE);
  for (let i = 0; i < x.length; i++) { const t = i / COMPARE_RATE - Number(late ?? 0), a = Math.floor((t - (Number(take) - 1) * (0.5 + 0.35 * Math.sin(t / 3))) * 44100); x[i] = ((s.L[a] ?? 0) + (s.R[a] ?? 0)) / 2 + (part === 'voice' ? 0 : shaker(a)); } sounds.set(name, x); return x;
}
const MIME: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac' };
const studied = (seconds: number): Studied => ({ report: { durationSec: seconds, tempo: 120, tempoConfidence: 1, feel: 'straight', key: 'C major', keyConfidence: 1, chords: [{ start: 0, end: seconds, chord: 'C' }], progression: ['C', 'F'], sections: [{ start: 0, end: seconds, label: 'Verse', energy: 0.5 }], energy: [0.5, 0.6], dynamicRange: 8, loudness: -14, brightness: 0.5, percussiveness: 0.4, mood: ['warm'], arc: 'steady', vocalShare: 0.5 }, peaks: [0.1, 0.5], features: { beats: [] } as any });
export const standIn = (o: Partial<Engine> = {}): Engine => {
  const read = async (f: Blob) => { const text = await f.text(), [k, ext, sec, name] = text.slice(Math.max(0, text.indexOf('AUDIO|'))).split('|'); if (k !== 'AUDIO') throw Object.assign(new Error('Please choose an audio file: MP3, WAV, FLAC, M4A, OGG or AAC.'), {}); return { ext, sec: Number(sec), name }; };
  return {
    async identify(f) { const a = await read(f); return { ext: `.${a.ext}`, mime: MIME[a.ext], duration: a.sec, codec: a.ext, sampleRate: 44100, channels: 2 }; }, async picture() { return { mime: 'image/png', still: true, duration: null, width: 10, height: 10 }; },
    async study(f) { return studied((await read(f)).sec); }, async inspect(f) { return { ...studied((await read(f)).sec), qc: { verdict: 'pass', checks: [] } }; },
    async soundOf(f) { const [k, sec, name] = (await f.text()).split('|'); return k === 'VIDEO' ? new Blob([`AUDIO|mp3|${sec}|${name} sound ${crypto.randomUUID()}`]) : null; },
    async lift() { return 0; }, async raise(f, dB) { const a = await read(f), b = (ext: string) => new Blob([`AUDIO|${ext}|${a.sec}|${a.name} +${dB} dB`]); return { mp3: b('mp3'), wav: a.ext === 'mp3' ? null : b('wav') }; },
    async toMp3(f) { const a = await read(f); return new Blob([`AUDIO|mp3|${a.sec}|${a.name} copy ${crypto.randomUUID()}`]); }, // never twice the same bytes, like a real encoder on another machine
    async synchronize(i) { return { lines: parseLyrics(i.lyrics).map((l, n) => ({ id: crypto.randomUUID(), text: l.text, section: l.section, start: 5 + n * 4, end: 8 + n * 4, words: spreadWords(l.text, 5 + n * 4, 8 + n * 4), origin: 'estimated' as const, confidence: 0.5 })), method: 'stand-in', confidence: 0.5 }; },
    timer: TIMER, async sound(f) { return soundOf((await read(f)).name); },
    async time(i) { return { lines: parseLyrics(i.lyrics).map((l, n) => ({ id: crypto.randomUUID(), text: l.text, section: l.section, start: 6 + n * 5, end: 9 + n * 5, words: spreadWords(l.text, 6 + n * 5, 9 + n * 5), origin: 'voice' as const, confidence: 0.9 })), unsung: [], method: 'Timed on the singer of this version', confidence: 0.9 }; },
    async video(o2) { o2.onProgress(0.5); return { file: new Blob(['VIDEO']), mime: 'video/mp4', duration: o2.show.duration, thumbnail: new Blob(['JPEG']) }; }, ...o,
  };
};
export async function device(o: { account?: Account; engine?: Partial<Engine>; pause?: number; disk?: Disk } = {}) {
  vi.resetModules(); vi.stubGlobal('navigator', {}); vi.stubGlobal('BroadcastChannel', undefined); vi.stubGlobal('indexedDB', o.disk?.indexedDB); vi.stubGlobal('claude', o.account ? { use: async (n: string) => o.account!.use(n) } : undefined); // a module is one device: nothing is shared but the account
  const store = await import('../../src/artifact/store.ts'), { createStudio } = await import('../../src/artifact/studio.ts'), { startWorker } = await import('../../src/artifact/jobs.ts'), { startAccount } = await import('../../src/artifact/cloud.ts'), cloud = await import('../../src/artifact/cloud.ts'), backup = await import('../../src/artifact/backup.ts'), engine = standIn(o.engine);
  await store.open(); const studio = createStudio(engine); startWorker(engine); startAccount(o.pause ?? 30);
  const d = {
    store, cloud, backup, get: (path: string): Promise<any> => studio.request('GET', path), call: (method: string, path: string, body?: unknown): Promise<any> => studio.request(method, path, body), send: (path: string, f: File | File[], fields?: Record<string, string>): Promise<any> => studio.upload(path, f, undefined, fields),
    song: (id: string): Promise<any> => d.get(`/api/projects/${id}`), act: (id: string, action: string) => d.call('POST', '/api/projects/actions', { ids: [id], action }), account: () => store.getLists().account,
    async until(what: string, f: () => unknown, ms = 8000) { const t = Date.now(); for (;;) { const r = await f(); if (r) return r; if (Date.now() - t > ms) throw new Error(`Never happened: ${what}`); await new Promise((x) => setTimeout(x, 10)); } },
    /** A song as far as the user wants it, with everything done through the same addresses the screens use. */
    async make(as: { to?: 'source' | 'cover' | 'lyrics'; title?: string; auto?: boolean; ext?: string } = {}) {
      const title = as.title ?? 'River Song', { id } = await d.call('POST', '/api/projects', { song: { title, artist: 'Test Artist' }, auto: as.auto ?? true, rights: { basis: 'owner', confirmed: true } }); await d.send(`/api/projects/${id}/source`, audio('wav', 60, `${title} recording`)); await d.until('analyzed', async () => (await d.song(id)).status === 'awaiting_cover'); if (as.to === 'source') return id as string;
      await d.send(`/api/projects/${id}/covers/import`, audio(as.ext ?? 'wav', 61, `${title} instrumental`)); await d.until('the instrumental is checked', async () => ['awaiting_lyrics', 'awaiting_review'].includes((await d.song(id)).status)); if (as.to === 'cover') return id as string;
      await d.words(id, '[Verse]\nMorning light\nRivers run'); await d.until('finished', async () => ['completed', 'ready_to_render', 'awaiting_review'].includes((await d.song(id)).status)); return id as string;
    },
    words: async (id: string, body: string) => d.call('PUT', `/api/projects/${id}/lyrics`, { body, rightsConfirmed: true, version: store.getSong(id)?.lyrics?.version ?? 0 }),
  };
  return d;
}
