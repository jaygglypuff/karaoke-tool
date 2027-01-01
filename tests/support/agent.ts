/** Connects to the studio the way a Claude chat does: OAuth first, then the official MCP client. */
import { createHash } from 'node:crypto';
import { Client as Mcp, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Client } from './studio.ts';

export const CALLBACK = 'https://claude.ai/api/mcp/auth_callback', HOST = 'https://93.184.216.34'; // a public address, answered by the stand-in
const VERIFIER = 'v'.repeat(50);
/** Claude introduces itself to the studio. Returns what it then asks the user to allow. */
export async function introduce(base: string): Promise<Record<string, string>> {
  const { client_id } = await (await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK] }) })).json() as any;
  return { client_id, redirect_uri: CALLBACK, response_type: 'code', code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'), code_challenge_method: 'S256' };
}
/** Trades the code that the user's answer brought back for access. */
export async function access(base: string, client_id: string, answer: string): Promise<string> {
  const r = await fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(answer).searchParams.get('code')!, client_id, redirect_uri: CALLBACK, code_verifier: VERIFIER }) }); return ((await r.json()) as any).access_token;
}
export async function signIn(c: Client): Promise<string> { const q = await introduce(c.base), { redirect } = await c.post('/api/apps/answer', { ...q, allow: true }); return access(c.base, q.client_id, redirect); }
/** One chat. Calling it runs a tool; a tool error becomes an exception. */
export async function chat(base: string, access: string) {
  const m = new Mcp({ name: 'test', version: '1' }); await m.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  return async (name: string, args: object = {}): Promise<any> => { const r: any = await m.callTool({ name, arguments: args as any }, { timeout: 120_000 }), t = r.content[0].text; if (r.isError) throw new Error(t); return JSON.parse(t); };
}
