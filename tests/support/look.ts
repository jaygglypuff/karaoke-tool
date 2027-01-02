/** What the browser checks of both versions share: a browser, a look for what is wrong with a page, and ears and eyes for the files it hands out. */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

function playwright(): any { const r = createRequire(import.meta.url); for (const p of ['playwright', process.env.PLAYWRIGHT, '/opt/node22/lib/node_modules/playwright']) try { if (p) return r(p); } catch { /* try the next place */ } throw new Error('Playwright was not found. Set PLAYWRIGHT to its folder.'); }
export const browser = (o: object = {}) => playwright().chromium.launch(o);
/** What a newer phone stores: next to the usual sound lies the same as spatial sound, in a format that other programs cannot read. `tracks` says in which order, `main` which of them the phone marks as the main one. */
export const PHONES: { name: string; tracks: string[]; main: number; picture: boolean }[] = [{ name: 'usual.mov', tracks: ['aac', 'alac'], main: 0, picture: true }, { name: 'spatial.mov', tracks: ['aac', 'alac'], main: 1, picture: true }, { name: 'turned.mp4', tracks: ['alac', 'aac'], main: 0, picture: true }, { name: 'memo.m4a', tracks: ['aac', 'alac'], main: 1, picture: false }];
export function phoneFile({ tracks, main, picture }: (typeof PHONES)[number], song: string, file: string): Buffer {
  const on = picture ? 1 : 0; execFileSync('ffmpeg', ['-v', 'error', '-y', ...(picture ? ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=12'] : []), '-i', song, ...(picture ? ['-map', '0:v', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-shortest'] : []), ...tracks.flatMap((c, i) => ['-map', `${on}:a`, `-c:a:${i}`, c, `-disposition:a:${i}`, i === main ? 'default' : '0']), file]);
  const b = readFileSync(file); for (let i = b.indexOf('stsd'); i >= 0; i = b.indexOf('stsd', i + 4)) { const at = b.indexOf('alac', i); if (at > 0 && at < i + 40) b.write('apac', at); } writeFileSync(file, b); return b;
}
export const probe = (f: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f]).toString());

