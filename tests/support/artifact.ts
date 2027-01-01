/** Opens the built artifact version in a real browser and works it the way a person would. Needs `npm run build:artifact` and a Playwright that has Chromium. */
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { makeSong, words, writeWav } from './synth.ts';

const DIST = resolve(import.meta.dirname, '../../dist-artifact'), MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
/** Claude's own rules for an artifact page: its own files, and no other address. */
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' blob: data:";
export async function serve() {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('Run `npm run build:artifact` first.');
  const srv = createServer((q, r) => { const f = join(DIST, q.url === '/' ? 'index.html' : decodeURIComponent(q.url!.split('?')[0])); if (!f.startsWith(DIST) || !existsSync(f) || !statSync(f).isFile()) return void r.writeHead(404).end(); r.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'content-security-policy': CSP }); createReadStream(f).pipe(r); });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); return { url: `http://127.0.0.1:${(srv.address() as any).port}/`, close: () => srv.close() };
}

/** A short song and its "cover", with the true start of every line. */
export function files(dir: string) {
  mkdirSync(dir, { recursive: true }); const song = makeSong({ bpm: 120, lead: 'voice', short: true }), cover = makeSong({ bpm: 120, stretch: 1.02, offset: 0.6, lead: 'keys', short: true }), src = join(dir, '03 - Test Artist - River_Song.wav'), inst = join(dir, 'ace result.wav');
  writeWav(src, song.L, song.R); writeWav(inst, cover.L, cover.R); const text = `[Verse 1]\n${words(8).slice(0, 4).join('\n')}\n\n[Chorus]\n${words(8).slice(4).join('\n')}`;
  const as = (from: string, name: string, ...args: string[]) => { const f = join(dir, name); execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', from, ...args, f]); return f; };
  return { src, inst, text, truth: cover.lines, duration: cover.duration, as };
}

type Page = any; // Playwright's Page or Frame: it is not a dependency of this project
export const rights = async (p: Page) => { await p.getByLabel('How do you hold the rights?').selectOption('owner'); await p.locator('label.check', { hasText: 'I am allowed to use' }).click(); };
/** From the first screen to a song that waits for its instrumental. */
export async function addSong(p: Page, src: string, o: { title?: string; auto?: boolean } = {}) {
  await p.locator('input[type=file]').first().setInputFiles(src); await p.getByRole('heading', { name: 'New song' }).waitFor(); if (o.title) await p.getByRole('textbox', { name: 'Title' }).fill(o.title); await rights(p);
  if (o.auto) await p.getByRole('radio', { name: 'Run on its own' }).click(); await p.getByRole('button', { name: 'Start', exact: true }).click(); await p.getByRole('heading', { name: 'Make the instrumental' }).waitFor({ timeout: 90_000 });
}
export async function addCover(p: Page, inst: string) { await p.locator('.drop input[type=file]').first().setInputFiles(inst); await p.getByText('Technical checks').waitFor({ timeout: 90_000 }); }
export async function approve(p: Page) { await p.locator('label.check', { hasText: 'I have listened to this version' }).click(); await p.getByRole('button', { name: /^Approve version/ }).click(); await p.locator('#lyrics').waitFor(); }
export async function addLyrics(p: Page, text: string) { await p.locator('#lyrics').fill(text); await p.locator('label.check', { hasText: 'I wrote these lyrics or am allowed' }).click(); await p.getByRole('button', { name: 'Save lyrics' }).click(); }
export const tab = (p: Page, name: string) => p.getByRole('navigation', { name: 'Stages' }).getByRole('button', { name }).click();
