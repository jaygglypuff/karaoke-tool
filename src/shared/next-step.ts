import type { Status } from './types.ts';
/** Everything the decision needs, and nothing else. */
export interface Snapshot {
  paused: boolean; cancelled: boolean; auto: boolean;
  /** Whether the studio itself can order covers from ACE Music's paid API. If not, they come from Claude or by hand. */
  api: boolean;
  song: { confirmed: boolean; candidates: number; searched: boolean };
  source: boolean; sourceUrl: boolean; rights: boolean;
  analyzed: boolean; detailWanted: boolean; prompt: boolean;
  cover: { status: string; approved: boolean; qc: 'pass' | 'warn' | 'fail' | null; error?: string | null } | null;
  /** A Claude chat has taken this song and is making its cover. */
  making: boolean;
  /** Why the last attempt to get a cover ended without one. */
  problem: string | null;
  wantsVideo: boolean; lyrics: boolean; lyricsReviewed: boolean; synced: boolean; syncCurrent: boolean;
  render: 'none' | 'active' | 'done' | 'failed';
  liveJob: string | null; failedJob: { type: string; error: string } | null;
  /** The song is re-produced: no arrangement is written for it. Somebody takes the whole song to ACE Music, and its own singer goes on top of what comes back. */
  reproduce?: boolean;
  /** Its recording has been split into music and singer. */
  parts?: boolean;
  /** Other new music that was made from it is still being compared with it. */
  comparing?: boolean;
  /** Words that nobody gives are written down from the singing. `why`: that was tried, and could not be done. Absent in a studio that cannot do it. */
  words?: { why: string | null };
  /** The words are those that the studio wrote down. */
  heard?: boolean;
  /** Nobody sings in the version in use, so its words could only be timed by an estimate. The singer of the recording can be taken out for them, and has not been yet. */
  takeOut?: boolean;
}
export interface Step { status: Status; enqueue?: string; note?: string; approve?: boolean }
const RUNNING: Record<string, Status> = { identify: 'researching', fetch_source: 'researching', analyze: 'analyzing', detail: 'analyzing', arrange: 'analyzing', fit: 'generating', cover: 'generating', split: 'generating', sync: 'synchronizing', render: 'rendering' };

export function nextStep(s: Snapshot): Step {
  const write = s.wantsVideo && !s.lyrics && s.words && !s.words.why && { enqueue: 'words' }; // beside whatever the song waits for, so that the words are there when it needs them
  const take = s.wantsVideo && s.lyrics && s.takeOut && !(s.synced && s.syncCurrent) && { enqueue: 'separate' }; // the same for the singer on whom they are timed, if somebody gave them
  if (s.cancelled) return { status: 'cancelled' };
  if (s.paused) return { status: 'paused' };
  if (s.liveJob) return { status: RUNNING[s.liveJob] ?? 'waiting' };
  if (s.failedJob) return { status: 'failed', note: s.failedJob.error };
  if (!s.song.confirmed) {
    if (!s.song.searched) return { status: 'researching', enqueue: 'identify' };
    return { status: 'awaiting_confirmation', note: s.song.candidates ? `${s.song.candidates} possible recordings found. Choose the right one.` : 'No catalogue match. Check the title and artist, or confirm them as typed.' };
  }
  if (!s.source) return s.sourceUrl && s.rights ? { status: 'researching', enqueue: 'fetch_source' } : { status: 'awaiting_source', note: s.rights ? 'Upload the recording you are allowed to use.' : 'Add a recording and confirm your rights to it.' };
  if (!s.rights) return { status: 'awaiting_source', note: 'Confirm your rights to this recording and composition.' };
  if (!s.analyzed) return { status: 'analyzing', enqueue: 'analyze' };
  if (s.detailWanted && s.api) return { status: 'analyzing', enqueue: 'detail' };
  if (s.reproduce && (!s.cover || s.cover.status === 'failed')) return { status: 'awaiting_instrumental', note: s.problem ?? 'Take your song to ACE Music: the steps are on the Cover tab.', ...(s.parts ? write : { enqueue: 'separate' }) }; // its singer is taken out meanwhile
  if (s.cover?.status === 'fitting') return s.parts ? { status: 'generating', enqueue: 'fit' } : { status: 'generating', enqueue: 'separate', note: 'The new music is here. It goes on when the singer has been taken out of your recording.' };
  if (!s.prompt && !s.reproduce) return { status: 'analyzing', enqueue: 'arrange' };
  if (!s.api && (!s.cover || s.cover.status === 'failed')) return s.making ? { status: 'generating', note: 'Claude is making this cover with ACE Music.' } : { status: 'awaiting_cover', note: s.problem ?? 'Ready for Claude to make the cover.' };
  if (!s.cover) return s.auto ? { status: 'generating', enqueue: 'cover' } : { status: 'awaiting_arrangement', note: 'Read the arrangement, change what you like, then generate.' };
  if (s.cover.status === 'queued') return { status: 'generating', enqueue: 'cover' };
  if (s.cover.status === 'splitting') return { status: 'generating', enqueue: 'split' };
  if (s.cover.status === 'failed') return { status: 'failed', note: s.cover.error ?? 'The last cover could not be generated.' };
  if (!s.cover.approved) {
    if (s.comparing) return { status: 'generating', note: 'One version is ready. When the rest has been compared with your recording, the closest one is used.', ...write };
    if (s.auto && s.cover.qc !== 'fail') return { status: 'generating', approve: true };
    return { status: 'awaiting_review', note: s.cover.qc === 'fail' ? 'Quality checks found a problem. Listen before you decide.' : 'Listen to the whole track, then approve it or try again.', ...(write || take) };
  }
  if (!s.wantsVideo) return { status: 'completed' };
  if (!s.lyrics) return write ? { status: 'synchronizing', note: 'The studio is writing down the words that it hears. You read them next.', ...write } : { status: 'awaiting_lyrics', note: `${s.words?.why ? `${s.words.why} ` : ''}Paste or upload lyrics you are allowed to use.` };
  if (!s.synced || !s.syncCurrent) return take ? { status: 'synchronizing', note: 'The words are timed on the singer of your recording, who is taken out of it first.', ...take } : { status: 'synchronizing', enqueue: 'sync' }; // before they are checked, so that they can be read while the song plays
  if (!s.lyricsReviewed) return { status: 'awaiting_lyrics', note: s.heard ? 'The studio wrote the words down from the singing. Read them while it plays, correct what it misheard, then confirm that they are right.' : 'The words came with the song. Read them while it plays, then confirm that they are right.' };
  if (s.render === 'done') return { status: 'completed' };
  if (s.render === 'failed') return { status: 'failed', note: 'The video could not be rendered.' };
  return s.auto ? { status: 'rendering', enqueue: 'render' } : { status: 'ready_to_render', note: 'Check the timing and the design, then render the video.' };
}
