import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { insert, one, q, tx, update, type Row } from '../db.ts';
import { FatalError, notify, safeName, timeLeft, usage } from '../util.ts';
import { discard, dropAssets, enqueueFit, enqueueSplit, inTx } from './queue.ts';
import { extOf, fetchTo, hashFile, removeObject, saveAsset, toLocal, withTemp } from '../services/storage.ts';
import { decode, ffmpeg, identifyAudio, loudness, probe, qualityCheck, soundOf } from '../services/media.ts';
import { analyze } from '../../shared/dsp.ts';
import { NOT_A_RECORDING, peaks } from '../../shared/pcm.ts';
import { coverName, karaokeName, mixName, originalMusicName, originalVoiceName, remadeName, sungName, videoTag, withoutExt } from '../../shared/names.ts';
import { layout, type FileOf } from '../../shared/package.ts';
import { goOnWith, worst } from '../../shared/quality.ts';
import { clearWinner, lookUp, resolveUrl, search, STREAMING, type Candidate, type Query } from '../services/discovery.ts';
import { arrange } from '../services/arrange.ts';
import { arrangeByRule, STYLES } from '../../shared/arrange.ts';
import { aceAccount, download, ensureUpload, runAce, type Capability } from '../services/ace.ts';
import { midiNotes, synchronize, type Note } from '../../shared/sync.ts';
import { cleanRender, loadShow, renderVideo, thumbnail } from '../services/render.ts';
import { follows, layStems, remake, separate, singerAlone, takeApart, timeAlong, timeOnSinger, writeDown, type Options } from '../services/voice.ts';
import { forgetParts, partsOf, singerIn, turnAway } from '../services/reproduce.ts';
import { allWordsIn, wordsAt, wordsIn } from '../services/words.ts';
import { openDrive } from '../services/cloud.ts';
import { uploadFacebook, uploadYouTube } from '../services/publish.ts';
import { keepCues, parseLyrics } from '../../shared/lyrics.ts';
import { fullDesign } from '../../shared/design.ts';
import { fillWords, hasSinger, isReproduced, isSplit, lock, type ProjectSettings, type Stems } from './pipeline.ts';

import type { Report } from '../../shared/types.ts';

export interface Ctx { job: Row; signal: AbortSignal; say: (p: number | null, m?: string) => Promise<void> }
type Handler = (c: Ctx) => Promise<unknown>;
const load = async (c: Ctx) => { const p = await one('SELECT * FROM projects WHERE id=$1', [c.job.project_id]); if (!p) throw new FatalError('The project was deleted'); return p; };
const settings = (p: Row) => p.settings as ProjectSettings;
const songOf = (p: Row) => one('SELECT * FROM songs WHERE id=$1', [p.song_id]) as Promise<Row>;
const assetOf = async (id?: string | null) => (id ? one('SELECT * FROM assets WHERE id=$1', [id]) : undefined);
/** Progress that comes in many small steps is only passed on for every full percent. */
const bySteps = (c: Ctx, text: string, begun = Date.now()) => { let last = -1; return (p: number) => { if (p - last >= 0.01) { last = p; void c.say(p, [text, timeLeft(Date.now() - begun, p)].filter(Boolean).join(' · ')).catch(() => {}); } }; };

