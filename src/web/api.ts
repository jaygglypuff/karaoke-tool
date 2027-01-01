import { useEffect, useSyncExternalStore } from 'react';
import { QueryClient, useMutation, useQuery } from '@tanstack/react-query';

export class ApiError extends Error { constructor(message: string, public status: number, public code?: string) { super(message); } }
export const client = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status < 500), refetchOnWindowFocus: true } } });

async function read(r: Response) {
  const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
  if (!r.ok) { if (r.status === 401 && !location.pathname.startsWith('/login')) void client.invalidateQueries({ queryKey: ['/api/me'] }); throw new ApiError(j?.error ?? 'The studio server is not answering.', r.status, j?.code); } return j ?? t;
}
const offline = () => { throw new ApiError('You are offline, or the studio server cannot be reached.', 0, 'offline'); };
export const get = (p: string) => fetch(p).then(read, offline);
export const send = (method: string, p: string, body: unknown = {}) => fetch(p, { method, headers: body instanceof FormData ? {} : { 'content-type': 'application/json' }, body: body instanceof FormData ? body : JSON.stringify(body) }).then(read, offline);
export const post = (p: string, b?: unknown) => send('POST', p, b), put = (p: string, b?: unknown) => send('PUT', p, b), patch = (p: string, b?: unknown) => send('PATCH', p, b), del = (p: string) => send('DELETE', p);

/** Uploads with progress. fetch cannot report it, so this uses XMLHttpRequest. */
export function upload(path: string, file: File, onProgress?: (p: number) => void, fields: Record<string, string> = {}): Promise<any> {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest(), f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); f.append('file', file, file.name); x.open('POST', path);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total); x.onerror = () => no(new ApiError('The upload was interrupted. Check your connection and try again.', 0));
    x.onload = () => { let j: any = null; try { j = JSON.parse(x.responseText); } catch { /* empty */ } x.status < 300 ? ok(j) : no(new ApiError(j?.error ?? 'The upload failed.', x.status, j?.code)); }; x.send(f);
  });
}
export const useApi = <T = any>(path: string | null, opts: { refetchInterval?: number; keep?: boolean } = {}) => useQuery<T>({ queryKey: [path], queryFn: () => get(path!), enabled: !!path, refetchInterval: opts.refetchInterval, ...(opts.keep ? { placeholderData: (p: any) => p } : {}) });
export const refresh = (...prefix: string[]) => client.invalidateQueries({ predicate: (q) => prefix.some((p) => String(q.queryKey[0]).startsWith(p)) });
/** A button's action: reports errors as a toast and refreshes what changed. */
export function useAct<A = void>(fn: (a: A) => Promise<any>, o: { done?: string | ((r: any) => string | void); refresh?: string[]; quiet?: boolean } = {}) {
  return useMutation({ mutationFn: fn, onSuccess: (r) => { const m = typeof o.done === 'function' ? o.done(r) : o.done; if (m) toast(m); void refresh(...(o.refresh ?? ['/api/projects', '/api/dashboard'])); }, onError: (e) => { if (!o.quiet) toast((e as Error).message, 'bad'); } });
}

// ---- toasts ----
export interface Toast { id: number; text: string; kind: 'ok' | 'bad' }
let list: Toast[] = [], n = 0; const subs = new Set<() => void>(), tell = () => subs.forEach((f) => f());
export function toast(text: string, kind: Toast['kind'] = 'ok') { const t = { id: ++n, text, kind }; list = [...list.slice(-2), t]; tell(); setTimeout(() => dismiss(t.id), kind === 'bad' ? 8000 : 2800); }
export const dismiss = (id: number) => { list = list.filter((t) => t.id !== id); tell(); };
export const useToasts = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => list);

/** Keeps every open device in step with the server. */
export function useLive(on: boolean) {
  useEffect(() => {
    if (!on) return; const es = new EventSource('/api/events'), due = new Set<string>(); let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => { timer = null; const t = new Set(due); due.clear(); if (t.has('hello')) return void client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== '/api/me' && !String(q.queryKey[0]).startsWith('/api/discover') }); if (t.has('notifications')) void refresh('/api/notifications'); if (t.has('publications') || t.has('project')) void refresh('/api/publications'); const ids = [...t].filter((x) => x.startsWith('p:')).map((x) => x.slice(2)); if (t.has('project')) void client.invalidateQueries({ predicate: (q) => { const k = String(q.queryKey[0]), m = k.match(/^\/api\/projects\/([0-9a-f-]{36})/); return m ? ids.includes(m[1]) || t.has('all') : /^\/api\/(projects|dashboard|batches|assets|cloud-files)/.test(k); } }); };
    let first = true; es.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'hello' && first) { first = false; return; } due.add(m.t); if (m.t === 'project') due.add(m.id ? `p:${m.id}` : 'all'); timer ??= setTimeout(flush, 350); }; return () => { es.close(); if (timer) clearTimeout(timer); };
  }, [on]);
}
export const fileUrl = (id: string, download = false) => `/api/assets/${id}/file${download ? '?download' : ''}`;
export const clock = (s?: number | null) => (s == null || !Number.isFinite(s) ? '–:––' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
export const clockMs = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
export const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
export const usd = (n: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(n);
export function ago(d: string) { const s = (Date.now() - +new Date(d)) / 1000, f = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }); return s < 45 ? 'just now' : s < 3600 ? f.format(-Math.round(s / 60), 'minute') : s < 86400 ? f.format(-Math.round(s / 3600), 'hour') : s < 30 * 86400 ? f.format(-Math.round(s / 86400), 'day') : new Date(d).toLocaleDateString(); }
