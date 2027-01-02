/** How many threads a model should get. A server may have many processors, but other programs use them as well, so what is worth it shows only while the model works. */
export interface Runner<X, Y> { run(x: X): Promise<Y>; close(): Promise<void> }
/** More threads have to save at least a fifth of the time. */
const WORTH = 0.8;
/** A model that runs many times, one piece after the other. Each of the first pieces is done with another number of threads, from the fewest to the most, and the rest with the one that was quickest. `found` hears about every number that is better than those before it. */
export function paced<X, Y>(tries: number[], open: (threads: number) => Promise<Runner<X, Y>>, o: { found?: (threads: number, ms: number) => void; now?: () => number } = {}): Runner<X, Y> {
  const now = o.now ?? (() => performance.now()); let at = 0, threads = tries[0], best = Infinity, model: Runner<X, Y> | undefined; const shut = async () => { await model?.close(); model = undefined; };
  return { close: shut, async run(x) {
    if (at >= tries.length || tries.length < 2) return (model ??= await open(threads)).run(x);
    const n = tries[at++]; model = await open(n); const t = now(), y = await model.run(x), ms = now() - t; if (ms < WORTH * best) { best = ms; threads = n; o.found?.(n, ms); }
    if (at < tries.length || n !== threads) await shut(); return y;
  } };
}
