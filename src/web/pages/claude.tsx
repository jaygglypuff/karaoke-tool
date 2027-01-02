import { useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { Check as Tick, Copy } from 'lucide-react';
import { ago, ApiError, count, del, platform, post, put, toast, useAct, useApi, when } from '../api.ts';
import { Button, Confirm, Dialog, Note, Select, Spinner, Text, Toggle } from '../ui.tsx';
import { Frame } from './auth.tsx';

/** A page that asked for sign-in first, such as a connection request, is opened again afterwards. */
const NEXT = 'kcs_next';
export const takeNext = () => { const n = sessionStorage.getItem(NEXT); if (n) sessionStorage.removeItem(NEXT); return n?.startsWith('/authorize?') ? n : null; };

export function CopyText({ text, label, long }: { text: string; label: string; /** More than a line or two. `whole`: all of it can be seen without scrolling. */ long?: boolean | 'whole' }) {
  const [done, set] = useState(false);
  return <div className={`copy ${long ? 'long' : ''} ${long === 'whole' ? 'whole' : ''}`}><code tabIndex={long === true ? 0 : undefined}>{text}</code><Button small icon={done ? <Tick size={14} /> : <Copy size={14} />} aria-label={`Copy ${label}`} onClick={() => navigator.clipboard.writeText(text).then(() => { set(true); setTimeout(() => set(false), 2000); }, () => toast('Select the text and copy it', 'bad'))}>{done ? 'Copied' : 'Copy'}</Button></div>;
}
export const AskClaude = ({ text }: { text: string }) => <><p className="dim">Paste this into a Claude chat:</p><CopyText text={text} label="the request" /><p className="hint">You can also <Link to="/settings">let Claude start by itself</Link>. Then you never copy this again.</p></>;

export const Step = ({ n, children }: { n: number; children: ReactNode }) => <li><b className="step-n">{n}</b><div>{children}</div></li>;
/** The page that shows this waits until both answers are there. */
export function ConnectClaude() {
  const st = useApi('/api/status').data, apps = useApi<any[]>('/api/apps').data, rm = useAct((id: string) => del(`/api/apps/${id}`), { refresh: ['/api/apps', '/api/status'], done: 'Disconnected' }); if (!st || !apps) return null;
  return <section className="panel step"><h2>Claude</h2><p>Claude makes your covers with your Claude and ACE Music plans, so there is no extra bill. Each cover uses ACE Music credits.</p>
    {apps.length > 0 && <ul className="files">{apps.map((a) => <li key={a.id}><b>{a.name}</b><span className="ok">Connected</span><span className="dim">{a.last_used_at ? `Used ${ago(a.last_used_at)}` : 'Not used yet'}</span><Confirm title={`Disconnect ${a.name}?`} text="It can no longer see or change anything in this studio." action="Disconnect" danger onYes={() => rm.mutate(a.id)}>{(o) => <Button small onClick={o}>Disconnect</Button>}</Confirm></li>)}</ul>}
    <details open={!apps.length}><summary>{apps.length ? 'Setup steps' : 'Connect Claude'}</summary><ol className="setup-steps">
      <Step n={1}><p>In Claude on the web or desktop, open <b>Customize</b>, then <b>Connectors</b>, then <b>Add custom connector</b>. Name it <b>ACE Music</b>, use this address, and sign in.</p><CopyText text="https://acemusic.ai/mcp" label="the ACE Music address" /></Step>
      <Step n={2}><p>Add a second one named <b>Karaoke Cover Studio</b> with this address, and allow it.</p><CopyText text={st.mcpUrl} label="the studio address" />{!st.mcpUrl.startsWith('https:') && <Note kind="warn">Claude on the web needs an https address, so this one only works with Claude Code on this computer.</Note>}</Step>
    </ol></details></section>;
}

const TASKS = 'https://claude.ai/code/routines', DAYS = [1, 2, 3, 5, 10, 20, 50], ALL = ['/api/claude', '/api/projects', '/api/dashboard'];
/** What Claude does by itself: undefined until that is known, and null in the artifact version, which has no server that could start it. */
export function useClaude(): any { const { data } = useApi(platform.local ? null : '/api/claude'); return platform.local ? null : data; }
const Chat = ({ url, children }: { url?: string | null; children: ReactNode }) => (url ? <a href={url} target="_blank" rel="noreferrer">{children}</a> : null);
/** Where Claude stands, if that is worth a word. The same everywhere, so that a reason is never missed. */
export function ClaudeState({ cl, busy, own }: { cl: any; /** What to say while Claude works. */ busy: ReactNode; own?: ReactNode }) {
  const go = useAct(() => post('/api/claude/go'), { refresh: ALL }), on = (label: string) => <Button small busy={go.isPending} onClick={() => go.mutate()}>{label}</Button>;
  if (cl.problem) return <Note kind="bad"><b>Claude has stopped.</b> {cl.problem} {on('Go on')} <Chat url={cl.chat}>See its last chat</Chat></Note>;
  if (cl.wait) return <Note>{cl.wait.why} The studio tries again {when(cl.wait.until)}. {on('Try now')}{own}</Note>;
  return cl.run ? <Note>{cl.run.seen ? busy : 'Claude is starting. That takes a minute or two.'} <Chat url={cl.run.url}>See the chat</Chat>{own}</Note> : null;
}
/** The line at the top of a song: what Claude is doing about it or will do, and otherwise what the song waits for. */
export function SongNote({ p }: { p: any }) {
  const cl = useClaude(), R = { refresh: ALL }, ask = useAct((what: string) => post(`/api/projects/${p.id}/claude`, { do: what }), R), free = useAct(() => post(`/api/projects/${p.id}/covers/release`), R), asked = p.ask_cover_at || p.ask_research_at, waits = p.status === 'awaiting_cover';
  const button = (label: string, run: () => void, quiet?: boolean) => <Button small kind={quiet ? 'quiet' : 'plain'} busy={ask.isPending || free.isPending} onClick={run}>{label}</Button>, no = asked && button('Never mind', () => ask.mutate('nothing'), true), own = p.status_note && <Note>{p.status_note}</Note>;
  const line = p.making_until && new Date(p.making_until) > new Date() ? <Note>Claude started making this cover {ago(p.making_since)}. {cl?.run?.seen && <Chat url={cl.run.url}>See the chat</Chat>} {button('Claude has stopped', () => free.mutate())}</Note>
    : !cl?.task || !(asked || p.by_itself || (waits && cl.problem && !p.maker_note)) ? null
    : !asked && !cl.problem && cl.left === 0 ? <Note>Claude has made today's {cl.perDay === 1 ? 'song' : `${cl.perDay} songs`}. This one follows {when(cl.next)}. {button('Make it now', () => ask.mutate('cover'))}</Note>
    : cl.problem || cl.wait || cl.run ? <ClaudeState cl={cl} busy="Claude is at work. This song comes next." own={no} /> : <Note>Claude starts in a moment. {no}</Note>;
  if (line) return <>{line}{!waits && p.status !== 'generating' && own}</>;
  if (waits && cl?.task) return <Note>{p.status_note} {button('Have Claude make it', () => ask.mutate('cover'))} <span className="dim">About 4 ACE Music credits</span></Note>;
  return <>{p.maker_note && !waits && <Note kind="warn">{p.maker_note} {button('Hide this', () => free.mutate())}</Note>}{own}</>;
}
/** Once this is set up, the studio starts Claude whenever there is something to do, and nobody copies anything. */
export function ClaudeByItself() {
  const cl = useClaude(), [address, setAddress] = useState(''), [token, setToken] = useState(''), [change, setChange] = useState(false), [ask, setAsk] = useState(false), R = { refresh: ALL }, set = useAct((b: object) => put('/api/claude', b), R), off = useAct(() => del('/api/claude'), { ...R, done: 'Disconnected' });
  const save = useAct(() => put('/api/claude', { address, token }), { ...R, done: 'Saved. Claude is being started to try it out.' }); if (!cl) return null; const made = cl.perDay - cl.left;
  const steps = <ol className="setup-steps">
    <Step n={1}><p>Open <a href={TASKS} target="_blank" rel="noreferrer">Scheduled tasks in Claude</a> and choose <b>New task</b>. Name it <b>Karaoke covers</b>, and paste this as its prompt:</p><CopyText text={cl.prompt} label="the prompt" long /></Step>
    <Step n={2}><p>In the <b>Trigger</b> row, select <b>API</b>. Under <b>Advanced settings</b>, <b>Connectors</b>, keep <b>ACE Music</b> and <b>Karaoke Cover Studio</b>. If Claude wants a repository, choose any: the task does not touch it.</p></Step>
    <Step n={3}><p>Choose <b>Create</b> and copy the token. Claude shows it only once. The <b>Fire URL</b> is in the task, under <b>Edit</b>, in the <b>Trigger</b> row. Put both in here:</p>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => { setToken(''); setAddress(''); setChange(false); } }); }}><Text label="Fire URL" value={address} onChange={setAddress} required autoComplete="off" spellCheck={false} placeholder={`${'https://api.anthropic.com/v1/claude_code/routines/'}trig_…/fire`} /><Text label="Token" type="password" value={token} onChange={setToken} required autoComplete="off" hint="Stored encrypted on the server. It is never sent back to a browser." /><div className="row"><Button kind="primary" type="submit" busy={save.isPending}>Save and try it</Button>{change && <Button onClick={() => setChange(false)}>Cancel</Button>}</div></form></Step></ol>;
  return <section className="panel step"><h2>Claude by itself</h2><p>The studio starts Claude when there is something to do. Claude looks the song up, has ACE Music make the cover, and hands it in. You copy nothing. It uses your Claude plan, and no paid API.</p>
    {!cl.task ? <><p>For that, it needs a task in your Claude account. You set it up once. <a href="https://code.claude.com/docs/en/routines" target="_blank" rel="noreferrer">Claude's own guide</a></p>{steps}</> : <>
      <ClaudeState cl={cl} busy="Claude is at work." />{!cl.problem && !cl.wait && !cl.run && cl.worked && <p className="ok">It works. Claude reported in {ago(cl.worked)}.</p>}
      <Toggle label="Make every song that is ready, without asking me" hint="About 4 ACE Music credits a song. Without this, Claude makes the songs you ask for on their pages." checked={cl.on} onChange={(v) => (v ? setAsk(true) : set.mutate({ on: false }))} />
      {cl.on && <Select label="Songs a day" value={String(cl.perDay)} onChange={(v) => set.mutate({ perDay: Number(v) })} options={[...new Set([...DAYS, cl.perDay])].sort((a, b) => a - b).map((n) => [String(n), `At most ${n}`] as const)} hint={`${made} of ${cl.perDay} made in the last 24 hours. Songs that you ask for yourself are not counted.`} />}
      <Dialog title="Make covers without asking?" open={ask} onClose={() => setAsk(false)}><p>Claude makes the cover of every song that has its recording and your rights, at most {cl.perDay} a day. Each one uses about 4 of your ACE Music credits.</p><p>{cl.waiting ? `${count(cl.waiting, 'song')} ${cl.waiting === 1 ? 'is' : 'are'} ready now, so Claude starts at once, for about ${4 * Math.min(cl.waiting, cl.left)} credits.` : 'No song is waiting right now.'}</p><div className="row end"><Button onClick={() => setAsk(false)}>Cancel</Button><Button kind="primary" onClick={() => { setAsk(false); set.mutate({ on: true, agreed: true }); }}>Switch it on</Button></div></Dialog>
      <div className="row between"><span className="dim">Token {cl.task.hint}</span><div className="row"><Button small onClick={() => setChange(!change)}>{change ? 'Keep this task' : 'Use another task'}</Button><Confirm title="Disconnect this task?" text="The studio no longer starts Claude. Your songs stay, and you can still ask Claude in a chat." action="Disconnect" danger onYes={() => off.mutate()}>{(o) => <Button small onClick={o}>Disconnect</Button>}</Confirm></div></div>
      {change ? steps : <details><summary>The prompt of the task</summary><CopyText text={cl.prompt} label="the prompt" long /></details>}</>}
    <details><summary>Ask in a chat instead</summary><p>In a new chat with both connectors on:</p><CopyText text="Make the covers that are waiting in my Karaoke Cover Studio." label="the request" /></details></section>;
}

