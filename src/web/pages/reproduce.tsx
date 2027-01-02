/** Re-producing a song: its own instrumental goes through ACE Music's Cover, on ACE Music's site, where only the user can do that. No style and no words go along. */
import { useState, type Ref } from 'react';
import { Download, RotateCcw, Upload } from 'lucide-react';
import { bytes, filePath, patch, post, refresh, toast, upload, useAct } from '../api.ts';
import { AUDIO, Bar, Button, Drop, Empty, Note, Save } from '../ui.tsx';
import { Step } from './claude.tsx';
import type { Way } from './parts.tsx';

export const isReproduced = (p: any): boolean => p.settings.workflow === 'reproduce';
const useWay = (p: any) => useAct((workflow: Way) => patch(`/api/projects/${p.id}`, { settings: { workflow } }));

/** The way to ACE Music and back. Open while there is no version yet, and folded away afterwards. */
export function NewInstrumental({ p, follow, more }: { p: any; follow: () => void; /** There are versions already. */ more?: Ref<HTMLDetailsElement> }) {
  if (!p.source || !p.rights) return <Empty title="Add the recording first">The studio then splits it into its music and its singer.</Empty>;
  const what = p.parts ? <AtAce p={p} follow={follow} /> : <Splitting p={p} />;
  return more ? <details className="panel cleaner" ref={more}><summary>Make another version</summary><div className="stack">{what}</div></details> : <section className="panel step"><h2>Make the new instrumental</h2>{what}</section>;
}
function Splitting({ p }: { p: any }) {
  const again = useAct(() => post(`/api/projects/${p.id}/parts`)), busy = p.jobs.some((j: any) => j.type === 'separate' && ['queued', 'running'].includes(j.status)), failed = p.jobs.find((j: any) => j.type === 'separate' && j.status === 'failed');
  if (busy || p.status === 'analyzing') return <p>Your recording is being split into its music and its singer. That takes a few minutes. You can leave this page; the work goes on.</p>;
  if (['failed', 'paused', 'cancelled'].includes(p.status)) return <p>Your recording is not split into its music and its singer yet.</p>; // the line at the top of the page says why, and has the button
  return <Note kind={failed ? 'bad' : 'info'}>{failed ? failed.error : 'Your recording is not split into its music and its singer yet.'} <Button small icon={<RotateCcw size={14} />} busy={again.isPending} onClick={() => again.mutate()}>{failed ? 'Try again' : 'Split it now'}</Button></Note>;
}
function AtAce({ p, follow }: { p: any; follow: () => void }) {
  const [sending, setSending] = useState<number | null>(null), add = async (f: File[]) => { setSending(0); try { await upload(`/api/projects/${p.id}/instrumentals`, f, setSending); toast(f.length > 1 ? 'New instrumentals added' : 'New instrumental added'); void refresh('/api/projects', '/api/dashboard'); follow(); } catch (e) { toast((e as Error).message, 'bad'); } setSending(null); };
  return <><p>ACE Music plays the instrumental of your recording again. That instrumental is the whole instruction, without a style. The studio then lines the new music up with your recording and lays the original singer on top.</p><ol className="setup-steps">
    <Step n={1}><p>Save the instrumental. It is your recording without its singer.</p><div className="row wrap"><Save className="btn plain" path={filePath(p.parts.music.id)}><Download size={16} />Original instrumental</Save><span className="dim">FLAC, {bytes(Number(p.parts.music.bytes))}</span></div></Step>
    <Step n={2}><p>On <a href="https://acemusic.ai" target="_blank" rel="noreferrer">acemusic.ai</a>, open <b>Create</b>, choose the model <b>ACE-Step v1.5 XL</b>, then <b>Custom</b>. Under <b>Audio</b>, add that file and set it to <b>Cover</b>.</p><p className="hint">If your upload minutes there are used up, delete uploads that you no longer need.</p></Step>
    <Step n={3}><p>Leave <b>Style</b> and <b>Lyrics</b> empty. Open <b>Advanced</b> and set <b>Cover strength</b> to <b>50</b>. Leave everything else as it is, and choose <b>Generate</b>.</p></Step>
    <Step n={4}><p>Download the result from your <b>Library</b> as <b>MP3</b>, and add it here. If there are two, add both: the studio starts with the one that fits better.</p></Step></ol>
    <div className="stack add-cover"><Drop accept={AUDIO} multiple onFiles={add}><Upload size={22} /><b>{sending === null ? 'Add the new instrumental' : 'Uploading'}</b><span className="dim">The MP3 from ACE Music, as it is</span></Drop>{sending !== null && <Bar value={sending} />}</div></>;
}

/** In place of the arrangement, for a song that has none. */
export function NoStyle({ p }: { p: any }) {
  const way = useWay(p); return <section className="panel step"><h2>This song uses no style</h2><p>ACE Music gets the instrumental of your recording, and nothing else. Styles and arrangements belong to the other way, and you can change to it at any time. Your versions{p.prompts.length > 0 && ' and your arrangements'} stay.</p><div className="row"><Button busy={way.isPending} onClick={() => way.mutate('arrange')}>Make it with a new arrangement</Button></div></section>;
}
/** Beside the arrangement, for a song that has one. */
export function OtherWay({ p, go }: { p: any; go: () => void }) {
  const way = useWay(p); return <section className="panel step"><h2>Or keep the original singer</h2><p>ACE Music plays the instrumental of your recording again, without any style, and the original singer goes on top. Your arrangements and your versions stay.</p><div className="row"><Button busy={way.isPending} onClick={() => way.mutate('reproduce', { onSuccess: go })}>Re-produce the original</Button></div></section>;
}
