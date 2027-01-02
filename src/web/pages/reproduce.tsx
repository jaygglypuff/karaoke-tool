/** Re-producing a song: all of it goes through ACE Music's Idea, on ACE Music's site, where only the user can do that. What comes back gets the original singer. */
import { useState, type Ref } from 'react';
import { Download, RotateCcw, Upload } from 'lucide-react';
import { clock, patch, post, refresh, toast, upload, useAct } from '../api.ts';
import { AUDIO, Bar, Button, Drop, Empty, Note, Save } from '../ui.tsx';
import { CopyText, Step } from './claude.tsx';
import type { Way } from './parts.tsx';

export const isReproduced = (p: any): boolean => p.settings.workflow === 'reproduce';
const useWay = (p: any) => useAct((workflow: Way) => patch(`/api/projects/${p.id}`, { settings: { workflow } }));
/** The user's own words for ACE Music. They go there letter by letter. */
const PROMPT = 'A faithful, strictly instrumental cover of the reference audio, re-recorded with polished, studio-quality sounds while locking every element to the original timeline. Maintain the exact duration, tempo, BPM, melody, harmony, chords, rhythm, and note-for-note arrangement without adding, removing, shifting, or extending any bars, beats, fills, pauses, or sections. No vocals or freestyle passages. Refresh the core instruments for greater clarity, punch, and warmth, weaving in only subtle complementary textures that support the original parts. Mix with clean separation, balanced dynamics, and modern depth. Preserve the exact opening, verses, choruses, bridges, transitions, and original ending in their exact timestamps.';
/** The longest song that ACE Music v1.1 Preview takes, in seconds. */
const LONGEST = 440;

/** The way to ACE Music and back. Open while there is no version yet, and folded away afterwards. */
export function NewInstrumental({ p, follow, more }: { p: any; follow: () => void; /** There are versions already. */ more?: Ref<HTMLDetailsElement> }) {
  if (!p.source || !p.rights) return <Empty title="Add the recording first">ACE Music then plays it again, and the original singer goes on top.</Empty>;
  const what = <><p>ACE Music plays your whole song again, without a singer. The studio then moves the original singer and the words onto the new music. The music itself stays the way ACE Music made it.</p><Singer p={p} /><AtAce p={p} follow={follow} /></>;
  return more ? <details className="panel cleaner" ref={more}><summary>Make another version</summary><div className="stack">{what}</div></details> : <section className="panel step"><h2>Make the new instrumental</h2>{what}</section>;
}
/** What the studio does by itself meanwhile, until it is done. */
function Singer({ p }: { p: any }) {
  const again = useAct(() => post(`/api/projects/${p.id}/parts`)), job = (...status: string[]) => p.jobs.find((j: any) => j.type === 'separate' && status.includes(j.status)), failed = job('failed'); if (p.parts) return null;
  if (job('queued', 'running') || p.status === 'analyzing') return <Note>Meanwhile the studio takes the singer out of your recording{!p.lyrics && p.settings.wantsVideo !== false && ' and writes the words down'}. You can add the new music before that is finished.</Note>;
  if (['failed', 'paused', 'cancelled'].includes(p.status)) return null; // the line at the top of the page says why, and has the button
  return <Note kind={failed ? 'bad' : 'info'}>{failed ? failed.error : 'The singer has not been taken out of your recording yet.'} <Button small icon={<RotateCcw size={14} />} busy={again.isPending} onClick={() => again.mutate()}>{failed ? 'Try again' : 'Do it now'}</Button></Note>;
}
function AtAce({ p, follow }: { p: any; follow: () => void }) {
  const [sending, setSending] = useState<number | null>(null), add = async (f: File[]) => { setSending(0); try { await upload(`/api/projects/${p.id}/instrumentals`, f, setSending); toast(f.length > 1 ? 'New instrumentals added' : 'New instrumental added'); void refresh('/api/projects', '/api/dashboard'); follow(); } catch (e) { toast((e as Error).message, 'bad'); } setSending(null); };
  return <><ol className="setup-steps">
    <Step n={1}><p>Save your song. It is the whole recording, with its singer.</p><div className="row wrap"><Save className="btn plain" path={`/api/projects/${p.id}/song.mp3`}><Download size={16} />Your song as MP3</Save><span className="dim">{clock(p.source.duration_sec)}</span></div>{p.source.duration_sec > LONGEST && <Note kind="warn">It is longer than the 7 minutes 20 seconds that ACE Music takes. Make a shorter copy, and use that as the recording of this song.</Note>}</Step>
    <Step n={2}><p>On <a href="https://acemusic.ai/create/?mode=prompt" target="_blank" rel="noreferrer">acemusic.ai</a>, open <b>Create</b>, then <b>Idea</b>. Choose <b>Cover a song</b>, add that file, and wait until ACE Music has read it.</p><p className="hint">Is the song there already? Choose <b>From library</b> instead, which uses no upload minutes. If your minutes are used up, delete uploads that you no longer need.</p></Step>
    <Step n={3}><p>Paste exactly this prompt:</p><CopyText text={PROMPT} label="the prompt" long="whole" /></Step>
    <Step n={4}><p>Check that the model is <b>ACE Music v1.1 Preview</b>, and look at the price. Two versions normally cost 4 credits. Then choose <b>Generate</b>.</p></Step>
    <Step n={5}><p>In your <b>Library</b>, choose <b>Download</b>, then <b>MP3</b>, for both versions, and add them here. The studio starts with the one that is closest to your recording.</p></Step></ol>
    <div className="stack add-cover"><Drop accept={AUDIO} multiple onFiles={add}><Upload size={22} /><b>{sending === null ? 'Add the new instrumentals' : 'Uploading'}</b><span className="dim">Both MP3 files from ACE Music, as they are</span></Drop>{sending !== null && <Bar value={sending} />}</div></>;
}

/** In place of the arrangement, for a song that has none. */
export function NoStyle({ p }: { p: any }) {
  const way = useWay(p); return <section className="panel step"><h2>This song uses no style</h2><p>ACE Music gets your whole recording and one fixed prompt, which asks for the same music once more. Styles and arrangements belong to the other way, and you can change to it at any time. Your versions{p.prompts.length > 0 && ' and your arrangements'} stay.</p><div className="row"><Button busy={way.isPending} onClick={() => way.mutate('arrange')}>Make it with a new arrangement</Button></div></section>;
}
/** Beside the arrangement, for a song that has one. */
export function OtherWay({ p, go }: { p: any; go: () => void }) {
  const way = useWay(p); return <section className="panel step"><h2>Or keep the original singer</h2><p>ACE Music plays your whole recording again, without a singer and without any style, and the original singer goes on top. Your arrangements and your versions stay.</p><div className="row"><Button busy={way.isPending} onClick={() => way.mutate('reproduce', { onSuccess: go })}>Re-produce the original</Button></div></section>;
}
