/** The screens that only the artifact version has. Everything else is shared with the hosted version. */
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { CirclePlus, Download, FolderInput, Upload, X } from 'lucide-react';
import { TEMPLATES } from '../shared/design.ts';
import { guessSong } from '../shared/names.ts';
import { bytes, del, post, refresh, toast, upload, useAct, useApi } from '../web/api.ts';
import { Now, useNeed } from '../web/pages/home.tsx';
import { Defaults, noRights, PlanForm, planSettings, ProjectCard, RightsForm, rightsReady, usePlan } from '../web/pages/parts.tsx';
import { useTimer, WordTimer } from '../web/pages/timer.tsx';
import { Sample } from '../web/stage.tsx';
import { Loading } from '../web/page.tsx';
import { AUDIO, Bar, Button, Drop, Head, LinkButton, Note, Save, Text } from '../web/ui.tsx';

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches, SCREEN = TEMPLATES.find((t) => t.id === 'cinematic')!.doc;
/** Backups can be opened wherever recordings can: a ZIP is never a song. */
const isBackup = (f: File) => /\.zip$/i.test(f.name);
async function bringBack(f: File) { try { const r = await upload('/api/restore', f); toast([r.added.length && `${r.added.length} song${r.added.length > 1 ? 's' : ''} opened`, r.kept && `${r.kept} already here`].filter(Boolean).join(', ')); void refresh('/api/'); return true; } catch (e) { toast((e as Error).message, 'bad'); return false; } }

export function Home() {
  const d = useApi('/api/dashboard').data, recent = useApi('/api/projects?limit=8').data, need = useNeed(), kept = useApi('/api/status').data?.account, nav = useNavigate(), [busy, setBusy] = useState(false); if (!d || !recent || !need) return <Loading />;
  const take = async (files: File[]) => { const zips = files.filter(isBackup), songs = files.filter((f) => !isBackup(f)); if (zips.length) { setBusy(true); for (const f of zips) await bringBack(f); setBusy(false); } if (songs.length) nav('/create', { state: { files: songs } }); };
  const add = <Drop accept={`${AUDIO},.zip`} multiple onFiles={take}><Upload size={22} /><b>{busy ? 'Opening the backup' : 'Add a recording'}</b><span className="dim">MP3, WAV, FLAC or M4A, or a backup ZIP from this studio</span></Drop>;
  if (!d.total && !recent.total) return <><div className="marquee"><Sample design={SCREEN} title="" artist="" play={!still()} still={still()} width={1280} /></div><div className="start"><div><h1>What are you singing?</h1><p>Add a recording you may use. You get what ACE Music needs to sing a cover of it, and from that cover a karaoke video with words that fill as they are sung.</p></div><div>{add}<p className="hint">{kept === 'off' ? 'Your files stay in this browser. Nothing is uploaded.' : 'Your recordings stay in this browser. Only a song\'s words and settings are also kept in your Claude account.'}</p></div></div></>;
  return <><Head title="Studio"><LinkButton to="/create" kind="primary" icon={<CirclePlus size={16} />}>New song</LinkButton></Head><Now need={need} queue={d.queue} queued={d.queued} /><section><h2 className="over">Recent songs</h2><div className="cards">{recent.items.map((p: any) => <ProjectCard key={p.id} p={p} />)}</div></section></>;
}