type Part = () => Promise<void>;
/** Runs checks by name and counts what failed. Without a check of that name it fails too: nothing looked at is not a success. */
export function report() {
  let bad = 0; const check = (what: string, ok: unknown, detail: unknown = '') => { if (!ok) bad++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${detail === '' ? '' : `  (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`); };
  const run = async (parts: Record<string, Part>, only: string, chrome: any, shots?: string) => {
    let ran = 0; for (const [name, part] of Object.entries(parts)) { if (!name.includes(only)) continue; ran++; console.log(name); const t = Date.now(); try { await part(); } catch (e) { check('ran to the end', false, (e as Error).message.split('\n').slice(0, 6).join(' ')); for (const c of chrome.contexts()) { for (const p of c.pages()) if (shots) await p.screenshot({ path: join(shots, 'stopped.png') }).catch(() => {}); await c.close(); } } console.log(`  ${((Date.now() - t) / 1000).toFixed(0)} s`); }
    await chrome.close(); console.log(!ran ? `nothing is called "${only}"` : bad ? `${bad} failed` : 'all passed'); return bad || !ran ? 1 : 0;
  };
  return { check, run };
}
/** Clicks, and keeps the file that the page hands out. */
export const keeper = (dir: string) => { let n = 0; return async (page: any, click: () => Promise<unknown>) => { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), click()]), p = join(dir, `${++n} ${d.suggestedFilename()}`); await d.saveAs(p); return { path: p, name: d.suggestedFilename() as string }; }; };
/** The start of every line on the timing page, in seconds. */
export const times = (page: any): Promise<number[]> => page.locator('.lines li .mono').allTextContents().then((l: string[]) => l.map((t) => { const [m, s] = t.split(':').map(Number); return m * 60 + s; }));
/** What a finger, an eye or a screen reader would trip over on the page as it is now. */
export const trouble = (phone: boolean) => {
  document.querySelectorAll('details').forEach((d) => { d.open = true; }); const shown = (e: Element) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && !e.closest('dialog:not([open]), .sr') && !e.classList.contains('sr'); }, page = document.querySelector('dialog[open]') ?? document, all = (q: string) => [...page.querySelectorAll<HTMLElement>(q)].filter(shown), called = (e: HTMLElement) => (e.getAttribute('aria-label') || e.textContent || (e as HTMLInputElement).name || e.tagName).trim().slice(0, 30), out: string[] = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`wider than the screen: ${document.documentElement.scrollWidth}`);
  for (const e of all('button, a[href], input:not([type=file]), select, textarea')) if (!e.closest('[aria-hidden]') && !(e.textContent?.trim() || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.getAttribute('title') || (e as HTMLInputElement).labels?.length)) out.push(`no name: ${e.outerHTML.slice(0, 90)}`);
  for (const e of all('b, p, span, label, h1, h2, h3, dt, dd, code')) if (e.clientWidth && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX === 'visible') out.push(`text sticks out of its place: ${called(e)}`);
  for (const e of all('.copy.long code')) if (e.clientWidth < 0.6 * e.parentElement!.clientWidth) out.push(`squeezed into a narrow column: ${called(e)}`);
  if (!phone) return out; for (const e of all('input:not([type=file], [type=range], [type=checkbox], [type=color]), select, textarea')) if (parseFloat(getComputedStyle(e).fontSize) < 16) out.push(`the phone would zoom in on: ${called(e)}`);
  for (const e of all('button, a[href], select, summary, input:not([type=file]), textarea')) {
    if ((e as HTMLButtonElement).disabled || e.closest('p, .note, [aria-hidden]')) continue; e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior }); const own = [e, ...((e as HTMLInputElement).labels ?? [])], r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hits = (dx: number, dy: number) => { const t = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, x + dx)), y + dy); return !!t && own.some((o) => o === t || o.contains(t)); };
    if (!hits(0, -21) || !hits(0, 21)) out.push(`too low for a finger: ${called(e)} ${Math.round(r.width)}x${Math.round(r.height)}`); else if (!hits(-15, 0) || !hits(15, 0)) out.push(`too narrow for a finger: ${called(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  } scrollTo(0, 0); return out;
};
/** What FFmpeg hears in a file: one channel, 4000 values a second. */
export const hear = (file: string) => { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '4000', '-f', 'f32le', '-'], { maxBuffer: 1e9 }); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
/** How loud FFmpeg finds a file, and its highest point between the samples. */
export const loudness = (file: string) => { const t = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { maxBuffer: 1e9 }).stderr.toString(), last = (x: RegExp) => Number([...t.matchAll(x)].at(-1)?.[1]); return { lufs: last(/I:\s+(-?[\d.]+) LUFS/g), peak: last(/Peak:\s+(-?[\d.]+) dBFS/g) }; };
/** Where five seconds of `a`, from second `at`, are found in `b`, and how alike they are (1 is the same). */
export function match(a: Float32Array, b: Float32Array, at: number) { const n = 20_000, i0 = Math.round(at * 4000); let best = { off: 0, like: -1 }; for (let d = -2000; d <= 2000; d++) { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < n; i += 3) { const x = a[i0 + i], y = b[i0 + d + i] ?? 0; ab += x * y; aa += x * x; bb += y * y; } const like = ab / Math.sqrt(aa * bb || 1); if (like > best.like) best = { off: d / 4000, like }; } return best; }
/** How much of the lyrics on screen is in the colour of sung words, at one moment of a video. */
export function sung(file: string, t: number) { const b = execFileSync('ffmpeg', ['-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=960:540', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1e9 }); let warm = 0, white = 0; for (let i = 0; i < b.length; i += 3) { const [r, g, c] = [b[i], b[i + 1], b[i + 2]]; if (r > 170 && g > 120) { if (r - c > 60) warm++; else if (c > 170) white++; } } return warm / (warm + white || 1); }
/** Memory of everything this script has started, in MB. */
export const memory = () => { const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,rss=']).toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)), mine = new Set([process.pid]); for (let k = 0; k < 6; k++) for (const [p, pp] of rows) if (mine.has(pp)) mine.add(p); return Math.round(rows.filter(([p]) => mine.has(p) && p !== process.pid).reduce((n, r) => n + r[2], 0) / 1024); };
