/**
 * A second copy of each song's text (words, timing, design, arrangements) in the user's own Claude account. It survives
 * a cleared browser and shows up on their other devices. Recordings, instrumentals and videos never leave this browser.
 *
 * Every song is one document: { v: 1, changed, song } or, once deleted, { v: 1, changed, gone: true }. The newer `changed`
 * wins. What arrives is merged into what is here, so that a device without the files cannot take them from one that has them.
 */
import { SongSchema } from './backup.ts';
import { account, type Db, type Doc } from './claude.ts';
import { advance } from './rules.ts';
import { allSongs, alone, clear, dropSong, editLists, getLists, getSong, has, listen, receive, textOf, type Song, type Text } from './store.ts';

const LIMIT = 240_000, size = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;
/** A document may hold 256 KB. A song with very many versions leaves out the ones that are not in use; merging keeps them where they are. */
export function fit(t: Text): Text | null {
  const own = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => k === t.cover_id)), a = { ...t, syncs: own(t.syncs) }, b = { ...a, covers: t.covers.filter((c) => c.id === t.cover_id), prompts: t.prompts.filter((p) => p.id === t.prompt_id || t.covers.some((c) => c.id === t.cover_id && c.prompt_id === p.id)) };
  return [t, a, b].find((x) => size(x) < LIMIT) ?? null;
}
const join = <T extends { id: string }>(theirs: T[], mine: T[] = []) => [...mine.filter((m) => !theirs.some((t) => t.id === m.id)), ...theirs];
/** The text from the account, with the files, videos and running work of this device. */
export function merge(mine: Song | undefined, text: Text, changed: number, here: (id: string | null | undefined) => boolean): Song {
  const at = new Date(changed).toISOString(), covers = join(text.covers.map((c) => { const m = mine?.covers.find((x) => x.id === c.id); return m && (m.status !== 'ready' || here(m.mp3_asset_id)) ? { ...m, approved_at: c.approved_at ?? m.approved_at } : c; }), mine?.covers).sort((a, b) => a.version_no - b.version_no);
  const s: Song = { status: 'waiting', status_note: null, analyses: {}, renders: [], jobs: [], ...mine, ...text, covers, prompts: join(text.prompts, mine?.prompts).sort((a, b) => a.created_at.localeCompare(b.created_at)), syncs: { ...mine?.syncs, ...text.syncs }, updated_at: at, changed };
  const used = new Set([s.source_asset_id, ...covers.flatMap((c) => [c.mp3_asset_id, c.lossless_asset_id])]); s.assets = { ...Object.fromEntries(Object.entries(text.assets).filter(([k]) => used.has(k))), ...mine?.assets };
  const away = [s.source_asset_id, covers.find((c) => c.id === s.cover_id && c.status === 'ready')?.mp3_asset_id].filter((x): x is string => !!x && !here(x)); if (away.length) s.away = away; else delete s.away;
  return s;
}
/** Anything in the account is checked before it is used. */
function parse(id: string, song: unknown, changed: number): Text | null {
  const r = SongSchema.safeParse({ ...(song as object), id, changed, status: 'waiting', status_note: null, analyses: {}, renders: [], jobs: [], updated_at: '' }); if (!r.success) { console.warn('A song in the account could not be read', r.error.issues[0]); return null; } return textOf(r.data);
}