interface Item { file: File; title: string; artist: string }
export function NewSong() {
  const given = (useLocation().state as { files?: File[] } | null)?.files, nav = useNavigate(), [items, setItems] = useState<Item[]>(() => (given ?? []).map(read)), [rights, setRights] = useState(noRights), [plan, setPlan] = usePlan(), [at, setAt] = useState<number | null>(null), many = items.length > 1;
  const set = (i: number, v: Partial<Item>) => setItems(items.map((x, k) => (k === i ? { ...x, ...v } : x)));
  async function go() {
    const ids: string[] = []; for (const [i, x] of items.entries()) { setAt(i); try { const { id } = await post('/api/projects', { song: { title: x.title.trim(), artist: x.artist.trim() }, auto: plan.auto, settings: planSettings(plan), rights }); ids.push(id); await upload(`/api/projects/${id}/source`, x.file); } catch (e) { toast(`${x.file.name}: ${(e as Error).message}`, 'bad'); } }
    setAt(null); void refresh('/api/'); if (ids.length) { nav('/create', { replace: true }); /* these files are used up: Back must not offer them again */ nav(ids.length === 1 ? `/projects/${ids[0]}` : '/projects', { replace: true }); }
  }
  return <div className="narrow"><Head title={many ? `${items.length} new songs` : 'New song'} />
    <section className="panel step"><h2>{many ? 'Recordings' : 'Recording'}</h2>{items.length > 0 && <ul className="songs-in">{items.map((x, i) => <li key={`${x.file.name}${i}`}><div className="row between"><span className="dim clip">{x.file.name} · {bytes(x.file.size)}</span><Button small kind="quiet" icon={<X size={15} />} aria-label={`Remove ${x.file.name}`} onClick={() => setItems(items.filter((_, k) => k !== i))} /></div><div className="grid2"><Text label="Title" value={x.title} onChange={(title) => set(i, { title })} required /><Text label="Artist" value={x.artist} onChange={(artist) => set(i, { artist })} /></div></li>)}</ul>}
      <Drop accept={AUDIO} multiple onFiles={(f) => setItems([...items, ...f.map(read)])}><Upload size={22} /><b>{items.length ? 'Add another' : 'Choose one or more recordings'}</b><span className="dim">MP3, WAV, FLAC or M4A, up to 8 minutes each</span></Drop></section>
    {items.length > 0 && <section className="panel step"><h2>Rights</h2><RightsForm plural={many} value={rights} onChange={setRights} /></section>}
    <PlanForm value={plan} onChange={setPlan} alone="Once you have added the cover and its split files, it goes on by itself and stops only for the words and for problems." />
    <div className="sticky-foot">{at !== null && many && <Bar value={at / items.length} />}<Button kind="primary" disabled={!items.length || items.some((x) => !x.title.trim()) || !rightsReady(rights)} busy={at !== null} onClick={go}>{many ? `Start ${items.length} songs` : 'Start'}</Button></div></div>;
}
const read = (file: File): Item => ({ file, ...guessSong(file.name) });

const ACCOUNT = {
  on: 'The text of each song (words, timing, design and arrangements) is also kept in your Claude account, where only you can see it. It appears on your other devices and survives a cleared browser. Recordings and videos do not.',
  waiting: 'The text of your songs is also kept in your Claude account, but the latest changes have not arrived there yet. Keep this page open while you are online.',
  full: 'The space for song text in your Claude account is full, so new changes are kept only in this browser. Delete songs you have finished with, or save a backup.',
  off: 'In this view nothing is kept in your Claude account, so a backup is the only second copy.',
};
export function Preferences() {
  const d = useApi('/api/dashboard').data, st = useApi('/api/status').data, [busy, setBusy] = useState(false); if (!d || !st) return <Loading />;
  return <div className="narrow"><Head title="Settings" />
    <section className="panel step"><h2>Backup</h2><p>{d.total ? <><b>{bytes(d.storageBytes)}</b> of recordings and videos are kept in this browser.</> : 'Your songs are kept in this browser.'} A browser can clear them, for example when the computer runs short of space. A backup brings everything back, here or on another device.</p><p>{ACCOUNT[st.account as keyof typeof ACCOUNT]}</p>
      <div><Save path="/api/backup.zip" className={`btn primary ${d.total ? '' : 'off'}`}><Download size={16} />Save a backup of every song</Save></div><Drop accept=".zip,application/zip" multiple onFiles={async (f) => { setBusy(true); for (const x of f) await bringBack(x); setBusy(false); }}><FolderInput size={22} /><b>{busy ? 'Opening the backup' : 'Open a backup'}</b><span className="dim">A ZIP saved here, or one song's ZIP</span></Drop></section>
    <Timer />
    <Defaults />
    <section className="panel step"><h2>How this version works</h2><ul className="plain-list"><li>Your browser does the work, so keep this tab open while a song is being analyzed or a video is being made. If you close it, that step starts again when you come back.</li><li>ACE Music sings the cover and splits it on its own site, with your plan. You carry the files across.</li><li>{st.writer ? 'Claude can write arrangements here, on your own Claude plan. It is asked only when you press the button.' : 'Arrangements are written by the built-in writer. Claude can write them too when this page is open on claude.ai and you are signed in.'}</li><li>Cloud storage, publishing and production without you watching need the hosted version of the studio.</li></ul></section></div>;
}
function Timer() {
  const t = useTimer(), rm = useAct(() => del('/api/timer'), { refresh: ['/api/'], done: 'Word timer removed' }); if (!t) return null;
  return <section className="panel step"><h2>Word timer</h2>{t.ready ? <><p>The word timer is in place ({bytes(t.bytes)}). Words are timed on the singer of each cover.</p><div><Button busy={rm.isPending} onClick={() => rm.mutate()}>Remove the word timer</Button></div></> : <WordTimer />}</section>;
}
/** Shown above everything when the browser keeps nothing. */
export const Fleeting = () => <Note kind="warn">This browser does not let the page keep files. Save what you make before you close it. <Link to="/settings">Save a backup</Link></Note>;
