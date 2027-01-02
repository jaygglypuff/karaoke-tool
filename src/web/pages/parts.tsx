/** Pieces shared by several screens. */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Ellipsis, Star } from 'lucide-react';
import { RIGHTS_BASIS, type Status } from '../../shared/types.ts';
import { ago, client, clock, patch, platform, post, useAct, useApi, fileUrl } from '../api.ts';
import { Art, Bar, Button, Check, Field, Segmented, Select, StatusTag, Text, Toggle, Wipe } from '../ui.tsx';
import { useClaude } from './claude.tsx';

export interface Rights { basis: string; confirmed: boolean; note: string; credit: string }
export const noRights: Rights = { basis: '', confirmed: false, note: '', credit: '' };
export function RightsForm({ value, onChange, plural }: { value: Rights; onChange: (r: Rights) => void; plural?: boolean }) {
  return <div className="rights"><Select label="How do you hold the rights?" value={value.basis} onChange={(basis) => onChange({ ...value, basis })} options={[['', 'Choose one'], ...Object.entries(RIGHTS_BASIS)]} />
    {value.basis === 'open_licence' && <Text label="Credit required by the licence" value={value.credit} onChange={(credit) => onChange({ ...value, credit })} placeholder="Title by Name, CC BY 4.0" />}
    {(value.basis === 'licensed' || value.basis === 'permission') && <Text label="Licence or agreement (optional)" value={value.note} onChange={(note) => onChange({ ...value, note })} />}
    <Check checked={value.confirmed} onChange={(confirmed) => onChange({ ...value, confirmed })}>I am allowed to use {plural ? 'these recordings and compositions' : 'this recording and composition'} to make a new cover.</Check></div>;
}
export const rightsReady = (r: Rights) => !!r.basis && r.confirmed;

