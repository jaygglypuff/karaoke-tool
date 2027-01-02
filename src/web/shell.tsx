/** The frame around every page: menu, notifications and, on phones, a dock. Both versions of the studio use it. */
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, Sparkles } from 'lucide-react';
import { ago, platform, post, refresh, useApi, useReachable } from './api.ts';
import { fetchRest, Guard, Loading } from './page.tsx';
import { Button, Note } from './ui.tsx';

export type NavItem = [to: string, label: string, icon: typeof Bell];
function Notices() {
  const d = useApi('/api/notifications').data, me = useApi('/api/me').data, [open, setOpen] = useState(false), nav = useNavigate(), seen = useRef<string | null>(null), box = useRef<HTMLDivElement>(null), at = useLocation().pathname.match(/^\/projects\/([0-9a-f-]{36})/)?.[1], [shown, setShown] = useState(!document.hidden);
  useEffect(() => { const f = () => setShown(!document.hidden); document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f); }, []);
  useEffect(() => { if (shown && at && d?.items.some((n: any) => !n.read_at && n.project_id === at)) void post('/api/notifications/read', { projectId: at }).then(() => refresh('/api/notifications')); }, [shown, at, d]); // what the open page shows is no news
  useEffect(() => { const n = d?.items[0]; if (!n) { if (d) seen.current ??= ''; return; } if (!platform.local && seen.current !== null && seen.current !== n.id && !n.read_at && document.hidden && me?.prefs.alerts !== false && typeof Notification !== 'undefined' && Notification.permission === 'granted') { try { const x = new Notification(n.title, { body: n.body ?? undefined, icon: '/icon-192.png', tag: n.id }); x.onclick = () => { window.focus(); if (n.project_id) nav(`/projects/${n.project_id}`); }; } catch { /* some phones allow these only from a service worker */ } } seen.current = n.id; }, [d]); // eslint-disable-line
  useEffect(() => { if (!open) return; const f = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false); addEventListener('pointerdown', f); return () => removeEventListener('pointerdown', f); }, [open]);
  return <div className="notices" ref={box}><button type="button" className="btn quiet icon-only" aria-label={d?.unread ? `${d.unread} new notifications` : 'Notifications'} aria-expanded={open} onClick={() => { setOpen(!open); if (!open && d?.unread) void post('/api/notifications/read').then(() => refresh('/api/notifications')); }}><Bell size={19} />{d?.unread > 0 && <i>{d.unread > 9 ? '9+' : d.unread}</i>}</button>{open && <div className="notice-list">{!d ? <Loading /> : d.items.length ? d.items.slice(0, 20).map((n: any) => <button type="button" key={n.id} onClick={() => { setOpen(false); if (n.project_id) nav(`/projects/${n.project_id}`); else if (n.kind === 'awaiting_cover') nav('/projects?status=awaiting_cover'); else if (n.kind === 'claude_stopped') nav('/settings'); }}><b>{n.title}</b>{n.body && <span>{n.body}</span>}<span className="dim">{ago(n.created_at)}</span></button>) : <p className="dim pad">Nothing yet.</p>}</div>}</div>;
}
const remember = { get: () => { try { return localStorage.getItem('assistant') === 'open'; } catch { return false; } }, set: (v: boolean) => { try { localStorage.setItem('assistant', v ? 'open' : ''); } catch { /* storage is switched off */ } } };
/** One component for both layouts, so turning a phone or resizing a window never unmounts the page and loses what was typed. Phones get their own chrome: five destinations in reach of a thumb, everything else one tap further. */
export function Shell({ phone, nav, dock, icon, Assistant }: { phone: boolean; nav: NavItem[][]; /** Five entries; the middle one is the main action. */ dock: NavItem[]; icon: string; Assistant?: ComponentType<{ onClose: () => void }> }) {
  const loc = useLocation(), helper = useApi('/api/status').data?.claude && Assistant, [open, setChat] = useState(() => !phone && remember.get()), inside = /^\/projects\/./.test(loc.pathname), reachable = useReachable(), flip = (v: boolean) => { setChat(v); if (!phone) remember.set(v); };
  const chat = open && helper; // the built-in assistant needs a Claude API key
  useEffect(fetchRest, []); useEffect(() => { window.scrollTo(0, 0); if (phone) setChat(false); }, [loc.pathname]); // eslint-disable-line
  return <div className={phone ? `phone ${inside ? 'inside' : ''}` : `shell ${chat ? 'with-chat' : ''}`}>
    {phone ? !inside && <div className="phone-top"><Link to="/" className="brand"><img src={icon} width={26} height={26} alt="" />Cover Studio</Link><div className="row">{helper && <Button kind="quiet" icon={<Sparkles size={19} />} aria-label="Assistant" onClick={() => flip(true)} />}<Notices /></div></div>
      : <aside className="side"><a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a><Link to="/" className="brand"><img src={icon} width={30} height={30} alt="" />Cover Studio</Link><nav aria-label="Main">{nav.map((g, i) => <div key={i}>{g.map(([to, l, I]) => <NavLink key={to} to={to} end={to === '/'}><I size={18} />{l}</NavLink>)}</div>)}</nav></aside>}
    <div className="main-col" key="page">{!phone && <div className="topbar">{helper && <Button kind={chat ? 'plain' : 'quiet'} icon={<Sparkles size={17} />} aria-pressed={!!chat} onClick={() => flip(!chat)}>Assistant</Button>}<Notices /></div>}<main id="main" key="main" tabIndex={-1}>{!reachable && <Note kind="warn">The studio cannot be reached right now. Keep this page open: it goes on by itself when the connection is back.</Note>}<Guard key={loc.pathname}><Outlet /></Guard></main></div>
    {phone && <nav className="dock" aria-label="Main">{dock.map(([to, l, I], i) => i === 2 ? <NavLink key={to} to={to} className="dock-main" aria-label={l}><I size={26} /></NavLink> : <NavLink key={to} to={to} end={to === '/'}><I size={21} />{l}</NavLink>)}</nav>}
    {chat && Assistant && <Assistant onClose={() => flip(false)} />}</div>;
}
/** What does not fit in the dock. */
export const More = ({ nav, dock }: { nav: NavItem[][]; dock: NavItem[] }) => <><h1>More</h1><div className="more panel">{nav.flat().filter(([to]) => !dock.some((d) => d[0] === to)).map(([to, l, I]) => <Link key={to} to={to}><I size={20} />{l}</Link>)}</div></>;
