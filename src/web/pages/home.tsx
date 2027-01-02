import { Link, useNavigate } from 'react-router';
import { useState } from 'react';
import { CirclePlus, Layers, Search } from 'lucide-react';
import { NEEDS_YOU } from '../../shared/types.ts';
import { bytes, clock, usd, useApi } from '../api.ts';
import { Loading } from '../page.tsx';
import { Bar, Button, Empty, Head, LinkButton, Note, usePhone } from '../ui.tsx';
import { ClaudeState, useClaude } from './claude.tsx';
import { ProjectRow } from './parts.tsx';

export function QuickCreate() { const [q, set] = useState(''), nav = useNavigate(); return <form className="quick" onSubmit={(e) => { e.preventDefault(); if (q.trim()) nav('/create', { state: { q: q.trim() } }); }}><Search size={20} /><input aria-label="Song title or link" placeholder="Song title, or a YouTube, Spotify or Apple Music link" value={q} onChange={(e) => set(e.target.value)} /><Button kind="primary" type="submit">Start a cover</Button></form>; }
export function Setup() { const s = useApi('/api/status', { again: (d) => (d && (!d.worker || d.storage) ? 5000 : false) }).data, cl = useClaude(); if (!s) return null; return <>{cl?.problem && <ClaudeState cl={cl} busy="" />}{!s.ace.ready && !s.claudeConnected && <Note kind="warn">Claude makes the covers, and it is not connected yet. <Link to="/settings">Connect Claude</Link></Note>}{!s.worker && <Note kind="bad">The production worker is not running. Nothing will move until it starts.</Note>}{s.storage && <Note kind="bad">Recordings cannot be saved. {s.storage}</Note>}</>; }
export function Dashboard() {
  const d = useApi('/api/dashboard').data, phone = usePhone(), recent = useApi('/api/projects?limit=8').data, need = useNeed(), st = useApi('/api/status').data, cl = useClaude(); if (!d || !recent || !need || !st || cl === undefined) return <Loading />; const by = d.byStatus, sum = (...k: string[]) => k.reduce((n, x) => n + (by[x] ?? 0), 0);
  if (!d.total) return <><Setup /><div className="first"><h1>What are you singing?</h1><p>Name a song. You choose the version, add a recording you may use, and listen before anything is final.</p><QuickCreate /><LinkButton to="/bulk" icon={<Layers size={16} />}>Produce many songs at once</LinkButton></div></>;
  return <><Setup />{phone ? <Head title="Studio" /> : <><Head title="Dashboard"><LinkButton to="/bulk" icon={<Layers size={16} />}>Bulk production</LinkButton><LinkButton to="/create" kind="primary" icon={<CirclePlus size={16} />}>Create cover</LinkButton></Head><QuickCreate /></>}
    <section className="figures"><Link to="/projects"><b>{d.total}</b>projects</Link><Link to="/projects?status=completed"><b>{sum('completed')}</b>completed</Link><Link to="/projects?status=researching,analyzing,generating,synchronizing,rendering,waiting"><b>{sum('researching', 'analyzing', 'generating', 'synchronizing', 'rendering', 'waiting')}</b>in production</Link><Link to="/projects?status=failed" className={by.failed ? 'bad' : ''}><b>{sum('failed')}</b>failed</Link><Link to="/library"><b>{clock(d.audioSec)}</b>audio generated</Link><Link to="/account"><b>{bytes(d.storageBytes)}</b>stored</Link>{d.monthCost > 0 && <Link to="/account"><b>{usd(d.monthCost)}</b>ACE Music this month, list price</Link>}</section>
    <Now need={need} queue={d.queue} queued={d.queued} />
    <section className="panel"><h2>Recent projects</h2>{recent.items.length ? recent.items.map((p: any) => <ProjectRow key={p.id} p={p} />) : <Empty title="No projects yet" />}</section></>;
}
/** What needs a decision, and what is being worked on. */
export const useNeed = () => useApi(`/api/projects?status=${NEEDS_YOU.join(',')}&yours=1&limit=6`).data;
export function Now({ need, queue, queued }: { need: any; queue: any[]; queued: number }) {
  return <div className="cols"><section className="panel"><h2>Waiting for you</h2>{need.items.length ? need.items.map((p: any) => <ProjectRow key={p.id} p={p} />) : <p className="dim pad">Nothing needs a decision.</p>}</section>
    <section className="panel"><h2>Production queue{queued > 0 && <span className="count">{queued}</span>}</h2>{queue.length ? queue.map((j: any) => <Link key={j.id} to={`/projects/${j.project_id}`} className="qrow"><span className="clip">{j.name}</span><span className="dim clip">{j.status === 'running' ? j.message ?? 'Working' : j.paused ? 'Paused' : j.message ?? 'In line'}</span><Bar value={j.status === 'running' ? j.progress || null : 0} /></Link>) : <p className="dim pad">The queue is empty.</p>}</section></div>;
}