/** What deleting a song does, after "…are". */
export const GONE = (account?: string) => (!platform.local ? 'removed from the studio. Copies in cloud storage stay.' : !account || account === 'off' ? 'removed from this browser. This cannot be undone.' : 'removed here and on your other devices. This cannot be undone.');
const song = (p: any) => p.title ?? p.name;
export function ProjectRow({ p, right }: { p: any; right?: ReactNode }) {
  return <Link to={`/projects/${p.id}`} className="prow"><Art src={p.artwork_url ?? (p.thumbnail_asset_id && fileUrl(p.thumbnail_asset_id))} /><span className="prow-main"><Wipe text={song(p)} status={p.status as Status} job={p.job} /><span className="dim">{p.artist || 'Unknown artist'}{p.version && p.version !== 'studio' ? ` · ${p.version}` : ''}</span></span><span className="prow-state">{p.job?.status === 'running' ? <><span className="dim clip">{p.job.message ?? 'Working'}</span><Bar value={p.job.progress || null} /></> : <StatusTag status={p.status} />}</span>{right}</Link>;
}
export function ProjectCard({ p, selected, onSelect }: { p: any; selected?: boolean; onSelect?: () => void }) {
  const fav = useAct(() => patch(`/api/projects/${p.id}`, { favorite: !p.favorite }));
  return <article className={`pcard ${selected ? 'selected' : ''}`}><div className="pcard-art">{p.thumbnail_asset_id ? <img src={fileUrl(p.thumbnail_asset_id)} alt="" loading="lazy" /> : p.artwork_url ? <img src={p.artwork_url} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="pcard-blank" />}</div>
    <div className="pcard-body"><Link to={`/projects/${p.id}`}><Wipe text={song(p)} status={p.status} job={p.job} /></Link><span className="dim clip">{p.artist || 'Unknown artist'}</span><div className="row between"><StatusTag status={p.status} /><span className="dim">{p.duration_sec ? clock(p.duration_sec) : ago(p.updated_at)}</span></div>{p.tags?.length > 0 && <div className="chips">{p.tags.map((t: string) => <span key={t} className="chip">{t}</span>)}</div>}</div>
    <button type="button" className={`fav ${p.favorite ? 'on' : ''}`} aria-pressed={p.favorite} aria-label="Favorite" onClick={() => fav.mutate()}><Star size={16} fill={p.favorite ? 'currentColor' : 'none'} /></button>{onSelect && <input type="checkbox" className="pick" checked={selected} onChange={onSelect} aria-label={`Select ${p.name}`} />}</article>;
}
export function Menu({ items, label = 'More' }: { items: (false | { label: string; icon?: ReactNode; danger?: boolean; run: () => void })[]; label?: string }) {
  const [o, set] = useState(false); return <span className="menu" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && set(false)} onKeyDown={(e) => e.key === 'Escape' && set(false)}><button type="button" className="btn quiet icon-only" aria-label={label} aria-expanded={o} onClick={() => set(!o)}><Ellipsis size={18} /></button>{o && <span className="menu-list" role="menu">{items.filter((x) => !!x).map((x) => <button type="button" role="menuitem" key={x.label} className={x.danger ? 'danger' : ''} onClick={() => { set(false); x.run(); }}>{x.icon}{x.label}</button>)}</span>}</span>;
}
export const useBulkAct = () => useAct((a: { ids: string[]; action: string }) => post('/api/projects/actions', a), { refresh: ['/api/projects', '/api/dashboard', '/api/batches'] });
export function StyleField({ styles, value, onChange }: { styles?: string[]; value: string; onChange: (v: string) => void }) { return <Field label="Arrangement" hint="Leave empty and the studio chooses a direction that suits this song.">{(id) => <><input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Chosen to suit the song" maxLength={300} /><div className="chips">{styles?.map((s) => <button type="button" key={s} className={`chip ${s === value ? 'on' : ''}`} onClick={() => onChange(s === value ? '' : s)}>{s}</button>)}</div></>}</Field>; }

type Melody = 'guide' | 'lead' | 'space';
const MELODY: [Melody, string][] = [['guide', 'Quiet guide'], ['lead', 'Played in full'], ['space', 'Left to the singer']];
export type Way = 'arrange' | 'reproduce';
/** Not offered in the version inside Claude: nothing there can take the singer out of a recording. */
export function WayField({ value, onChange }: { value: Way; onChange: (w: Way) => void }) { return <div className="field"><span className="label">How the music is made</span><Segmented label="How the music is made" value={value} onChange={onChange} options={[['arrange', 'New arrangement'], ['reproduce', 'Re-produce the original']]} /><p className="hint">{value === 'arrange' ? 'ACE Music sings a new cover of your recording, in a style.' : "ACE Music plays your whole recording again, without a singer and without any style, and the original singer goes on top. It takes a few clicks on ACE Music's website for each song. Your rights have to cover the recording itself, because its singer stays in it."}</p></div>; }
export type Sound = 'singer' | 'music';
/** Only for a song that is re-produced: it has its original singer on a track of their own. */
export function SoundField({ value, onChange }: { value: Sound; onChange: (s: Sound) => void }) { return <div className="field"><span className="label">Sound of the video</span><Segmented label="Sound of the video" value={value} onChange={onChange} options={[['singer', 'With the original singer'], ['music', 'Music only']]} /><p className="hint">{value === 'singer' ? 'The original singer is heard on the new music.' : 'Nobody sings, so that people can sing to it.'}</p></div>; }
/** How a new cover is made. It starts from the defaults the user saved. */
export interface Plan { way: Way; style: string; melody: Melody; video: boolean; sound: Sound; auto: boolean }
export const usePlan = () => useState<Plan>(() => { const p = client.getQueryData<any>(['/api/me'])?.prefs ?? {}; return { way: 'arrange', style: p.arrangement ?? '', melody: p.melodyRole ?? 'space', video: true, sound: 'singer', auto: false }; });
export const planSettings = (p: Plan) => ({ wantsVideo: p.video, melodyRole: p.melody, ...(p.style ? { preference: p.style } : {}), ...(p.way === 'reproduce' ? { workflow: p.way, videoSound: p.sound } : {}) });
export function PlanForm({ value: v, onChange, alone }: { value: Plan; onChange: (p: Plan) => void; /** What "Run on its own" means here. */ alone: string }) {
  const cl = useClaude(), styles = useApi('/api/status').data?.styles, own = v.way === 'reproduce'; return <section className="panel step"><h2>Cover</h2>{!platform.local && <WayField value={v.way} onChange={(way) => onChange({ ...v, way })} />}{!own && <><StyleField styles={styles} value={v.style} onChange={(style) => onChange({ ...v, style })} /><div className="field"><span className="label">Melody</span><Segmented label="Melody" value={v.melody} onChange={(melody) => onChange({ ...v, melody })} options={MELODY} /></div></>}<Toggle label="Make a karaoke video" hint={own ? 'The studio writes the words down, and you check them' : 'The words come with the cover, and you check them'} checked={v.video} onChange={(video) => onChange({ ...v, video })} />{own && v.video && <SoundField value={v.sound} onChange={(sound) => onChange({ ...v, sound })} />}
    <div className="field"><span className="label">Pace</span><Segmented label="Pace" value={v.auto ? 'auto' : 'review'} onChange={(x) => onChange({ ...v, auto: x === 'auto' })} options={[['review', 'Stop for my approval'], ['auto', 'Run on its own']]} /><p className="hint">{own ? (v.auto ? 'Once you have added the new music, it goes on by itself and stops only for the words and for problems.' : 'You listen to the new version before it goes further.') : v.auto ? alone : cl?.on ? 'Claude makes the cover without asking. You listen before it goes further.' : 'You read the arrangement before the cover is made, and listen before it goes further.'}</p></div></section>;
}
export function Defaults() {
  const me = useApi('/api/me').data, st = useApi('/api/status').data, [style, setStyle] = useState<string | null>(null), save = useAct((prefs: object) => patch('/api/me', { prefs }), { refresh: ['/api/me'], done: 'Saved' }); if (!me || !st) return null; const P = me.prefs;
  return <section className="panel step"><h2>Defaults for new covers</h2><StyleField styles={st.styles} value={style ?? P.arrangement ?? ''} onChange={setStyle} />{style !== null && style !== (P.arrangement ?? '') && <Button small onClick={() => save.mutate({ arrangement: style })}>Save arrangement</Button>}<div className="field"><span className="label">Melody</span><Segmented label="Melody" value={(P.melodyRole ?? 'space') as Melody} onChange={(melodyRole) => save.mutate({ melodyRole })} options={MELODY} /></div><p className="hint">The default video design is chosen on the Templates page.</p></section>;
}