/** Decode, measure and store everything later stages need from a recording. */
export async function analyzeAsset(asset: Row): Promise<{ report: Report }> {
  const have = await one('SELECT report FROM analyses WHERE asset_id=$1', [asset.id]); if (have) return have as any;
  return withTemp(async (dir) => {
    const file = await toLocal(asset, dir), pcm = await decode(file), r = analyze(pcm), l = await loudness(file);
    const report: Report = { ...r.report, loudness: Number.isFinite(l.integrated) ? l.integrated : null };
    await q('INSERT INTO analyses (asset_id,project_id,report,features) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [asset.id, asset.project_id, JSON.stringify(report), JSON.stringify({ ...r.features, peaks: peaks(pcm) })]);
    return { report };
  });
}
/** What a recording that is only listened to looks like on the page. */
const sketch = async (a: Row, file: string) => { await q(`INSERT INTO analyses (asset_id,project_id,report,features) VALUES ($1,$2,'{}',$3) ON CONFLICT DO NOTHING`, [a.id, a.project_id, JSON.stringify({ peaks: peaks(await decode(file)) })]); };
async function ace(c: Ctx, p: Row, purpose: string, refId: string, asset: Row, capability: Capability, params: object = {}) {
  const acc = await aceAccount(p.user_id);
  if (!acc) throw new FatalError('No ACE Music API key is set. Add one in Settings, then retry.');
  const known = await one(`SELECT 1 FROM ace_tasks WHERE purpose=$1 AND ref_id=$2 AND status NOT IN ('failed')`, [purpose, refId]); // do not re-upload for a task already sent
  if (!known) await c.say(null, 'Sending your recording to ACE Music');
  const audio_url = known ? '' : await ensureUpload(acc, p.user_id, asset);
  return runAce({ acc, userId: p.user_id, projectId: p.id, purpose, refId, capability, params: { audio_url, ...params }, onLive: async () => { await q(`UPDATE jobs SET payload=payload||'{"inflight":true}' WHERE id=$1`, [c.job.id]); } });
}

/** Arrangements that the studio wrote when covers were still instrumental are written anew for a sung one, in the same direction. What a person or Claude wrote stays. */
export async function renewArrangements(): Promise<number> {
  const old = await q(`SELECT p.id FROM projects p JOIN prompts x ON x.id=p.prompt_id WHERE x.author='studio' AND x.caption LIKE 'Instrumental.%'`); let n = 0;
  for (const { id } of old) await tx(async (c) => {
    await lock(id, c); const x = await one(`SELECT x.*, p.settings, p.song_id, a.report, u.prefs FROM projects p JOIN prompts x ON x.id=p.prompt_id JOIN analyses a ON a.asset_id=p.source_asset_id JOIN users u ON u.id=p.user_id WHERE p.id=$1 AND x.author='studio' AND x.caption LIKE 'Instrumental.%'`, [id], c); if (!x) return; // another worker did it
    const s = settings(x), r = arrangeByRule({ song: await songOf(x), report: x.report, preference: STYLES.some((y) => y.name === x.name) ? x.name : s.preference ?? x.name, melodyRole: s.melodyRole ?? x.prefs.melodyRole }), v = { name: r.name, caption: r.caption, exclusions: r.exclusions }; n++;
    if (await one('SELECT 1 FROM covers WHERE prompt_id=$1 LIMIT 1', [x.id], c)) await update('projects', id, { prompt_id: (await insert('prompts', { ...v, reasoning: x.reasoning, author: 'studio', reference_mode: x.reference_mode, user_id: x.user_id, project_id: id }, c)).id }, c); else await update('prompts', x.id, v, c); // what a version was made with stays on record
  });
  return n;
}

export const handlers: Record<string, Handler> = {
  async identify(c) {
    const p = await load(c), s = await songOf(p);
    let query: Query = { title: s.title, artist: s.artist || undefined, album: s.album ?? undefined, year: s.year ?? undefined, version: s.version ?? undefined, durationSec: s.duration_sec ?? undefined };
    let candidates: Candidate[] = [], unavailable: string[] = [], exact = false;
    if (s.source_url && s.external.linkOnly) { // imported as a bare link: the link says which song it is
      const r = await resolveUrl(s.source_url); query = r.query; candidates = r.candidates; exact = !!r.exact;
      await update('songs', s.id, { title: query.title, artist: query.artist ?? '', artwork_url: r.artworkUrl ?? null, source_platform: r.platform }); await q('UPDATE projects SET name=$2 WHERE id=$1', [p.id, [query.artist, query.title].filter(Boolean).join(' - ')]);
    } else ({ candidates, unavailable } = await search(query));
    const win = exact ? candidates[0] : clearWinner(candidates, query);
    await update('songs', s.id, { candidates, external: { ...s.external, searched: true, unavailable }, ...(win ? { title: win.title, artist: win.artist, album: win.album ?? s.album, year: win.year ?? s.year, genre: win.genre ?? s.genre, duration_sec: win.durationSec ?? null, artwork_url: win.artworkUrl ?? s.artwork_url, isrc: win.isrc ?? null, version: win.version, confirmed_at: new Date() } : {}) });
    if (win) await q('UPDATE projects SET name=$2 WHERE id=$1', [p.id, `${win.artist} - ${win.title}`]);
  },

  /** Fills in what is not known about a song yet. What the user wrote stays, and a song never fails because of it. */
  async research(c) {
    const p = await load(c), s = await songOf(p), src = await assetOf(p.source_asset_id), f = await lookUp({ title: s.title, artist: s.artist || undefined, version: s.version ?? undefined, durationSec: s.duration_sec ?? src?.duration_sec ?? undefined });
    await q('UPDATE songs SET album=coalesce(album,$4), year=coalesce(year,$5), genre=coalesce(genre,$6), artwork_url=coalesce(artwork_url,$7), isrc=coalesce(isrc,$8), writers=coalesce(writers,$9) WHERE id=$1 AND title=$2 AND artist=$3', [s.id, s.title, s.artist, f.album ?? null, f.year ?? null, f.genre ?? null, f.artworkUrl ?? null, f.isrc ?? null, f.writers ?? null]);
    if (f.missing && c.job.attempts < c.job.max_attempts) throw new Error(`${f.missing.join(' and ')} did not answer`);
  },

  async fetch_source(c) {
    const p = await load(c), url = settings(p).sourceUrl!;
    if (STREAMING.test(new URL(url).hostname)) throw new FatalError('This link only says which song it is, because streaming services do not let other apps take the sound. Add the recording as an audio or video file that you are allowed to use.');
    await withTemp(async (dir) => {
      const raw = join(dir, 'in'); await fetchTo(url, raw);
      await attachSource(p, raw, safeName(decodeURIComponent(new URL(url).pathname.split('/').pop() || 'source')));
    });
  },

  async analyze(c) {
    const p = await load(c); await c.say(0.1, 'Measuring tempo, key, chords and structure');
    await analyzeAsset((await one('SELECT * FROM assets WHERE id=$1', [p.source_asset_id]))!);
  },

  /** Optional and paid: ACE's own transcription. Better structure and the sung melody, which makes sync much more accurate. */
  async detail(c) {
    const p = await load(c), asset = (await one('SELECT * FROM assets WHERE id=$1', [p.source_asset_id]))!;
    const t = await ace(c, p, 'detail', asset.id, asset, 'score_transcribe'); let notes: Note[] = [];
    if (t.melody_mid_url) await withTemp(async (dir) => { const f = join(dir, 'm.mid'); await download(t.melody_mid_url, f); notes = midiNotes(await (await import('node:fs/promises')).readFile(f)); });
    const a = (await one('SELECT report FROM analyses WHERE asset_id=$1', [asset.id]))!, r = a.report as Report, chord = (x: string) => x.replace(/:min.*/, 'm').replace(/:.*/, '').replace('D#', 'Eb').replace('G#', 'Ab').replace('A#', 'Bb').replace('Db', 'C#').replace('Gb', 'F#');
    const level = (s: number, e: number) => { const n = r.energy.length, x = r.energy.slice(Math.floor((s / r.durationSec) * n), Math.max(1, Math.ceil((e / r.durationSec) * n))); return Math.round((x.reduce((m, v) => m + v, 0) / (x.length || 1)) * 100) / 100; };
    const report: Report = { ...r, tempo: t.bpm || r.tempo, tempoConfidence: t.bpm ? 0.95 : r.tempoConfidence, key: t.keys?.[0] ? t.keys[0].key.replace(':', ' ') : r.key, keyConfidence: t.keys?.[0] ? 0.9 : r.keyConfidence,
      chords: t.chords?.length ? t.chords.filter((x: any) => x.chord !== 'N').map((x: any) => ({ ...x, chord: chord(x.chord) })) : r.chords, sections: t.structures?.length ? t.structures.map((x: any) => ({ start: x.start, end: x.end, label: x.structure, energy: level(x.start, x.end) })) : r.sections, detail: { ...r.detail, structureFromAce: !!t.structures?.length } };
    await q('UPDATE analyses SET report=$2, detailed=$3 WHERE asset_id=$1', [asset.id, JSON.stringify(report), JSON.stringify({ notes, abc: t.abc, warnings: t.warnings })]);
  },

  async arrange(c) {
    const p = await load(c), s = settings(p), a = (await one('SELECT report FROM analyses WHERE asset_id=$1', [p.source_asset_id]))!;
    const before = await q('SELECT name FROM prompts WHERE project_id=$1', [p.id]); await c.say(0.3, 'Writing an arrangement for this song');
    const prefs = (await one('SELECT prefs FROM users WHERE id=$1', [p.user_id]))!.prefs;
    const r = await arrange({ song: await songOf(p), report: a.report, preference: c.job.payload.preference ?? s.preference ?? prefs.arrangement, melodyRole: s.melodyRole ?? prefs.melodyRole, instruction: c.job.payload.instruction, avoid: before.map((b) => b.name) });
    const row = await insert('prompts', { user_id: p.user_id, project_id: p.id, name: r.name, caption: r.caption, exclusions: r.exclusions, reasoning: r.reasoning, author: r.author, reference_mode: s.referenceMode ?? 'score' });
    await q('UPDATE projects SET prompt_id=$2 WHERE id=$1', [p.id, row.id]);
  },

  async cover(c) {
    const p = await load(c), cv = (await one('SELECT * FROM covers WHERE id=$1', [c.job.payload.coverId]))!; if (cv.status === 'ready') return void (await analyzeAsset((await assetOf(cv.mp3_asset_id))!)); if (cv.status === 'splitting') return; // done before its worker stopped
    await dropLeftovers(p, cv); if (cv.origin === 'import') return importCover(c, p, cv);
    const src = (await one('SELECT * FROM assets WHERE id=$1', [cv.source_asset_id]))!, lossless = settings(p).lossless === undefined ? 'flac' : settings(p).lossless;
    const want = Math.min(360, Math.max(30, Math.round(src.duration_sec)));
    // No `lyrics` field: that is how the API defines an instrumental.
    const r = await ace(c, p, 'cover', cv.id, src, 'song_cover', { caption: cv.caption, reference_mode: cv.reference_mode, duration_sec: want, formats: lossless ? ['mp3', lossless] : ['mp3'] });
    await c.say(0.9, 'Saving the instrumental'); const song = r.songs[0], base = coverName((await songOf(p)) as any, cv.version_no);
    await withTemp(async (dir) => {
      const keep = async (url: string, name: string) => {
        const f = join(dir, name); await download(url, f); const i = await probe(f), ext = /mp3/.test(i.format) ? '.mp3' : /wav/.test(i.format) ? '.wav' : '.flac';
        return { f, i, asset: () => saveAsset({ userId: p.user_id, projectId: p.id, kind: 'instrumental', file: f, filename: base + ext, mime: { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac' }[ext]!, duration: i.duration, meta: { coverId: cv.id, version: cv.version_no } }) };
      };
      if (!song.audio_url) throw new FatalError('ACE Music finished but returned no audio file.');
      const mp3 = await keep(song.audio_url, 'a'), ll = song.flac_url ?? song.wav_url, hq = ll ? await keep(ll, 'b') : null;
      const qc = await qualityCheck(hq?.f ?? mp3.f, want, r.warnings), ma = await mp3.asset(), ha = hq && (await hq.asset());
      await update('covers', cv.id, { status: 'ready', mp3_asset_id: ma.id, lossless_asset_id: ha?.id ?? null, duration_sec: mp3.i.duration, qc, warnings: r.warnings ?? [], error: null });
      await usage(p.user_id, 'audio_seconds', mp3.i.duration, 0, p.id); await c.say(0.97, 'Checking the result'); await analyzeAsset(ma);
    });
  },

  /** Takes the singer out of a version, or puts the files of another program in place of its music. What comes out is exactly as long as the song with the singer. */
  async split(c) {
    const p = await load(c), cv = await one('SELECT * FROM covers WHERE id=$1', [c.job.payload.coverId]); if (cv?.status === 'ready') return void (await analyzeAsset((await assetOf(cv.mp3_asset_id))!)); if (cv?.status !== 'splitting') return; // done before its worker stopped, or called off
    await dropLeftovers(p, cv); const stems = cv.import?.stems as Stems | undefined, again = !!cv.mp3_asset_id, text = stems ? 'Putting your files in place' : 'Taking the singer out', o = { signal: c.signal, onProgress: bySteps(c, text) }; await c.say(0, text);
    await withTemp(async (dir) => {
      const local = async (id?: string | null) => { const a = await assetOf(id); return a && toLocal(a, dir); }, gone = () => new FatalError('The file for this version is gone. Add it again.'), held = async (x: Stems['music']) => { const file = await local(x.asset); if (!file) throw gone(); return { file, late: x.late }; };
      const song = (await local(cv.import?.assetId)) ?? (await local(cv.sung_asset_id)), laid = stems && { music: await held(stems.music), ...(stems.voice ? { voice: await held(stems.voice) } : {}) }; if (!song && !laid) throw gone();
      const r = laid ? await layStems({ song, ...laid }, dir, o) : await takeApart(song!, dir, { ...o, words: !!cv.words }), names = (await songOf(p)) as any, base = coverName(names, cv.version_no); await c.say(1, 'Checking the instrumental');
      const save = (kind: string, file: string, filename: string, mime: string, duration: number) => saveAsset({ userId: p.user_id, projectId: p.id, kind, file, filename, mime, duration, meta: { coverId: cv.id, version: cv.version_no } }), expected = (await assetOf(cv.source_asset_id))?.duration_sec ?? null;
      let now: Row; const made: Row[] = [], keep = async (...x: Parameters<typeof save>) => { const a = await save(...x); made.push(a); return a.id as string; };
      if (r) {
        now = { qc: await qualityCheck(r.music, expected, [], { sung: true, words: r.left, raised: r.raised }), duration_sec: r.duration, split_by: stems ? 'stems' : 'studio', words: cv.words ?? ((laid && (await wordsIn(laid.music.file))) || null), mp3_asset_id: await keep('instrumental', r.mp3, `${base}.mp3`, 'audio/mpeg', r.duration), lossless_asset_id: await keep('instrumental', r.music, `${base}.flac`, 'audio/flac', r.duration),
          voice_asset_id: r.voice ? await keep('voice', r.voice, 'voice.flac', 'audio/flac', r.duration) : cv.voice_asset_id, sung_asset_id: 'song' in r && r.song ? await keep('sung', r.song, `${sungName(names, cv.version_no)}.mp3`, 'audio/mpeg', r.duration) : cv.sung_asset_id };
      } else { // nobody sings: it is an instrumental already, and stays as it was handed in
        const i = await identifyAudio(song!), copy = i.ext === '.mp3' ? song! : (await local(cv.sung_asset_id))!;
        now = { qc: await qualityCheck(song!, expected, [], { words: 0 }), duration_sec: i.duration, split_by: null, mp3_asset_id: await keep('instrumental', copy, `${base}.mp3`, 'audio/mpeg', i.duration), lossless_asset_id: ['.wav', '.flac'].includes(i.ext) ? await keep('instrumental', song!, base + i.ext, i.mime, i.duration) : null, voice_asset_id: null, sung_asset_id: null };
      }
      const remade = now.sung_asset_id !== cv.sung_asset_id && made.find((a) => a.id === now.sung_asset_id); if (remade && r && 'song' in r) await sketch(remade, r.song!);
      const { stems: _s, assetId: _a, ...rest } = cv.import ?? {}, done = await inTx(async (t) => {
        const x = await one('SELECT status, import FROM covers WHERE id=$1 FOR UPDATE', [cv.id], t); if (x?.status !== 'splitting' || JSON.stringify(x.import) !== JSON.stringify(cv.import)) return null; // other files were handed in meanwhile
        const cov = (await update('covers', cv.id, { ...now, status: 'ready', error: null, import: cv.import && rest }, t))!; await fillWords(cov, t); if (again) await q(`UPDATE renders SET status='superseded' WHERE cover_id=$1 AND status='done'`, [cv.id], t);
        await discard(await q('DELETE FROM assets WHERE id=ANY($1) AND NOT id=ANY($2) RETURNING storage_key, user_id', [filesOf(cv), filesOf(cov)], t), t); return cov; // the files as they were handed in, and the music that was there before
      });
      if (!done) return dropAssets('id=ANY($1)', [made.map((a) => a.id)]); if (!again) await usage(p.user_id, 'audio_seconds', now.duration_sec, 0, p.id); await analyzeAsset((await assetOf(done.mp3_asset_id))!);
      if (again || (await load(c)).cover_id !== cv.id) await notify(p.user_id, 'version_ready', `${again ? 'New music for version' : 'Version'} ${cv.version_no} is ready · ${p.name}`, 'Listen to it on the page of the song.', p.id);
    });
  },

  /** Splits the user's own recording into its music and its singer, who goes on top of what ACE Music makes of it. Files that came meanwhile have waited for this. Or it is done `for` a version in which nobody sings: the words that somebody gave are timed on that singer, if the version follows the recording. */
  async separate(c) {
    const p = await load(c), src = await assetOf(p.source_asset_id), id = c.job.payload.for, cv = id && (await one('SELECT * FROM covers WHERE id=$1', [id])), made = cv && (await assetOf(cv.lossless_asset_id ?? cv.mp3_asset_id)), words = !!made && !isReproduced(p); if (!src || (id && !made) || (await (words ? singerIn : partsOf)(src.id))) return; // done before its worker stopped, or the version is gone
    await withTemp(async (dir) => {
      if (made) { await c.say(0, COMPARING); if (!(await follows(await toLocal(src, dir), await toLocal(made, dir), { signal: c.signal }))) return; } // it takes seconds to find out, and the rest takes minutes
      await c.say(0, TAKING_OUT); if (!(await splitRecording(p, src, dir, words, { signal: c.signal, onProgress: bySteps(c, TAKING_OUT) })) && !made) throw new FatalError('No singer is heard in this recording, so there is nobody to put on top of new music. Add the recording with its singer, or make this song with a new arrangement.');
    });
  },
  /** Words that nobody has given: as they stand in the file of the recording, or as they are heard from its singer or from the one of a version. */
  async words(c) {
    const p = await load(c), of = await assetOf(c.job.payload.of), mine = of?.id === p.source_asset_id, save = (body: string, source: string) => inTx(async (t) => {
      await lock(p.id, t); await q(`INSERT INTO lyrics (project_id,body,source,reviewed) SELECT id,$2,$3,false FROM projects WHERE id=$1 AND (source_asset_id=$4 OR EXISTS (SELECT 1 FROM covers WHERE project_id=$1 AND voice_asset_id=$4)) ON CONFLICT DO NOTHING`, [p.id, body, source, of!.id], t); // not if somebody has given them, or the song got another recording meanwhile
    }); if (!of || (await one('SELECT 1 FROM lyrics WHERE project_id=$1', [p.id]))) return;
    await withTemp(async (dir) => {
      const text = 'Writing down the words', there = mine ? await allWordsIn(await toLocal(of, dir)) : ''; if (there) return save(there, 'file'); let voice: string | null = null, done = 0; const begun = Date.now(), quick = !isReproduced(p), own = mine ? await singerIn(of.id) : null, by = (what: string, from: number, to: number): Options => { const say = bySteps(c, what, begun); return { signal: c.signal, onProgress: (x) => say(from + (to - from) * x) }; };
      if (!mine || own) voice = await toLocal(own ?? of, dir); else { await c.say(0, TAKING_OUT); voice = await splitRecording(p, of, dir, quick, by(TAKING_OUT, 0, (done = quick ? 0.6 : 0.8))); if (await one('SELECT 1 FROM lyrics WHERE project_id=$1', [p.id])) return; } if (!voice) throw new FatalError('No singer is heard in your recording, so there are no words to write down.');
      await c.say(done, text); const body = await writeDown(voice, by(text, done, 1)); if (!body) throw new FatalError('Somebody sings, but the words could not be made out.'); await save(body, 'heard');
    });
  },
  /** Compares the music that ACE Music made from a song with the song, and moves the song's own singer onto it. The file itself stays as it came. */
  async fit(c) {
    const p = await load(c), cv = await one('SELECT * FROM covers WHERE id=$1', [c.job.payload.coverId]); if (cv?.status === 'ready') return void (await analyzeAsset((await assetOf(cv.mp3_asset_id))!)); if (cv?.status !== 'fitting') return; // done before its worker stopped, or called off
    await dropLeftovers(p, cv); const text = COMPARING, made = await assetOf(cv.import.assetId), src = await assetOf(cv.source_asset_id), own = await partsOf(cv.source_asset_id); if (!made || !src || !own) throw new FatalError('The file for this version is gone. Add it again.'); await c.say(0, text);
    await withTemp(async (dir) => {
      const file = await toLocal(made, dir), r = await remake({ made: file, song: await toLocal(src, dir), music: await toLocal(own.music, dir), voice: await toLocal(own.voice, dir) }, dir, { signal: c.signal, onProgress: bySteps(c, text) }); if ('refused' in r) return turnAway(cv, r.refused); await c.say(1, 'Checking the instrumental');
      const song = (await songOf(p)) as any, name = remadeName(song, cv.version_no), mix = mixName(song, cv.version_no), whole = !r.mp3 || /flac|wav/.test(made.mime), files: Row[] = [], keep = async (kind: string, file: string, filename: string, mime = 'audio/flac') => { const a = await saveAsset({ userId: p.user_id, projectId: p.id, kind, file, filename, mime, duration: r.duration, meta: { coverId: cv.id, version: cv.version_no } }); files.push(a); return a.id as string; };
      const now = { qc: await qualityCheck(file, src.duration_sec, [], { sung: true, words: r.words, fit: r.fit }), duration_sec: r.duration, split_by: 'studio', mp3_asset_id: r.mp3 ? await keep('instrumental', r.mp3, `${name}.mp3`, 'audio/mpeg') : made.id, lossless_asset_id: r.mp3 && whole ? made.id : null, mixed_asset_id: await keep('mixed', r.mixed, `${mix}.flac`), sung_asset_id: await keep('sung', r.sung, `${mix}.mp3`, 'audio/mpeg'), voice_asset_id: await keep('voice', r.voice, 'voice.flac') };
      await sketch(files.find((a) => a.id === now.sung_asset_id)!, r.sung); let beside = false;
      const done = await inTx(async (t) => {
        await lock(p.id, t); if (!(await one(`SELECT 1 FROM covers WHERE id=$1 AND status='fitting'`, [cv.id], t))) return null; // the song got another recording meanwhile
        const { assetId, ...rest } = cv.import, cov = (await update('covers', cv.id, { ...now, status: 'ready', error: null, import: rest }, t))!;
        if (whole) await update('assets', assetId, { kind: 'instrumental', filename: `${name}${extOf(made.filename)}`, meta: { ...made.meta, coverId: cv.id, version: cv.version_no } }, t); else await discard(await q('DELETE FROM assets WHERE id=$1 RETURNING storage_key, user_id', [assetId], t), t); // the music is the file that was handed in
        const ready = (await q(`SELECT c.id, c.version_no, c.source_asset_id, c.qc, c.approved_at, c.id=p.cover_id AS used FROM covers c JOIN projects p ON p.id=c.project_id WHERE p.id=$1 AND c.status='ready' ORDER BY c.version_no`, [p.id], t)) as any[], use = ready.find((v) => v.used); beside = !!use?.approved_at;
        if (use && !beside) await q('UPDATE projects SET cover_id=$2 WHERE id=$1', [p.id, goOnWith(ready, use, ready.find((v) => v.id === cv.id)).id], t); return cov; // ACE Music makes two at a time: the one that comes closest to the recording is used
      });
      if (!done) return dropAssets('id=ANY($1)', [files.map((a) => a.id)]); await usage(p.user_id, 'audio_seconds', r.duration, 0, p.id); await analyzeAsset((await assetOf(done.mp3_asset_id))!);
      if (beside) await notify(p.user_id, 'version_ready', `Version ${cv.version_no} is ready · ${p.name}`, 'Listen to it on the page of the song.', p.id); // otherwise the song itself calls the user, when all its new music has been compared
    });
  },

  async sync(c) {
    const p = await load(c), cv = (await one('SELECT * FROM covers WHERE id=$1', [p.cover_id]))!, ly = (await one('SELECT * FROM lyrics WHERE project_id=$1', [p.id]))!, alone = await assetOf(cv.voice_asset_id), voice = alone ?? (await assetOf(cv.sung_asset_id)), band = alone ? null : await assetOf(cv.lossless_asset_id ?? cv.mp3_asset_id), own = voice ? null : await singerIn(cv.source_asset_id), song = own && (await assetOf(cv.source_asset_id)), text = voice ? 'Timing the words on the singer' : 'Matching the lyrics to this version', o = { signal: c.signal, onProgress: bySteps(c, text) };
    await c.say(0, text); const r = (voice ? await withTemp(async (dir) => timeOnSinger(await toLocal(voice, dir), ly.body, cv.duration_sec, { music: band ? await toLocal(band, dir) : undefined, ...o })) : song && band ? await withTemp(async (dir) => timeAlong(await toLocal(own, dir), { song: await toLocal(song, dir), made: await toLocal(band, dir) }, ly.body, cv.duration_sec, o)) : null) ?? { ...(await byHarmony(p, cv, ly)), unsung: [] };
    if (!r.lines.some((l) => !l.cue)) throw new FatalError('The lyrics have no sung lines.'); const before = await one('SELECT lines FROM syncs WHERE cover_id=$1', [cv.id]);
    await q(`INSERT INTO syncs (cover_id,project_id,lyrics_version,lines,method,confidence,unsung) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (cover_id) DO UPDATE SET lyrics_version=$3, lines=$4, method=$5, confidence=$6, unsung=$7, version=syncs.version+1, updated_at=now()`, [cv.id, p.id, ly.version, JSON.stringify(keepCues(before?.lines ?? [], r.lines)), r.method, r.confidence, JSON.stringify(r.unsung)]);
  },

  async render(c) { await render(c, false); },
  async preview(c) { await render(c, true); },

  /** Optional and paid: machine transcription of the lyrics in the user's own recording. Always needs review. */
  async describe(c) {
    const p = await load(c), asset = (await one('SELECT * FROM assets WHERE id=$1', [p.source_asset_id]))!, r = await ace(c, p, 'describe', asset.id, asset, 'song_describe');
    if (!parseLyrics(r.lyrics ?? '').length) throw new FatalError('No sung words were found in this recording.');
    await q(`INSERT INTO lyrics (project_id,body,source,rights_note,reviewed) VALUES ($1,$2,'transcribed',$3,false) ON CONFLICT (project_id) DO UPDATE SET body=$2, source='transcribed', rights_note=$3, reviewed=false, version=lyrics.version+1, updated_at=now()`, [p.id, r.lyrics, r.warnings?.length ? `ACE Music: ${r.warnings.join(' ')}` : null]);
    await notify(p.user_id, 'lyrics_ready', `Lyrics transcribed · ${p.name}`, 'Check every line before using them.', p.id);
  },
  /** Optional and paid: asks ACE to transcribe the instrumental. Any words mean there is a voice in it. */
  async vocal_check(c) {
    const p = await load(c), cv = (await one('SELECT * FROM covers WHERE id=$1', [c.job.payload.coverId]))!, asset = (await one('SELECT * FROM assets WHERE id=$1', [cv.mp3_asset_id]))!;
    const r = await ace(c, p, 'vocal_check', cv.id, asset, 'song_describe'), lines = parseLyrics(r.lyrics ?? '').length, qc = structuredClone(cv.qc), k = qc.checks.find((x: any) => x.id === 'instrumental');
    Object.assign(k, lines ? { status: 'fail', detail: `ACE Music heard ${lines} line${lines > 1 ? 's' : ''} of singing in this track.` } : { status: 'pass', detail: 'ACE Music found no sung words in this track.' });
    qc.verdict = worst(qc.checks); await update('covers', cv.id, { qc });
  },

  async cloud(c) {
    const p = await load(c), conn = await one('SELECT * FROM connections WHERE id=$1', [c.job.payload.connectionId]); if (!conn) throw new FatalError('That storage connection was removed.');
    const files = await projectFiles(p, conn.outputs), drive = await openDrive(conn), root = (settings(p).outputFolder || conn.folder).split('/').map((x: string) => safeName(x)).filter(Boolean);
    const need = files.reduce((n, f) => n + f.bytes, 0), quota = await drive.quota().catch(() => null);
    if (quota?.total && quota.total - quota.used < need) throw new FatalError(`There is not enough free space in ${conn.label}: ${mb(need)} needed, ${mb(Math.max(0, quota.total - quota.used))} free.`);
    await withTemp(async (dir) => {
      for (const [i, f] of files.entries()) {
        if (c.signal.aborted) throw new Error('Stopped');
        const path = [...root, ...f.path], key = path.join('/'), local = f.asset ? await toLocal(f.asset, dir) : join(dir, `t${i}`); if (!f.asset) await writeFile(local, f.text!);
        const sha = f.asset?.sha256 ?? (await hashFile(local)), old = await one('SELECT * FROM cloud_files WHERE connection_id=$1 AND path=$2', [conn.id, key]);
        await c.say(i / files.length, `Copying ${path.at(-1)} (${i + 1} of ${files.length})`);
        const there = old?.remote_id ? await drive.stat(old.remote_id) : null;
        if (there && old!.sha256 === sha && there.rev === old!.remote_rev) continue;
        const row = old ?? (await insert('cloud_files', { user_id: p.user_id, project_id: p.id, connection_id: conn.id, path: key }));
        await update('cloud_files', row.id, { status: 'uploading', error: null, updated_at: new Date() });
        try {
          // Someone changed the copy in the cloud since we wrote it: keep theirs and write ours beside it.
          const conflict = there && old!.remote_rev && there.rev !== old!.remote_rev, ext = extOf(path.at(-1)!), target = conflict ? [...path.slice(0, -1), `${path.at(-1)!.slice(0, ext ? -ext.length : undefined)} (studio copy ${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')})${ext}`] : path;
          const r = await drive.put(target, local, f.mime, conflict ? null : there?.id);
          if (r.bytes !== f.bytes) throw new Error(`${conn.label} stored ${r.bytes} bytes instead of ${f.bytes}`);
          await update('cloud_files', row.id, { status: 'confirmed', remote_id: r.id, remote_rev: r.rev, remote_url: r.url ?? null, bytes: r.bytes, sha256: sha, confirmed_at: new Date(), updated_at: new Date(), error: conflict ? 'The cloud copy had been edited, so this was saved next to it.' : null });
        } catch (e) { await update('cloud_files', row.id, { status: 'failed', error: (e as Error).message }); throw e; }
      }
    });
    await notify(p.user_id, 'upload_completed', `Saved to ${conn.label} · ${p.name}`, `${files.length} file${files.length === 1 ? '' : 's'} confirmed.`, p.id);
  },

  /** Files that nothing points to any more. */
  async clean(c) { for (const k of c.job.payload.keys) await removeObject(k); },
  async publish(c) {
    const pub = (await one('SELECT * FROM publications WHERE id=$1', [c.job.payload.publicationId]))!; if (pub.remote_id) return;
    const conn = await one('SELECT * FROM connections WHERE id=$1', [pub.connection_id]), rn = await one(`SELECT * FROM renders WHERE id=$1 AND status='done'`, [pub.render_id]);
    if (!conn || !rn?.video_asset_id) throw new FatalError('The account or the finished video is no longer available.'); if (!pub.rights_confirmed_at) throw new FatalError('Rights were not confirmed.');
    await update('publications', pub.id, { status: 'uploading', error: null });
    const v = (await one('SELECT * FROM assets WHERE id=$1', [rn.video_asset_id]))!, th = rn.thumbnail_asset_id ? await one('SELECT * FROM assets WHERE id=$1', [rn.thumbnail_asset_id]) : null, tick = (n: number) => c.say(n, 'Uploading the video');
    const r = await withTemp(async (dir) => pub.platform === 'youtube' ? uploadYouTube(pub, conn, await toLocal(v, dir), th ? await toLocal(th, dir) : null, tick) : uploadFacebook(pub, conn, await toLocal(v, dir), tick));
    const later = pub.publish_at && +new Date(pub.publish_at) > Date.now();
    await update('publications', pub.id, { status: later ? 'scheduled' : 'published', remote_id: r.id, remote_url: r.url, error: r.note, published_at: new Date(), upload_session: null });
    await notify(pub.user_id, 'published', `${later ? 'Scheduled' : 'Uploaded'} to ${conn.label}`, r.note ?? r.url, pub.project_id);
  },
};
const mb = (n: number) => `${(n / 1048576).toFixed(0)} MB`;

async function render(c: Ctx, preview: boolean) {
  const p = await load(c), rn = (await one('SELECT * FROM renders WHERE id=$1', [c.job.payload.renderId]))!; if (rn.status === 'done') return;
  const cv = (await one('SELECT * FROM covers WHERE id=$1', [rn.cover_id]))!, spec = fullDesign(rn.spec), show = await loadShow(p.id, cv, spec), t0 = Date.now();
  if (!show.lines.length) throw new FatalError('Synchronize the lyrics before rendering.');
  await update('renders', rn.id, { status: 'rendering', error: null });
  const audio = (await one('SELECT * FROM assets WHERE id=$1', [(spec.sound === 'singer' && cv.mixed_asset_id) || (cv.lossless_asset_id ?? cv.mp3_asset_id)]))!;
  const { file, dir, total } = await renderVideo({ renderId: rn.id, userId: p.user_id, show, audio, preview, signal: c.signal, onProgress: async (n) => { await q('UPDATE renders SET progress=$2 WHERE id=$1', [rn.id, n]); await c.say(n, preview ? 'Rendering a short preview' : 'Rendering the video'); } });
  const base = karaokeName((await songOf(p)) as any), tag = videoTag(spec, preview);
  const v = await saveAsset({ userId: p.user_id, projectId: p.id, kind: preview ? 'preview' : 'video', file, filename: `${base}${tag}.mp4`, mime: 'video/mp4', duration: total, meta: { renderId: rn.id, coverId: cv.id } }); let th: Row | null = null;
  if (!preview) { const f = join(dir, 'thumb.jpg'); await thumbnail(p.user_id, show, f, dir); th = await saveAsset({ userId: p.user_id, projectId: p.id, kind: 'thumbnail', file: f, filename: `${base}.jpg`, mime: 'image/jpeg', meta: { renderId: rn.id } }); }
  const secs = (Date.now() - t0) / 1000; await update('renders', rn.id, { status: 'done', progress: 1, video_asset_id: v.id, thumbnail_asset_id: th?.id ?? null, render_seconds: secs, finished_at: new Date() });
  await usage(p.user_id, 'render_seconds', secs, 0, p.id); await cleanRender(rn.id);
}

const TAKING_OUT = 'Taking the singer out of your recording', COMPARING = 'Comparing the new music with your recording';
/** Splits a recording into its music and its singer, and keeps both beside it. Versions that wait for that go on. If only the `words` are wanted, a quicker model takes out the singer alone; a clean one takes their place when the song is split after all. Returns the file with the singer, or null if nobody sings. */
async function splitRecording(p: Row, src: Row, dir: string, words: boolean, o: Options): Promise<string | null> {
  const file = await toLocal(src, dir), r: { voice: string; music?: string; duration: number } | null = await (words ? singerAlone : separate)(file, dir, o), song = (await songOf(p)) as any; if (!r) { await q(`UPDATE assets SET meta=meta||'{"sung":false}' WHERE id=$1`, [src.id]); return null; } // nobody has to look for them again
  const save = async (kind: string, file: string, name: string) => { const a = await saveAsset({ userId: p.user_id, projectId: p.id, kind, file, filename: `${name}.flac`, mime: 'audio/flac', duration: r.duration }); await sketch(a, file); return a.id as string; }, music = r.music ? await save('original_music', r.music, originalMusicName(song)) : null, voice = await save('original_voice', r.voice, originalVoiceName(song));
  const kept = await inTx(async (t) => {
    await lock(p.id, t); if (await (words ? hasSinger : isSplit)(src.id, t)) return null; const was = await one('SELECT voice_asset_id FROM parts WHERE source_asset_id=$1', [src.id], t), now = await one(`INSERT INTO parts (source_asset_id,project_id,music_asset_id,voice_asset_id) SELECT source_asset_id,id,$2,$3 FROM projects WHERE id=$1 AND source_asset_id=$4 ON CONFLICT (source_asset_id) DO UPDATE SET music_asset_id=$2, voice_asset_id=$3 RETURNING (SELECT cover_id FROM projects WHERE id=$1)`, [p.id, music, voice, src.id], t); if (!now) return null;
    if (was) await discard(await q('DELETE FROM assets WHERE id=$1 RETURNING storage_key, user_id', [was.voice_asset_id], t), t);
    if (music) for (const v of await q(`SELECT id FROM covers WHERE project_id=$1 AND source_asset_id=$2 AND status='fitting' ORDER BY version_no`, [p.id, src.id], t)) await enqueueFit(p, v.id, v.id !== now.cover_id, t); return now;
  });
  if (!kept) await dropAssets('id=ANY($1)', [[music, voice].filter(Boolean)]); return r.voice; // the song has another recording by now, or it was split meanwhile
}
/** The timing of an instrumental without a singer: as in the user's recording, mapped over by harmony. */
async function byHarmony(p: Row, cv: Row, ly: Row) {
  const src = (await one('SELECT a.duration_sec, n.features, n.detailed FROM assets a JOIN analyses n ON n.asset_id=a.id WHERE a.id=$1', [cv.source_asset_id ?? p.source_asset_id]))!; await analyzeAsset((await assetOf(cv.mp3_asset_id))!);
  const dst = (await one('SELECT features FROM analyses WHERE asset_id=$1', [cv.mp3_asset_id]))!; return synchronize({ lyrics: ly.body, source: { ...src.features, duration: src.duration_sec }, target: { ...dst.features, duration: cv.duration_sec }, notes: src.detailed?.notes });
}
/** A cover that Claude or the user hands in, with its singer or without. The file itself is kept until the version is finished, so its link is needed only once. */
async function importCover(c: Ctx, p: Row, cv: Row) {
  await c.say(0.1, 'Fetching the cover'); const held = await assetOf(cv.import.assetId), link = cv.import.lyricsUrl as string | undefined;
  await withTemp(async (dir) => {
    const raw = held ? await toLocal(held, dir) : join(dir, 'in'); if (!held) { if (!cv.import.url) throw new FatalError('The file for this version is gone. Add it again.'); await fetchTo(cv.import.url, raw); }
    const i = await identifyAudio(raw), copy = join(dir, 'sung.mp3'), meta = { coverId: cv.id, version: cv.version_no }, save = (kind: string, file: string, filename: string, mime: string) => saveAsset({ userId: p.user_id, projectId: p.id, kind, file, filename, mime, duration: i.duration, meta }); await c.say(0.5, 'Making a copy to listen to');
    let words = await wordsIn(raw); for (let n = 1; link && !words && n <= 3; n++) try { words = await wordsAt(link); break; } catch { await new Promise((r) => setTimeout(r, 1000 * n)); } // the song is worth more than its words: without them it still goes on
    await ffmpeg(['-loglevel', 'error', '-y', '-i', raw, '-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '320k', copy]); const kept = held ?? (await save('import', raw, `import${i.ext}`, i.mime)), sung = await save('sung', copy, `${sungName((await songOf(p)) as any, cv.version_no)}.mp3`, 'audio/mpeg'); await sketch(sung, copy);
    await inTx(async (t) => { const now = (await update('covers', cv.id, { status: 'splitting', sung_asset_id: sung.id, words: words || null, duration_sec: i.duration, import: { ...cv.import, assetId: kept.id } }, t))!; await fillWords(now, t); await enqueueSplit(p, cv.id, (await one('SELECT cover_id FROM projects WHERE id=$1', [p.id], t))!.cover_id !== cv.id, t); });
  });
}
/** Every file that a version uses. */
const filesOf = (cv: Row) => [cv.mp3_asset_id, cv.lossless_asset_id, cv.sung_asset_id, cv.voice_asset_id, cv.mixed_asset_id, cv.import?.assetId, cv.import?.stems?.music.asset, cv.import?.stems?.voice?.asset].filter(Boolean);
/** A worker that died between storing a file and recording it leaves that file behind. */
const dropLeftovers = (p: Row, cv: Row) => dropAssets(`project_id=$1 AND kind IN ('instrumental','sung','voice','mixed','import') AND meta->>'coverId'=$2 AND NOT id=ANY($3)`, [p.id, cv.id, filesOf(cv)]);

/** Validates, stores and links a recording. Earlier covers stay as they are. */
export async function attachSource(p: Row, given: string, name: string): Promise<Row> {
  const file = await soundOf(given), info = await identifyAudio(file, NOT_A_RECORDING), a = await saveAsset({ userId: p.user_id, projectId: p.id, kind: 'source', file, filename: withoutExt(safeName(name)) + info.ext, mime: info.mime, duration: info.duration, meta: { codec: info.codec, sampleRate: info.sampleRate, channels: info.channels, bitRate: info.bitRate } });
  await inTx(async (t) => { await lock(p.id, t); await forgetParts(p.id, t); await q('UPDATE projects SET source_asset_id=$2, prompt_id=NULL, cover_id=NULL, updated_at=now() WHERE id=$1', [p.id, a.id], t); });
  return a;
}

export type ProjectFile = FileOf<Row>;
/** Everything that belongs to a finished song, as files. */
export async function projectFiles(p: Row, outputs: string[]): Promise<ProjectFile[]> {
  const song = (await songOf(p)) as any, cv = p.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [p.cover_id]) : undefined;
  const rn = cv ? await one(`SELECT * FROM renders WHERE cover_id=$1 AND kind='full' AND status='done' ORDER BY created_at DESC LIMIT 1`, [cv.id]) : undefined, sy = cv ? await one('SELECT lines FROM syncs WHERE cover_id=$1', [cv.id]) : undefined;
  return layout<Row & { filename: string; mime: string; bytes: string }>({
    project: p as any, song, source: (await assetOf(p.source_asset_id)) as any, sung: (await assetOf(cv?.sung_asset_id)) as any, mixed: (await assetOf(cv?.mixed_asset_id)) as any, mp3: (await assetOf(cv?.mp3_asset_id)) as any, lossless: (await assetOf(cv?.lossless_asset_id)) as any, video: (await assetOf(rn?.video_asset_id)) as any, thumbnail: (await assetOf(rn?.thumbnail_asset_id)) as any, cover: cv as any,
    lyrics: (await one('SELECT body FROM lyrics WHERE project_id=$1', [p.id])) as any, lines: sy?.lines, prompts: (await q('SELECT * FROM prompts WHERE project_id=$1 ORDER BY created_at', [p.id])) as any,
    report: p.source_asset_id ? (await one('SELECT report FROM analyses WHERE asset_id=$1', [p.source_asset_id]))?.report : undefined, design: (await one('SELECT doc FROM designs WHERE project_id=$1', [p.id]))?.doc,
  }, outputs);
}
