import { useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { Check as Tick, Copy } from 'lucide-react';
import { ago, ApiError, del, post, toast, useAct, useApi } from '../api.ts';
import { Button, Confirm, Note, Spinner } from '../ui.tsx';
import { Frame } from './auth.tsx';

/** A page that asked for sign-in first, such as a connection request, is opened again afterwards. */
const NEXT = 'kcs_next';
export const takeNext = () => { const n = sessionStorage.getItem(NEXT); if (n) sessionStorage.removeItem(NEXT); return n?.startsWith('/authorize?') ? n : null; };

export function CopyText({ text, label, long }: { text: string; label: string; long?: boolean }) {
  const [done, set] = useState(false);
  return <div className={`copy ${long ? 'long' : ''}`}><code tabIndex={long ? 0 : undefined}>{text}</code><Button small icon={done ? <Tick size={14} /> : <Copy size={14} />} aria-label={`Copy ${label}`} onClick={() => navigator.clipboard.writeText(text).then(() => { set(true); setTimeout(() => set(false), 2000); }, () => toast('Select the text and copy it', 'bad'))}>{done ? 'Copied' : 'Copy'}</Button></div>;
}
export const AskClaude = ({ text }: { text: string }) => <><p className="dim">Paste this into a Claude chat:</p><CopyText text={text} label="the request" /></>;

export const Step = ({ n, children }: { n: number; children: ReactNode }) => <li><b className="step-n">{n}</b><div>{children}</div></li>;
/** The page that shows this waits until both answers are there. */
export function ConnectClaude() {
  const st = useApi('/api/status').data, apps = useApi<any[]>('/api/apps').data, rm = useAct((id: string) => del(`/api/apps/${id}`), { refresh: ['/api/apps', '/api/status'], done: 'Disconnected' }); if (!st || !apps) return null;
  return <section className="panel step"><h2>Claude</h2><p>Claude makes your covers with your Claude and ACE Music plans, so there is no extra bill. Each cover uses ACE Music credits.</p>
    {apps.length > 0 && <ul className="files">{apps.map((a) => <li key={a.id}><b>{a.name}</b><span className="ok">Connected</span><span className="dim">{a.last_used_at ? `Used ${ago(a.last_used_at)}` : 'Not used yet'}</span><Confirm title={`Disconnect ${a.name}?`} text="It can no longer see or change anything in this studio." action="Disconnect" danger onYes={() => rm.mutate(a.id)}>{(o) => <Button small onClick={o}>Disconnect</Button>}</Confirm></li>)}</ul>}
    <details open={!apps.length}><summary>{apps.length ? 'Setup steps' : 'Connect Claude'}</summary><ol className="setup-steps">
      <Step n={1}><p>In Claude on the web or desktop, open <b>Customize</b>, then <b>Connectors</b>, then <b>Add custom connector</b>. Name it <b>ACE Music</b>, use this address, and sign in.</p><CopyText text="https://acemusic.ai/mcp" label="the ACE Music address" /></Step>
      <Step n={2}><p>Add a second one named <b>Karaoke Cover Studio</b> with this address, and allow it.</p><CopyText text={st.mcpUrl} label="the studio address" />{!st.mcpUrl.startsWith('https:') && <Note kind="warn">Claude on the web needs an https address, so this one only works with Claude Code on this computer.</Note>}</Step>
      <Step n={3}><p>In a new chat, turn both connectors on and ask:</p><CopyText text="Make the covers that are waiting in my Karaoke Cover Studio." label="the request" /></Step>
    </ol></details></section>;
}

/** Where another app sends the user to ask for access. */
export function Authorize() {
  const loc = useLocation(), params = Object.fromEntries(new URLSearchParams(loc.search)), me = useApi('/api/me'), ask = useApi(me.data ? `/api/apps/request${loc.search}` : null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  if (me.error instanceof ApiError && me.error.status === 401) { sessionStorage.setItem(NEXT, loc.pathname + loc.search); return <Navigate to="/login" replace />; }
  const answer = async (allow: boolean) => { setBusy(true); try { location.assign((await post('/api/apps/answer', { ...params, allow })).redirect); } catch (e) { setError((e as Error).message); setBusy(false); } };
  const bad = error || (ask.error as Error | null)?.message || (me.error as Error | null)?.message;
  return <Frame title={ask.data ? `Connect ${ask.data.name}?` : 'Connect an app'}>{bad ? <Note kind="bad">{bad}</Note> : !ask.data ? <Spinner /> : <><p>It will be able to:</p><ul className="plain-list"><li>See your songs, and open your recordings</li><li>Add songs, write arrangements and deliver covers</li><li>Start video renders</li></ul><p>It cannot confirm rights, approve covers or publish.</p><p className="dim">Signed in as {me.data.email}. You will return to {ask.data.returnsTo}.</p><div className="row"><Button kind="primary" busy={busy} onClick={() => answer(true)}>Allow</Button><Button disabled={busy} onClick={() => answer(false)}>Cancel</Button></div></>}</Frame>;
}
