import type { IncomingMessage } from 'node:http';
/** Everything a caller sends to a stand-in. If the caller is gone half-way, as when a worker is stopped, nobody waits for an answer any more. */
export async function body(r: IncomingMessage): Promise<Buffer> {
  const c: Buffer[] = []; try { for await (const x of r) c.push(x as Buffer); } catch (e) { if (r.destroyed) return new Promise(() => {}); throw e; } return Buffer.concat(c);
}