const NEVER = ['revoked', 'not_granted', 'capability_disabled', 'capability_removed'];
const say = async (state: 'on' | 'waiting' | 'full' | 'off') => { if (getLists().account !== state) await editLists((l) => { l.account = state; }, true); };
/** One tab keeps both sides equal. `pause` is how long a song has to be left alone before it is saved, so that a row of edits is one write. */
export function startAccount(pause = 3000) {
  void account().then((a) => (a ? alone('account', () => keep(a.db, a.home, pause)) : say('off'))).catch((e) => console.error('The copy in the account stopped', e));
}
async function keep(db: Db, home: string, pause: number) {
  type Seen = { changed: number; gone: boolean }; const seen = new Map<string, Seen>(), skip = new Set<string>(), bells = new Set<() => void>(), ring = () => { for (const b of bells) b(); };
  let docs: Doc[] | null = null, sure = false, over = false, worked = false, until = 0, wait = 0;
  const stop = listen((m) => { if (m.t !== 'progress') ring(); }), leave = () => ring(), since = Date.now(); globalThis.document?.addEventListener('visibilitychange', leave);
  const off = db.collection(home).onSnapshot((s) => { if (!s.metadata.fromCache) { docs = s.docs; ring(); } }, () => { over = true; ring(); }); // only what the account has confirmed counts
  const rest = (ms: number) => new Promise<void>((r) => { const go = () => { clearTimeout(t); bells.delete(go); r(); }, t = setTimeout(go, ms); bells.add(go); });
  const dead = (id: string) => getLists().gone[id] ?? 0;

  /** From the account to here. */
  async function take(all: Doc[]) {
    for (const d of all) {
      const b = d.data() as { v?: number; changed?: number; gone?: boolean; song?: unknown } | undefined; if (b?.v !== 1 || typeof b.changed !== 'number') { skip.add(d.id); continue; } // written by a newer version of this page
      const at = b.changed, old = seen.get(d.id); if (old?.changed === at && old.gone === !!b.gone) continue; seen.set(d.id, { changed: at, gone: !!b.gone }); const mine = getSong(d.id);
      try {
        if (b.gone) { if (mine && Math.max(mine.changed, mine.restored ?? 0) < at) { await clear((l) => { l.gone[d.id] = at; l.notices = l.notices.filter((n) => n.project_id !== d.id); }, () => dropSong(d.id)); } continue; }
        if (mine ? mine.changed >= at : dead(d.id) >= at) continue; const text = parse(d.id, b.song, at); if (!text) continue;
        await receive(d.id, (now) => { if (now ? now.changed >= at : dead(d.id) >= at) return null; const s = merge(now, text, at, has); advance(s); return s; });
      } catch (e) { seen.delete(d.id); throw e; } // for example no room here: it is taken later
    }
  }
  /** The next song whose text here is newer than in the account. */
  function next(): { id: string; gone?: number; changed: number } | null | 'soon' {
    let soon = false;
    for (const s of allSongs()) { const r = seen.get(s.id); if (skip.has(s.id) || (r && (r.gone ? Math.max(s.changed, s.restored ?? 0) : s.changed) <= r.changed)) continue; if (Date.now() - s.changed < pause && !globalThis.document?.hidden) soon = true; else return { id: s.id, changed: Math.max(s.changed, r?.gone ? r.changed + 1 : 0) }; }
    for (const [id, at] of Object.entries(getLists().gone)) { const r = seen.get(id); if (r && !r.gone && r.changed <= at && !getSong(id) && !skip.has(id)) return { id, gone: at, changed: at }; }
    return soon ? 'soon' : null;
  }
  async function give({ id, gone, changed }: { id: string; gone?: number; changed: number }) {
    const s = getSong(id), song = s && fit(textOf(s)); if (!gone && !song) { skip.add(id); return; }
    try {
      await db.doc(`${home}/${id}`).set(gone ? { v: 1, changed, gone: true } : JSON.parse(JSON.stringify({ v: 1, changed, song }))); seen.set(id, { changed, gone: !!gone }); worked = true; wait = 0;
      if (s && !gone && s.changed < changed) await receive(id, (now) => (now && now.changed < changed ? { ...now, changed } : null));
    } catch (e) {
      const code = (e as { code?: string }).code ?? ''; if (NEVER.includes(code) || (code === 'invalid_argument' && !worked)) { over = true; return; } // someone who may only look at a shared page cannot save
      if (code === 'invalid_argument' || code === 'transform_error') { skip.add(id); return; }
      wait = code === 'quota_exceeded' ? 600_000 : Math.min(300_000, Math.max(5000, wait * 2)); until = Date.now() + wait * (0.8 + Math.random() * 0.4); await say(code === 'quota_exceeded' ? 'full' : 'waiting');
    }
  }
  while (!over) {
    if (docs) { const d: Doc[] = docs; docs = null; try { await take(d); sure = true; } catch (e) { console.warn('Songs from the account have to wait', e); docs ??= d; await rest(10_000); } continue; } const now = Date.now(), n = sure && now >= until ? next() : null;
    if (n && n !== 'soon') { await give(n); continue; } if (sure && now >= until) await say(skip.size && [...skip].some((id) => getSong(id)) ? 'waiting' : 'on'); else if (!sure && now - since > 30_000) await say('waiting');
    await rest(n === 'soon' ? Math.max(50, pause / 3) : now < until ? until - now : sure ? 60_000 : 10_000);
  }
  off(); stop(); globalThis.document?.removeEventListener('visibilitychange', leave); await say('off');
}
