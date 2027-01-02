import { useEffect, useRef, useSyncExternalStore } from 'react';
import { notifyManager, QueryClient, useMutation, useQuery } from '@tanstack/react-query';
import { Final } from '../shared/final.ts';
import { NOT_A_RECORDING } from '../shared/pcm.ts';
import { unwrap } from '../shared/unwrap.ts';

export class ApiError extends Error { constructor(message: string, public status: number, public code?: string) { super(message); } }
/** Nothing waits silently for a connection: on the web the user is told, and the artifact version needs none. */
export const client = new QueryClient({ defaultOptions: { queries: { networkMode: 'always', staleTime: 15_000, retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status < 500), refetchOnWindowFocus: true, refetchOnReconnect: true }, mutations: { networkMode: 'always' } } });

export interface Change { t: string; id?: string }
/** What the screens talk to. On the web that is the studio server; the artifact version answers the same calls inside the browser. */
export interface Platform {
  /** Everything happens in this browser: there is no server, no cloud storage and no publishing. */
  local: boolean;
  request(method: string, path: string, body?: unknown): Promise<any>;
  /** One file, or several that belong together. */
  upload(path: string, file: File | File[], onProgress?: (p: number) => void, fields?: Record<string, string>): Promise<any>;
  /** Reports every change; "hello" means some may have been missed. Returns how to stop. */
  live(on: (m: Change) => void): () => void;
  /** An address for an <audio>, <video> or <img> element. */
  fileUrl(id: string): string;
  /** Hands a file to the user where a plain link may not download. */
  save?(path: string): Promise<void>;
}
async function read(r: Response, whoAmI = false) {
  const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
  // Signed out elsewhere: asking who is signed in leads to the sign-in page. That question itself must not ask again, or it never ends.
  if (!r.ok) { if (r.status === 401 && !location.pathname.startsWith('/login') && !whoAmI) void client.invalidateQueries({ queryKey: ['/api/me'] }); throw new ApiError(j?.error ?? 'The studio server is not answering.', r.status, j?.code); } return j ?? t;
}
const offline = () => { throw new ApiError('You are offline, or the studio server cannot be reached.', 0, 'offline'); };
const server: Platform = {
  local: false, fileUrl: (id) => `/api/assets/${id}/file`,
  request: (method, path, body) => fetch(path, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then((r) => read(r, method === 'GET' && path === '/api/me'), offline),
  /** fetch cannot report progress, so this uses XMLHttpRequest. */
  upload: (path, file, onProgress, fields = {}) => new Promise((ok, no) => {
    const x = new XMLHttpRequest(), f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); for (const one of [file].flat()) f.append('file', one, one.name); x.open('POST', path);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total); x.onerror = () => no(new ApiError('The upload was interrupted. Check your connection and try again.', 0));
    x.onload = () => { let j: any = null; try { j = JSON.parse(x.responseText); } catch { /* empty */ } x.status < 300 ? ok(j) : no(new ApiError(j?.error ?? 'The upload failed.', x.status, j?.code)); }; x.send(f);
  }),
  live(on) {
    let first = true, es: EventSource, again: ReturnType<typeof setTimeout>, late: ReturnType<typeof setTimeout> | undefined, wait = 2000; const calm = () => { clearTimeout(late); late = undefined; };
    const open = () => {
      es = new EventSource('/api/events'); es.onopen = () => { wait = 2000; calm(); setReachable(true); }; es.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'hello' && first) { first = false; return; } on(m); };
      // The browser connects again after a lost connection, but gives up after an error page, such as the one a host shows while the server restarts.
      es.onerror = () => { late ??= setTimeout(() => setReachable(false), 3000); if (es.readyState !== EventSource.CLOSED) return; void client.invalidateQueries({ queryKey: ['/api/me'] }); again = setTimeout(open, wait); wait = Math.min(wait * 2, 30_000); };
    }; open(); return () => { clearTimeout(again); calm(); es.close(); setReachable(true); };
  },
};
export let platform = server;
let reachable = true; const watching = new Set<() => void>(), setReachable = (v: boolean) => { if (v !== reachable) { reachable = v; watching.forEach((f) => f()); } };
/** False while the studio server does not answer. The screens keep what they show and catch up by themselves afterwards. */
export const useReachable = () => useSyncExternalStore((f) => { watching.add(f); return () => { watching.delete(f); }; }, () => reachable);
/** Called once, before anything is drawn. */
export const installPlatform = (p: Platform) => { platform = p; };
export const get = (p: string) => platform.request('GET', p), send = (method: string, p: string, body?: unknown) => platform.request(method, p, body);
export const post = (p: string, b?: unknown) => send('POST', p, b), put = (p: string, b?: unknown) => send('PUT', p, b), patch = (p: string, b?: unknown) => send('PATCH', p, b), del = (p: string) => send('DELETE', p);
export const upload = (path: string, file: File | File[], onProgress?: (p: number) => void, fields?: Record<string, string>) => platform.upload(path, file, onProgress, fields);
/** Sends a recording. A video can be a hundred times bigger than its sound, so only the sound is sent. If this browser cannot take it out, the video goes as it is, and the server does it. */
export async function sendRecording(path: string, file: File, onProgress?: (p: number) => void): Promise<any> {
  if (!platform.local && (/^video\//.test(file.type) || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name))) try { const sound = await unwrap(await import('mediabunny'), file); if (sound) file = new File([sound], file.name); } catch (e) { if (e instanceof Final && e.message !== NOT_A_RECORDING) throw e; }
  return upload(path, file, onProgress);
}
/** What one piece of work is called. The artifact version makes single songs only, so it says so. */
export const noun = () => (platform.local ? 'song' : 'project'), Noun = () => (platform.local ? 'Song' : 'Project');
export const fileUrl = (id: string) => platform.fileUrl(id);
/** Where a stored file can be downloaded. Use it with <Save>. */
export const filePath = (id: string) => `/api/assets/${id}/file?download`;
export const useApi = <T = any>(path: string | null, opts: { /** Milliseconds until the next look, or false for none. */ again?: (d?: T) => number | false; keep?: boolean } = {}) => useQuery<T>({ queryKey: [path], queryFn: () => get(path!), enabled: !!path, refetchInterval: opts.again && ((q) => opts.again!(q.state.data)), ...(opts.keep ? { placeholderData: (p: any) => p } : {}) });
const missing = () => client.getQueryCache().getAll().filter((q) => q.isActive() && q.state.data === undefined);
/** Why the screen is still waiting: nothing it needs is on its way any more, and something has failed since then. */
export const useFailure = (since: number) => useSyncExternalStore((f) => client.getQueryCache().subscribe(notifyManager.batchCalls(f)), () => { const m = missing(); return m.some((q) => q.state.fetchStatus !== 'idle') ? null : (m.find((q) => q.state.errorUpdatedAt >= since)?.state.error ?? null); });
export const askAgain = () => void client.refetchQueries({ type: 'active', predicate: (q) => q.state.data === undefined });
export const refresh = (...prefix: string[]) => client.invalidateQueries({ predicate: (q) => prefix.some((p) => String(q.queryKey[0]).startsWith(p)) });
/** A button's action: reports errors as a toast and refreshes what changed. The next try takes the old complaint away. */
export function useAct<A = void>(fn: (a: A) => Promise<any>, o: { done?: string | ((r: any) => string | void); refresh?: string[]; quiet?: boolean } = {}) {
  const said = useRef(0); return useMutation({ mutationFn: fn, onMutate: () => { if (said.current) dismiss(said.current); said.current = 0; }, onSuccess: (r) => { const m = typeof o.done === 'function' ? o.done(r) : o.done; if (m) toast(m); void refresh(...(o.refresh ?? ['/api/projects', '/api/dashboard'])); }, onError: (e) => { if (!o.quiet) said.current = toast((e as Error).message, 'bad'); } });
}

// ---- toasts ----
export interface Toast { id: number; text: string; kind: 'ok' | 'bad' }
let list: Toast[] = [], n = 0; const subs = new Set<() => void>(), tell = () => subs.forEach((f) => f());
export function toast(text: string, kind: Toast['kind'] = 'ok') { const t = { id: ++n, text, kind }; list = [...list.slice(-2), t]; tell(); setTimeout(() => dismiss(t.id), kind === 'bad' ? 8000 : 2800); return t.id; }
export const dismiss = (id: number) => { list = list.filter((t) => t.id !== id); tell(); };
export const useToasts = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => list);

/** Work that was typed or moved but not saved. It survives a look at another tab or song, and in the artifact version also a new version of the page. */
export const drafts = new Map<string, unknown>();
export function useDraft(key: string, unsaved: unknown) { useEffect(() => { if (unsaved === undefined) drafts.delete(key); else drafts.set(key, unsaved); }, [key, unsaved]); }
/** Keeps every open device in step with the server. */
export function useLive(on: boolean) {
  useEffect(() => {
    if (!on) return; const due = new Set<string>(); let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => { timer = null; const t = new Set(due); due.clear(); if (t.has('hello')) return void client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== '/api/me' && !String(q.queryKey[0]).startsWith('/api/discover') }); if (t.has('notifications')) void refresh('/api/notifications'); if (t.has('claude')) void refresh('/api/claude'); if (t.has('publications') || t.has('project')) void refresh('/api/publications'); const ids = [...t].filter((x) => x.startsWith('p:')).map((x) => x.slice(2)); if (t.has('project')) void client.invalidateQueries({ predicate: (q) => { const k = String(q.queryKey[0]), m = k.match(/^\/api\/projects\/([0-9a-f-]{36})/); return m ? ids.includes(m[1]) || t.has('all') : /^\/api\/(projects|dashboard|batches|assets|cloud-files|claude)/.test(k); } }); };
    const stop = platform.live((m) => { due.add(m.t); if (m.t === 'project') due.add(m.id ? `p:${m.id}` : 'all'); timer ??= setTimeout(flush, 350); }); return () => { stop(); if (timer) clearTimeout(timer); };
  }, [on]);
}
/** When something goes on: "at 2:05 PM", "tomorrow at 2:05 PM" */
export function when(d: string) { const x = new Date(d), day = (y: Date) => +new Date(y.getFullYear(), y.getMonth(), y.getDate()), n = Math.round((day(x) - day(new Date())) / 86400_000), t = x.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); return +x < Date.now() ? 'in a moment' : !n ? `at ${t}` : n === 1 ? `tomorrow at ${t}` : `on ${x.toLocaleDateString()} at ${t}`; }
/** "1 song", "3 songs" */
export const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
export const clock = (s?: number | null) => (s == null || !Number.isFinite(s) ? '–:––' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
export const clockMs = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
export const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
export const usd = (n: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(n);
export function ago(d: string) { const s = (Date.now() - +new Date(d)) / 1000, f = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }); return s < 45 ? 'just now' : s < 3600 ? f.format(-Math.round(s / 60), 'minute') : s < 86400 ? f.format(-Math.round(s / 3600), 'hour') : s < 30 * 86400 ? f.format(-Math.round(s / 86400), 'day') : new Date(d).toLocaleDateString(); }
