import { readSheet } from 'read-excel-file/node';
import { UserError } from '../util.ts';
import { RIGHTS_BASIS, type RightsBasis } from '../../shared/types.ts';
import { STREAMING } from './discovery.ts';

export interface BulkRow { row: number; title: string; artist: string; sourceUrl: string; version: string; lyrics: string; arrangement: string; rights: string; folder: string; basis: RightsBasis | null; problems: string[]; notes: string[] }
const COLUMNS: [keyof BulkRow, RegExp][] = [
  ['title', /^(song ?)?(title|name)$|^song$|^track( name)?$/], ['artist', /artist|performer|band/], ['sourceUrl', /url|link|source/], ['version', /version/], ['lyrics', /lyric/], ['arrangement', /arrange|style|preference/], ['rights', /right|licen|permission/], ['folder', /folder|output/],
];
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, ''), head = s.slice(0, s.indexOf('\n') + 1 || undefined), sep = ['\t', ';', ','].map((c) => [c, head.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; continue; }
    if (c === '"' && !cell) quoted = true; else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); } return rows.filter((r) => r.some((c) => c.trim()));
}
/** Reads what people write in a rights column. A bare "yes" confirms the basis chosen for the whole batch. */
export function rightsBasis(text: string, batch: RightsBasis | null): RightsBasis | null {
  const t = text.trim().toLowerCase().replace(/[_-]/g, ' '); if (/^(no|n|false|0|none|unknown|not)\b/.test(t)) return null; if (!t) return batch;
  if (t.replace(/ /g, '_') in RIGHTS_BASIS) return t.replace(/ /g, '_') as RightsBasis;
  if (/public domain/.test(t)) return 'public_domain'; if (/\bcc\b|creative commons|open/.test(t)) return 'open_licence'; if (/licen/.test(t)) return 'licensed'; if (/permission|permitted/.test(t)) return 'permission'; if (/own|mine|original|my /.test(t)) return 'owner';
  return /^(yes|y|true|1|x|✓|confirmed|ok)$/.test(t) ? batch : null;
}
function check(r: BulkRow, batch: RightsBasis | null): BulkRow {
  if (!r.title && !r.sourceUrl) r.problems.push('No song title or link');
  if (r.sourceUrl) { try { const u = new URL(r.sourceUrl); if (!/^https?:$/.test(u.protocol)) throw 0; if (STREAMING.test(u.hostname)) r.notes.push('The link only says which song it is. Add the recording as an audio or video file.'); } catch { r.problems.push('The source link is not a web address'); } }
  r.basis = rightsBasis(r.rights, batch); if (r.rights && !r.basis) r.notes.push(/^(no|false|n)\b/i.test(r.rights.trim()) ? 'Rights marked as not confirmed' : 'Choose how you hold the rights before this can start');
  else if (!r.basis) r.notes.push('Rights are not confirmed yet'); return r;
}
const blank = (row: number): BulkRow => ({ row, title: '', artist: '', sourceUrl: '', version: '', lyrics: '', arrangement: '', rights: '', folder: '', basis: null, problems: [], notes: [] });
export function fromTable(table: unknown[][], batch: RightsBasis | null): BulkRow[] {
  const rows = table.map((r) => r.map((c) => (c == null ? '' : String(c)).trim())), head = (rows[0] ?? []).map((h) => h.toLowerCase().replace(/[_-]/g, ' ').trim()), map = new Map<number, keyof BulkRow>();
  for (const [k, re] of COLUMNS) { const i = head.findIndex((h, n) => !map.has(n) && re.test(h)); if (i >= 0) map.set(i, k); }
  if (![...map.values()].some((k) => k === 'title' || k === 'sourceUrl')) throw new UserError('The first row must name the columns. Include at least "Song Title" or "Source URL".');
  return rows.slice(1).map((r, n) => { const o = blank(n + 2); for (const [i, k] of map) (o as any)[k] = (r[i] ?? '').slice(0, k === 'lyrics' ? 20_000 : 1000); return check(o, batch); });
}
/** One song per line: "Artist - Title", "Title by Artist", a title, or a link. */
export function fromLines(text: string, batch: RightsBasis | null): BulkRow[] {
  return text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '').trim()).filter(Boolean).map((l, n) => {
    const o = blank(n + 1); if (/^https?:\/\//i.test(l)) o.sourceUrl = l; else { const d = l.match(/^(.+?)\s+[-–—]\s+(.+)$/), by = !d && l.match(/^["“]?(.+?)["”]?\s+by\s+(.+)$/i); if (d) { o.artist = d[1]; o.title = d[2]; } else if (by) { o.title = by[1]; o.artist = by[2]; } else o.title = l; } return check(o, batch);
  });
}
export async function fromFile(buf: Buffer, name: string, batch: RightsBasis | null): Promise<BulkRow[]> {
  if (/\.xlsx$/i.test(name)) { const t = await readSheet(buf).catch(() => { throw new UserError('That Excel file could not be read. Save it as .xlsx or .csv and try again.'); }); return fromTable(t as unknown[][], batch); }
  if (/\.xls$/i.test(name)) throw new UserError('Old .xls files are not supported. Save it as .xlsx or .csv.'); const text = buf.toString('utf8');
  if (/\.txt$/i.test(name)) return fromLines(text, batch); return fromTable(parseCsv(text), batch);
}
