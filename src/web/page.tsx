/** Pages that are fetched when they are needed, and what to show when that fails or a page breaks. */
import { Component, useEffect, useReducer, useState, type ComponentType, type ReactNode } from 'react';
import { ApiError, askAgain, client, useFailure } from './api.ts';
import { Button, Empty, Spinner } from './ui.tsx';

const parts: (() => Promise<unknown>)[] = [];
export const fetchLater = (get: () => Promise<unknown>) => { parts.push(get); };
/** Fetches all pages and the like while nobody is waiting. After that, neither a lost connection nor an update of the studio can keep one from opening. */
export function fetchRest() {
  const go = () => { for (const get of parts) get().catch(() => { /* tried again when it is needed */ }); }; if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 1500 }); else setTimeout(go, 1500);
}
const answers = () => fetch(document.baseURI, { cache: 'no-store' }).then((r) => r.ok, () => false);

export function page<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  let Got: ComponentType<P> | null = null, asked: Promise<void> | null = null; const get = () => (asked ??= load().then((c) => { Got = c; }, (e) => { asked = null; throw e; })); fetchLater(get);
  return function Page(props: P) {
    const [, draw] = useReducer((n: number) => n + 1, 0), [bad, setBad] = useState(false), open = (failed: () => void) => { setBad(false); get().then(draw, failed); }, sorry = () => setBad(true);
    useEffect(() => { if (Got) return; const f = () => open(sorry); f(); addEventListener('online', f); return () => removeEventListener('online', f); }, []); // eslint-disable-line
    if (Got) return <Got {...props} />; if (!bad) return <Spinner />;
    // If the site answers but this file is gone, the studio was updated while the page was open. Starting afresh gets the new one.
    return <Empty title="This page could not be loaded" action={<Button onClick={() => open(async () => ((await answers()) ? location.reload() : sorry()))}>Try again</Button>}>Your connection may be gone for a moment.</Empty>;
  };
}
/** Stands where something from the studio will appear. If it does not come, this says why and keeps asking, unless the answer would be the same. */
export function Loading() {
  const [since] = useState(Date.now), failed = useFailure(since), [bad, setBad] = useState<Error | null>(null), final = bad instanceof ApiError && bad.status >= 400 && bad.status < 500; useEffect(askAgain, []); useEffect(() => { if (failed) setBad(failed); }, [failed]);
  useEffect(() => { if (!bad || final) return; const t = setInterval(askAgain, 10_000); return () => clearInterval(t); }, [bad, final]);
  return bad ? <Empty title="This could not be loaded" action={<Button onClick={() => { setBad(null); askAgain(); }}>Try again</Button>}>{bad.message}{!final && ' This page keeps trying by itself.'}</Empty> : <Spinner />;
}
/** Keeps the menu and everything else usable when something on a page breaks. */
export class Guard extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false }; static getDerivedStateFromError = () => ({ broken: true });
  render() { return this.state.broken ? <Empty title="Something on this page went wrong" action={<div className="row"><Button onClick={() => { void client.resetQueries(); this.setState({ broken: false }); }}>Try again</Button><Button kind="quiet" onClick={() => location.reload()}>Reload the page</Button></div>}>What you saved is safe.</Empty> : this.props.children; }
}
