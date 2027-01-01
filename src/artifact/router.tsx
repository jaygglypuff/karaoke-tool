/** An artifact's address can only carry a plain name after "#", so every screen has one. Filters and handed-over files stay in memory. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavigationType, parsePath, Router, type To } from 'react-router';

const NAMES: [path: string, name: string][] = [['/', 'home'], ['/create', 'new'], ['/projects', 'songs'], ['/studio', 'videos'], ['/library', 'library'], ['/templates', 'templates'], ['/settings', 'preferences'], ['/more', 'more']];
export function nameOf(path: string, search = ''): string {
  const id = path.match(/^\/projects\/([0-9a-f-]{36})$/)?.[1], tab = id && new URLSearchParams(search).get('tab'); return id ? `song-${id}${tab ? `-${tab}` : ''}` : NAMES.find(([p]) => p === path)?.[1] ?? 'home';
}
export function pathOf(name: string): { pathname: string; search: string } {
  const m = name.match(/^song-([0-9a-f-]{36})(?:-([a-z]+))?$/); return m ? { pathname: `/projects/${m[1]}`, search: m[2] ? `?tab=${m[2]}` : '' } : { pathname: NAMES.find(([, n]) => n === name)?.[0] ?? '/', search: '' };
}
/** What does not fit in the name: filters, and files dropped on another screen. */
const extra = new Map<string, { search: string; state: unknown }>(), now = () => location.hash.slice(1) || 'home';
let n = 0; const here = (type: NavigationType) => { const name = now(), x = extra.get(name), at = pathOf(name); return { type, name, at: { ...at, search: x?.search ?? at.search, hash: '', state: x?.state ?? null, key: String(++n) } }; };

export function NameRouter({ children }: { children: ReactNode }) {
  const [view, set] = useState(() => here(NavigationType.Pop));
  useEffect(() => { const f = () => set((v) => (v.name === now() ? v : here(NavigationType.Pop))); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const navigator = useMemo(() => {
    const go = (type: NavigationType, to: To, state?: unknown) => {
      const t = typeof to === 'string' ? parsePath(to) : to, search = t.search ?? '', name = nameOf(t.pathname ?? pathOf(now()).pathname, search); extra.set(name, { search, state });
      if (name !== now()) { if (type === NavigationType.Replace) location.replace(`#${name}`); else location.hash = name; } set(here(type));
    };
    return { createHref: (to: To) => { const t = typeof to === 'string' ? parsePath(to) : to; return `#${nameOf(t.pathname ?? '/', t.search)}`; }, go: (d: number) => history.go(d), push: (to: To, state?: unknown) => go(NavigationType.Push, to, state), replace: (to: To, state?: unknown) => go(NavigationType.Replace, to, state) };
  }, []);
  return <Router location={view.at} navigationType={view.type} navigator={navigator}>{children}</Router>;
}
