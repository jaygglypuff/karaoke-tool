/** How many threads the splitter gets. That shows only while it works. */
import { expect, test } from 'vitest';
import { paced } from '../src/server/services/pace.ts';

/** Takes `rounds` pieces through a model that needs so long with each number of threads. */
async function work(needs: Record<number, number>, rounds: number, tries = Object.keys(needs).map(Number)) {
  let clock = 0, open = 0; const opened: number[] = [], found: number[] = [], out: string[] = [];
  const r = paced(tries, async (threads) => { opened.push(threads); expect(++open, 'one at a time').toBe(1); return { run: async (x: number) => { clock += needs[threads]; return `${x} with ${threads}`; }, close: async () => { open--; } }; }, { now: () => clock, found: (n) => found.push(n) });
  for (let i = 0; i < rounds; i++) out.push(await r.run(i)); await r.close(); expect(open).toBe(0); return { opened, out, found: found.at(-1) };
}
test('every number is tried on one piece, and the rest goes on with the one that was quickest', async () => {
  expect(await work({ 4: 100, 8: 60, 16: 40 }, 5)).toEqual({ opened: [4, 8, 16], out: ['0 with 4', '1 with 8', '2 with 16', '3 with 16', '4 with 16'], found: 16 });
  expect(await work({ 4: 100, 8: 60, 16: 90 }, 5)).toMatchObject({ opened: [4, 8, 16, 8], found: 8 });
});
test('more threads have to be worth it: what saves less than a fifth is left to the other programs on that computer', async () => {
  expect(await work({ 4: 100, 8: 90, 16: 85 }, 4)).toMatchObject({ opened: [4, 8, 16, 4], found: 4 }); expect(await work({ 4: 100, 8: 60, 16: 55 }, 4)).toMatchObject({ opened: [4, 8, 16, 8], found: 8 });
});
test('a slow moment at the start does not hide that many threads are quicker', async () => { expect(await work({ 4: 100, 8: 110, 16: 50 }, 4)).toMatchObject({ opened: [4, 8, 16], found: 16 }); });
test('nothing is tried where there is no choice, and a short song ends before all have been tried', async () => {
  expect(await work({ 4: 100 }, 3)).toMatchObject({ opened: [4], found: undefined }); expect(await work({ 4: 100, 8: 60, 16: 40 }, 2)).toMatchObject({ opened: [4, 8], found: 8 }); expect(await work({ 4: 100, 8: 60 }, 0)).toMatchObject({ opened: [] });
});
