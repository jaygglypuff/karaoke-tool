/** Title, singer and what else is known about a song. It can be changed at any time, also when the video is finished. */
import { useEffect, useRef, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import { get, patch, platform, post, useAct } from '../api.ts';
import { Button, Dialog, Field, Note, Text } from '../ui.tsx';
import { AskClaude, useClaude } from './claude.tsx';

const FIELDS = ['title', 'artist', 'album', 'year', 'version', 'genre', 'writers', 'about'] as const;
type Details = Record<(typeof FIELDS)[number], string>;
const text = (s: any) => Object.fromEntries(FIELDS.map((k) => [k, s[k] === null || s[k] === undefined ? '' : String(s[k])])) as Details;

export const SongDetails = ({ p, open, onClose }: { p: any; open: boolean; onClose: () => void }) => <Dialog title="Title and details" open={open} onClose={onClose} wide><Form p={p} done={onClose} /></Dialog>;
function Form({ p, done }: { p: any; done: () => void }) {
  const was = text(p.song), [f, setF] = useState(was), [found, setFound] = useState<(Partial<Details> & { from: string[]; missing?: string[] }) | null>(null), put = (k: keyof Details) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const look = useAct(async () => { const { from, missing, ...facts } = await get(`/api/projects/${p.id}/song/lookup?${new URLSearchParams({ title: f.title, artist: f.artist })}`), now = text(facts); setFound({ ...now, from, missing }); setF((x) => ({ ...x, ...Object.fromEntries(FIELDS.filter((k) => !x[k] && now[k]).map((k) => [k, now[k]])) })); }, { refresh: [] });
  const cl = useClaude(), ask = useAct(() => post(`/api/projects/${p.id}/claude`, { do: 'research' }), { refresh: ['/api/projects', '/api/claude'] }), before = useRef(was), now = JSON.stringify(was);
  useEffect(() => { const old = before.current; before.current = was; setF((x) => Object.fromEntries(FIELDS.map((k) => [k, x[k] === old[k] ? was[k] : x[k]])) as Details); }, [now]); // eslint-disable-line -- what Claude found meanwhile appears, and what was typed stays
  const save = useAct(() => patch(`/api/projects/${p.id}/song`, Object.fromEntries(FIELDS.filter((k) => f[k].trim() !== was[k]).map((k) => [k, k === 'year' ? (f.year.trim() ? Number(f.year) : null) : f[k].trim()]))), { done: 'Saved' });
  /** What was found instead of what is written there. It is offered, never just put in. */
  const other = (k: keyof Details) => (found?.[k] && found[k] !== f[k] ? <>Found: {found[k]}. <button type="button" className="link" onClick={() => put(k)(found[k]!)}>Use it</button></> : undefined), name = [f.title, f.artist].filter(Boolean).join(' by ');
  return <form className="stack" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: done }); }}>
    <div className="grid2"><Text label="Title" value={f.title} onChange={put('title')} required maxLength={200} /><Text label="Singer" value={f.artist} onChange={put('artist')} maxLength={200} /></div>
    {!platform.local && <div className="row wrap"><Button icon={<Search size={15} />} busy={look.isPending} disabled={!f.title.trim()} onClick={() => look.mutate()}>Look it up</Button>{found && <span className="dim" role="status">{found.from.length ? `Found at ${found.from.join(' and ')}.` : 'Nothing was found that is clearly this song.'}{found.missing?.length ? ` ${found.missing.join(' and ')} did not answer.` : ''}</span>}</div>}
    <div className="grid2"><Text label="Album" value={f.album} onChange={put('album')} maxLength={200} hint={other('album')} /><Text label="Year" value={f.year} onChange={put('year')} inputMode="numeric" pattern="[0-9]{4}" title="Four digits" hint={other('year')} /><Text label="Version" value={f.version} onChange={put('version')} maxLength={100} placeholder="Live, acoustic…" /><Text label="Genre" value={f.genre} onChange={put('genre')} maxLength={80} hint={other('genre')} /></div>
    <Text label="Songwriters" value={f.writers} onChange={put('writers')} maxLength={300} hint={other('writers') ?? 'Shown on the title screen, and in the text of a post.'} />
    <Field label="About the song" hint={platform.local ? 'A note for yourself.' : 'Goes into the text of a post.'}>{(id) => <textarea id={id} rows={3} maxLength={1000} value={f.about} onChange={(e) => put('about')(e.target.value)} />}</Field>
    {cl && (!cl.task ? <details><summary>Let Claude research it</summary><AskClaude text={`Research the song "${name}" on the web and save its details (album, year, songwriters, and a few sentences about it) in my Karaoke Cover Studio. Its page there is ${location.origin}/projects/${p.id}`} /></details>
      : <div className="row wrap"><Button icon={<Sparkles size={15} />} busy={ask.isPending} disabled={!!p.ask_research_at} onClick={() => ask.mutate()}>Have Claude look it up</Button><span className="dim" role="status">{p.ask_research_at ? cl.problem ? 'Claude has stopped. The reason is on the page of this song.' : 'Claude will look on the web. What it finds appears here by itself.' : 'Searches the web, and writes a few sentences about the song.'}</span></div>)}
    {p.renders.some((r: any) => r.status === 'done') && <Note>Videos that are already made keep their old title. Render them again to change it.</Note>}
    <div className="row end"><Button onClick={done}>Cancel</Button><Button kind="primary" type="submit" busy={save.isPending}>Save</Button></div></form>;
}
