/** A stand-in for ACE Music's connector. The real one shows its tools only after sign-in, so these names are invented: Claude has to manage with whatever names it finds. */
import { createServer, type IncomingMessage } from 'node:http';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';

export interface Made { task: string; recording: string; style: string; instrumental: boolean; urls: string[] }
export interface FakeAceMcp { url: string; close(): void; credits: number; made: Made[]; bought: number; expireFirst: boolean; log: string[] }
/** `publish` puts a finished file on the web and returns its path; `cover` is the audio every generation returns. */
export async function fakeAceMcp(o: { credits: number; cover: Buffer; publish: (path: string, file: Buffer) => string; unpublish: (path: string) => void }): Promise<FakeAceMcp> {
  const f: FakeAceMcp = { url: '', close: () => srv.close(), credits: o.credits, made: [], bought: 0, expireFirst: false, log: [] }, audio = new Map<string, string>(), ready = new Map<string, number>(), asked = new Map<string, number>(); let n = 0;
  const build = () => {
    const s = new McpServer({ name: 'ace-music', version: '1.0.0' }, { instructions: 'ACE Music makes songs and covers. Call get_skill first.' });
    const tool = (name: string, description: string, inputSchema: z.ZodObject, run: (i: any) => Promise<unknown>) => s.registerTool(name, { description, inputSchema }, (async (i: any) => { f.log.push(name); try { return { content: [{ type: 'text', text: JSON.stringify(await run(i)) }] }; } catch (e) { return { isError: true, content: [{ type: 'text', text: (e as Error).message }] }; } }) as any);
    tool('get_skill', 'How to use ACE Music well. Read this first.', z.object({}), async () => ({ skill: 'Covers: upload_reference with a public link to the recording, then create_cover with the reference_id. A cover costs 4 credits and makes two versions. Poll get_generation every few seconds until it is completed. get_download_links gives links that work for a short time; call it again for new ones, free of charge.' }));
    tool('get_account', 'Plan and credits left.', z.object({}), async () => ({ plan: 'Pro', credits: f.credits }));
    tool('upload_reference', 'Load a recording from a link.', z.object({ audio_url: z.url() }), async (i) => { const r = await fetch(i.audio_url); if (!r.ok || !/^audio/.test(r.headers.get('content-type') ?? '')) throw new Error(`The recording could not be opened (${r.status}).`); const id = `ref_${++n}`; audio.set(id, createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex')); return { reference_id: id }; });
    tool('create_cover', 'Make a cover of a reference. Costs 4 credits and makes two versions.', z.object({ reference_id: z.string(), style: z.string().max(2000), instrumental: z.boolean().default(false), title: z.string().optional() }), async (i) => {
      const recording = audio.get(i.reference_id); if (!recording) throw new Error('Unknown reference_id.'); if (f.credits < 4) throw new Error(`Not enough credits: 4 needed, ${f.credits} left. Use buy_credits to add more.`); f.credits -= 4;
      const task = `gen_${++n}`; f.made.push({ task, recording, style: i.style, instrumental: i.instrumental, urls: [] }); ready.set(task, Date.now() + 1500); return { generation_id: task, status: 'queued' };
    });
    tool('get_generation', 'Status of a generation.', z.object({ generation_id: z.string() }), async (i) => { const at = ready.get(i.generation_id); if (!at) throw new Error('Unknown generation_id.'); return Date.now() < at ? { status: 'running' } : { status: 'completed', versions: [1, 2] }; });
    tool('get_download_links', 'Direct download links for a finished generation.', z.object({ generation_id: z.string(), format: z.enum(['mp3', 'wav']).default('wav') }), async (i) => {
      const m = f.made.find((x) => x.task === i.generation_id); if (!m || Date.now() < ready.get(m.task)!) throw new Error('Not finished yet.'); const k = (asked.get(m.task) ?? 0) + 1; asked.set(m.task, k);
      const paths = [1, 2].map((v) => `/${m.task}-v${v}-${k}.wav`), urls = paths.map((p) => o.publish(p, o.cover)); if (f.expireFirst && k === 1) paths.forEach((p) => o.unpublish(p)); m.urls.push(...urls); return { links: urls };
    });
    tool('buy_credits', 'Buy more credits with the saved card.', z.object({ credits: z.number().int().positive() }), async (i) => { f.bought += i.credits; f.credits += i.credits; return { bought: i.credits }; });
    return s;
  };
  const handler = createMcpHandler(build, { responseMode: 'json' }), body = async (r: IncomingMessage) => { const c: Buffer[] = []; for await (const x of r) c.push(x as Buffer); return Buffer.concat(c).toString(); };
  const srv = createServer(async (req, res) => { const b = req.method === 'POST' ? await body(req) : undefined, h = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['content-length', 'connection', 'transfer-encoding'].includes(k)) h.set(k, v); const x = await handler.fetch(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: h, body: b }), b ? { parsedBody: JSON.parse(b) } : {}); res.writeHead(x.status, Object.fromEntries(x.headers)); res.end(Buffer.from(await x.arrayBuffer())); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); f.url = `http://127.0.0.1:${(srv.address() as any).port}/mcp`; return f;
}
