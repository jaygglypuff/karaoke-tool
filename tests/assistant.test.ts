/** The assistant against a test-only stand-in for the Claude API: streaming, tool calls, saved history, and what it is not able to do. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { startStudio, type Client, type Studio } from './support/studio.ts';

let s: Studio, c: Client, api: Server; const asked: any[] = []; let script: any[][] = [], stops: string[] = [];
beforeAll(async () => {
  api = createServer(async (req, res) => {
    const b: Buffer[] = []; for await (const x of req) b.push(x as Buffer); asked.push(JSON.parse(Buffer.concat(b).toString())); const blocks = script.shift()!, stop = stops.shift() ?? (blocks.some((x) => x.type === 'tool_use') ? 'tool_use' : 'end_turn');
    res.writeHead(200, { 'content-type': 'text/event-stream' }); const ev = (o: any) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
    ev({ type: 'message_start', message: { id: `msg_${asked.length}`, type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    blocks.forEach((x, index) => { ev({ type: 'content_block_start', index, content_block: x.type === 'text' ? { type: 'text', text: '' } : { ...x, input: {} } }); ev({ type: 'content_block_delta', index, delta: x.type === 'text' ? { type: 'text_delta', text: x.text } : { type: 'input_json_delta', partial_json: JSON.stringify(x.input) } }); ev({ type: 'content_block_stop', index }); });
    ev({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 2 } }); ev({ type: 'message_stop' }); res.end();
  }); await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  s = await startStudio({ ANTHROPIC_API_KEY: 'stand-in', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(api.address() as any).port}` }); c = s.client(); await c.register();
}, 60_000);
afterAll(async () => { await s?.stop(); api?.close(); });
const say = async (text: string) => (await (await c.raw('POST', '/api/assistant', { text, context: '/' })).text()).split('\n\n').filter(Boolean).map((x) => JSON.parse(x.slice(6)));
const results = () => asked.at(-1).messages.at(-1).content.filter((x: any) => x.type === 'tool_result').map((x: any) => (typeof x.content === 'string' ? x.content : x.content[0].text));

test('tools act on the signed-in account and the reply streams', async () => {
  const { id } = await c.post('/api/projects', { song: { title: 'Mine', artist: 'Me' }, confirmed: true }), other = s.client(); await other.register(); const theirs = (await other.post('/api/projects', { song: { title: 'Private', artist: 'Them' }, confirmed: true })).id;
  script = [[{ type: 'tool_use', id: 't1', name: 'list_projects', input: {} }, { type: 'tool_use', id: 't2', name: 'get_project', input: { id: theirs } }], [{ type: 'text', text: 'You have one project.' }]];
  const out = await say('What do I have?'); expect(out.filter((x) => x.step)).toHaveLength(2); expect(out.map((x) => x.text ?? '').join('')).toContain('You have one project.'); expect(out.at(-1)).toEqual({ done: true });
  const [list, denied] = results(); expect(list).toContain(id); expect(list).not.toContain('Private'); expect(denied).toMatch(/not found|no longer|does not exist/i); expect(asked[0]).toMatchObject({ fallbacks: 'default' });
});
test('history is kept and only ever added to', async () => {
  const before = asked.at(-1).messages; script = [[{ type: 'text', text: 'Yes.' }]]; await say('Sure?'); const now = asked.at(-1).messages;
  const bare = (m: any[]) => JSON.stringify(m.map(({ role, content }) => ({ role, content }))); expect(bare(now.slice(0, before.length))).toBe(bare(before)); expect(now.at(-2).role).toBe('assistant'); expect(now.at(-1).content).toContain('Sure?'); expect((await c.get('/api/assistant')).thread.transcript).toHaveLength(4);
});
test('a declined request is said plainly and leaves the history usable', async () => {
  script = [[]]; stops = ['refusal']; const out = await say('Something declined'); expect(out.map((x) => x.text ?? '').join('')).toMatch(/declined/); script = [[{ type: 'text', text: 'Here.' }]]; await say('Hello'); expect(JSON.stringify(asked.at(-1).messages)).not.toContain('Something declined');
});
test('it has no tool for rights, approval or publishing, and no key reaches the browser', async () => {
  const names = asked[0].tools.map((t: any) => t.name).join(' '); expect(names).not.toMatch(/approve|right|publish|submit|delete/); expect(JSON.stringify(await c.get('/api/status'))).not.toContain('stand-in');
});
