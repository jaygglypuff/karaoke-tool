/** The version inside Claude times words with a file that Claude's pages cannot bring along, so the user adds it, once on each device. */
import { useState } from 'react';
import { Upload } from 'lucide-react';
import { bytes, refresh, toast, upload, useApi } from '../api.ts';
import { Drop } from '../ui.tsx';
import { Step } from './claude.tsx';

/** Null where no such file is needed: on a server. */
export const useTimer = (): { url: string; file: string; bytes: number; ready: boolean } | null => useApi('/api/status').data?.timer ?? null;
export function WordTimer() {
  const t = useTimer(), [busy, setBusy] = useState(false); if (!t) return null;
  const add = async ([f]: File[]) => { setBusy(true); try { await upload('/api/timer', f); toast('The word timer is in place'); void refresh('/api/'); } catch (e) { toast((e as Error).message, 'bad'); } setBusy(false); };
  return <div className="stack word-timer"><p>With one more file, your browser hears each word and times it on the singer. It is needed once on each device, it is free, and your songs still do not leave this browser.</p>
    <ol className="setup-steps"><Step n={1}><p><a href={t.url} target="_blank" rel="noreferrer">Download the word timer</a> from Hugging Face ({bytes(t.bytes)}).</p></Step><Step n={2}><p>Add it here as it is, without opening it.</p></Step></ol>
    <Drop accept="" onFiles={add}><Upload size={22} /><b>{busy ? 'Checking the file' : 'Add the word timer'}</b><span className="dim">{t.file}</span></Drop></div>;
}
