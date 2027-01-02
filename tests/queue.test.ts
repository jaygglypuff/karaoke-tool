/** What is done first. One worker works on singers, one piece at a time, and a piece can take minutes. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Client, startStudio, type Studio } from './support/studio.ts';

let s: Studio, c: Client, user: string, db: typeof import('../src/server/db.ts'), queue: typeof import('../src/server/jobs/queue.ts'); const names = new Map<string, string>();
beforeAll(async () => {
  s = await startStudio(); c = s.client(); await c.register(); user = (await s.db.query('SELECT id FROM users')).rows[0].id; // no worker: the test takes the work itself
  process.env.DATABASE_URL = (s.db as any).options.connectionString; db = await import('../src/server/db.ts'); queue = await import('../src/server/jobs/queue.ts');
}, 60_000);
afterAll(async () => { await db?.pool.end(); await s?.stop(); });

const song = async (title: string) => { const { id } = await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, settings: { workflow: 'reproduce' } }); names.set(id, title); return id as string; };
const put = (type: string, projectId: string, payload = {}) => queue.enqueue({ type, userId: user, projectId, payload }), taken = async () => { const out: string[] = []; for (let j; (j = await queue.claim('voice', 'me')); ) out.push(`${j.type} ${names.get(j.project_id)}`); return out; };

test('of the work on singers, what somebody waits for comes first, and what is only done in advance comes last', async () => {
  const [one, two, three, four] = [await song('one'), await song('two'), await song('three'), await song('four')]; await s.db.query(`INSERT INTO covers (project_id,version_no,caption,reference_mode,status,origin) VALUES ($1,1,'','audio','fitting','reproduced')`, [two]); // its new music is here, and waits for its singer
  await put('separate', one); await put('separate', two); await put('fit', three, { spare: true }); await put('words', three); await put('fit', four); expect(await taken()).toEqual(['separate two', 'fit four', 'fit three', 'words three', 'separate one']);
});
test('a song that is paused keeps its words waiting until it goes on', async () => {
  const id = await song('paused'); await c.post('/api/projects/actions', { ids: [id], action: 'pause' }); await put('words', id); expect(await taken()).toEqual([]); await c.post('/api/projects/actions', { ids: [id], action: 'resume' }); expect(await taken()).toEqual(['words paused']);
});
