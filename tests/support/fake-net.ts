/** Preloaded into test processes: sends calls for outside services to the test server, so tests never touch the network. */
const real = globalThis.fetch, base = process.env.FAKE_NET!, local = /^(127\.0\.0\.1|localhost)$/;
globalThis.fetch = ((input: any, init?: any) => { const u = new URL(typeof input === 'string' ? input : input.url ?? input.href); return local.test(u.hostname) ? real(input, init) : real(`${base}/${u.hostname}${u.pathname}${u.search}`, init); }) as typeof fetch;