/** Where another app sends the user to ask for access. */
export function Authorize() {
  const loc = useLocation(), params = Object.fromEntries(new URLSearchParams(loc.search)), me = useApi('/api/me'), ask = useApi(me.data ? `/api/apps/request${loc.search}` : null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  if (me.error instanceof ApiError && me.error.status === 401) { sessionStorage.setItem(NEXT, loc.pathname + loc.search); return <Navigate to="/login" replace />; }
  const answer = async (allow: boolean) => { setBusy(true); try { location.assign((await post('/api/apps/answer', { ...params, allow })).redirect); } catch (e) { setError((e as Error).message); setBusy(false); } };
  const bad = error || (ask.error as Error | null)?.message || (me.error as Error | null)?.message;
  return <Frame title={ask.data ? `Connect ${ask.data.name}?` : 'Connect an app'}>{bad ? <Note kind="bad">{bad}</Note> : !ask.data ? <Spinner /> : <><p>It will be able to:</p><ul className="plain-list"><li>See your songs, and open your recordings</li><li>Add songs, write arrangements and deliver covers</li><li>Start video renders</li></ul><p>It cannot confirm rights, approve covers or publish.</p><p className="dim">Signed in as {me.data.email}. You will return to {ask.data.returnsTo}.</p><div className="row"><Button kind="primary" busy={busy} onClick={() => answer(true)}>Allow</Button><Button disabled={busy} onClick={() => answer(false)}>Cancel</Button></div></>}</Frame>;
}
