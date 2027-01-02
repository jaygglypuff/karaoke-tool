/** What Claude's own app offers the page around it. All of it can be missing: a song can be made without any of this. */
import { ApiError, refresh } from '../web/api.ts';
import { ARRANGER, ArrangementOut, arrangerRequest, type Arrangement, type ArrangeInput } from '../shared/arrange.ts';
import { withoutExt } from '../shared/names.ts';
import { STYLE_ROOM } from '../shared/style.ts';
import { zip } from './zip.ts';

type Problem = { code?: string; reason?: string; message?: string };
export interface Doc { exists: boolean; id: string; data(): any; metadata: { fromCache: boolean } }
interface Collection { onSnapshot(next: (s: { docs: Doc[]; metadata: { fromCache: boolean } }) => void, error?: (e: Problem) => void): () => void }
export interface Db { doc(path: string): { set(v: object): Promise<unknown>; delete(): Promise<unknown>; get(): Promise<Doc> }; collection(path: string): Collection }
interface Sample { json(input: string, o?: object): Promise<unknown> }
interface Downloads { save(f: { filename: string; data: Blob }): Promise<{ status: string }> }
interface Host { use(name: string): Promise<any> }
const host = (globalThis as { claude?: Host }).claude, use = <T>(name: string): Promise<T | null> => (host?.use ? Promise.resolve(host.use(name)).catch(() => null) : Promise.resolve(null));
/** False when the page is open outside Claude: then nothing below exists. */
export const hosted = !!host?.use;

// ---- writing an arrangement, on the plan of whoever is looking at the page ----
let sample: Sample | null = null; void use<Sample>('sample').then((s) => { if (s) { sample = s; void refresh('/api/status'); } });
export const canWrite = () => !!sample;
const NEVER = ['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'];
const SAY: Record<string, string> = { rate_limited: 'Claude is busy with earlier requests. Try again in a minute.', session_expired: 'Your Claude session has ended. Sign in again, then try once more.', refused: 'Claude declined to write this one. Change your instruction and try again.' };
/** Call this from a click: the first time, Claude's app asks the user for permission. */
export async function write(i: ArrangeInput): Promise<Arrangement> {
  try {
    const r = ArrangementOut.safeParse(await sample!.json(`${ARRANGER}\n\n${arrangerRequest(i)}\n\nReply with only a JSON object with these four string fields:\n{"name": "two to four words naming the direction", "caption": "the production description, in English, 500 to ${STYLE_ROOM} characters", "exclusions": "comma-separated things to avoid", "reasoning": "one or two plain sentences telling the user why this suits this song"}`, { cache: false }));
    if (!r.success || r.data.caption.trim().length < 20) throw { code: 'invalid_json' }; const o = r.data; return { name: o.name.trim().slice(0, 80) || 'Written by Claude', caption: o.caption.trim().slice(0, 1800), exclusions: o.exclusions.trim().slice(0, 400), reasoning: o.reasoning.trim().slice(0, 600), author: 'claude' };
  } catch (e) {
    const { code = '', reason } = e as Problem; if (NEVER.includes(code)) { sample = null; void refresh('/api/status'); throw new ApiError(`Claude may not write in this page, so the built-in writer is used.${code === 'not_granted' ? ' Reload the page to be asked again.' : ''}`, 403, code); }
    throw new ApiError(reason === 'usage_limit' ? 'You have reached your Claude usage limit for now. The built-in writer still works: leave the instruction empty.' : SAY[code] ?? 'Claude did not give a usable answer. Please try again.', 502, code);
  }
}

// ---- handing files to the user ----
const downloads = use<Downloads>('downloads'), DIRECT = /\.(mp3|m4a|mp4|webm|jpe?g|png|webp|gif|txt|json|zip)$/i;
const soon = <T>(p: Promise<T | null>) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
/** Asks the browser to save a file. Types Claude's app does not accept (WAV, FLAC, LRC, SRT) go inside a ZIP. */
export async function save(name: string, file: Blob): Promise<'saved' | 'zipped' | 'declined'> {
  const direct = !host?.use || DIRECT.test(name), filename = direct ? name : `${withoutExt(name)}.zip`, data = direct ? file : await zip([{ name, input: file }]);
  if (!host?.use) { const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000); return 'saved'; } // the page is open outside Claude
  const d = await soon(downloads); if (!d) throw new ApiError('Files cannot be saved from this view. Open this page on claude.ai in a browser, signed in with your own account.', 503, 'unavailable');
  try { await d.save({ filename, data }); return direct ? 'saved' : 'zipped'; } catch (e) {
    const { code } = e as Problem; if (code === 'declined') return 'declined';
    throw new ApiError(code === 'rate_limited' ? 'Another file is still waiting for your answer. Finish that one, then try again.' : code === 'too_large' ? 'This file is too large to save on this device. Open the page on a computer.' : code === 'host_unavailable' ? 'This app cannot save files. Open the page in a browser or on a computer.' : 'The file could not be saved. Open the page in a browser and try again.', 503, code);
  }
}

// ---- a private place for text, which follows the user to other devices ----
/** The user's own storage, or null. Nobody else can read it, not even the owner of a shared page. */
export async function account(): Promise<{ db: Db; home: string } | null> {
  const [db, user] = await Promise.all([use<Db>('db'), use<{ id(): Promise<string | null> }>('user')]), id = await user?.id().catch(() => null); return db && id ? { db, home: `data/users/${id}` } : null;
}
