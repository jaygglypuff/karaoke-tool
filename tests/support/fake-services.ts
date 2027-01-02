/** Test-only stand-ins for the song catalogues, Google (sign-in, Drive, YouTube), an S3 bucket, and the start of a task in Claude. */
import { createServer } from 'node:http';
import { body } from './body.ts';
import { createHash } from 'node:crypto';
export interface FakeServices { url: string; close(): void; drive: Map<string, any>; videos: any[]; s3: Map<string, Buffer>; files: Map<string, [Buffer, string, /** How long it takes, in milliseconds. */ wait?: number]>; driveDown: number; /** How many of the next calls to the bucket fail. */ s3Down: number; catalogue: (term: string) => any[]; /** MusicBrainz: its recordings, who wrote each, and how many of the next calls it refuses. */ brainz: { recordings: any[]; writers: Record<string, [role: string, name: string][]>; down: number; asked: number }; cut: number; /** Starting a task in Claude: the only token it takes, the chats that were opened, and refusals for the next calls. */ claude: { token: string; chats: string[]; refuse: [status: number, type: string, headers?: Record<string, string>][]; calls: number } }
export async function fakeServices(): Promise<FakeServices> {
  const f: FakeServices = { url: '', close: () => srv.close(), drive: new Map(), videos: [], s3: new Map(), files: new Map(), driveDown: 0, s3Down: 0, cut: 0, claude: { token: '', chats: [], refuse: [], calls: 0 }, brainz: { recordings: [], writers: {}, down: 0, asked: 0 }, catalogue: (t) => [{ trackId: 1, trackName: t.replace(/ Test Artist$/, ''), artistName: 'Test Artist', collectionName: 'Album', releaseDate: '2001-01-01', trackTimeMillis: 50_000, primaryGenreName: 'Pop', trackViewUrl: 'https://music.apple.com/x' }] };
  let n = 0; const sessions = new Map<string, any>();
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url!, 'http://x'), p = u.pathname, data = await body(req), json = (o: unknown, c = 200, h = {}) => { res.writeHead(c, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
    const file = f.files.get(p); if (file) { res.writeHead(200, { 'content-type': file[1] }); return setTimeout(() => res.end(file[0]), file[2] ?? 0); } if (p.startsWith('/93.184.216.34/')) { res.writeHead(404); return res.end(); }
    if (p === '/itunes.apple.com/search') return json({ results: f.catalogue(u.searchParams.get('term')!) });
    if (p.startsWith('/musicbrainz.org')) { const b = f.brainz, id = p.match(/\/recording\/([\w-]+)$/)?.[1]; b.asked++; if (b.down > 0) { b.down--; return json({ error: 'The MusicBrainz web server is currently busy. Please try again later.' }, 503); } return json(!id ? { recordings: b.recordings } : { id, relations: !b.writers[id] ? [] : [{ type: 'performance', 'target-type': 'work', work: { title: 'x', relations: b.writers[id].map(([type, name]) => ({ type, 'target-type': 'artist', artist: { name } })) } }] }); }
    if (/^\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_\w+\/fire$/.test(p) && req.method === 'POST') { // as documented: every accepted call opens another chat
      const k = f.claude, no = k.refuse.shift() ?? (req.headers.authorization === `Bearer ${k.token}` && req.headers['anthropic-version'] === '2023-06-01' ? undefined : [401, 'authentication_error'] as const); k.calls++;
      if (no) return json({ type: 'error', error: { type: no[1], message: 'A text for developers.' } }, no[0], no[2] ?? {}); const id = `session_${++n}`; k.chats.push(`https://claude.ai/code/${id}`); return json({ type: 'routine_fire', claude_code_session_id: id, claude_code_session_url: `https://claude.ai/code/${id}` });
    }
    if (p === '/www.youtube.com/oembed') return json({ title: 'Test Artist - Linked Song (Official Video)', author_name: 'Test Artist', thumbnail_url: 'https://i.ytimg.com/x.jpg' });
    if (p === '/oauth2.googleapis.com/token') return json({ access_token: 'g-token', refresh_token: 'g-refresh', expires_in: 3600 }); if (p === '/openidconnect.googleapis.com/v1/userinfo') return json({ sub: '1', email: 'studio@example.com', email_verified: true, name: 'Studio' });
    if (p.startsWith('/www.googleapis.com/')) {
      if (req.headers.authorization !== 'Bearer g-token' && !p.includes('/session/')) return json({ error: { message: 'bad token' } }, 401); const q = p.slice('/www.googleapis.com'.length), shape = (x: any) => ({ id: x.id, size: String(x.data?.length ?? 0), headRevisionId: x.rev, webViewLink: `https://drive.google.com/file/d/${x.id}`, trashed: false });
      if (q === '/drive/v3/about') return json({ storageQuota: { usage: '1000', limit: '15000000000' } });
      if (q === '/drive/v3/files' && req.method === 'GET') { const m = u.searchParams.get('q')!.match(/name='(.*?)' and '(.*?)' in parents/)!; return json({ files: [...f.drive.values()].filter((x) => x.folder && x.name === m[1] && x.parent === m[2]).map((x) => ({ id: x.id })) }); }
      if (q === '/drive/v3/files' && req.method === 'POST') { const b = JSON.parse(data.toString()), id = `d${++n}`; f.drive.set(id, { id, name: b.name, parent: b.parents[0], folder: true }); return json({ id }); }
      if (q.startsWith('/drive/v3/files/')) { const x = f.drive.get(q.split('/').pop()!); return x ? json(shape(x)) : json({ error: {} }, 404); }
      if (q.startsWith('/upload/drive/v3/files')) { if (f.driveDown-- > 0) return json({ error: { message: 'backend error' } }, 503); const prev = q.split('/')[5], b = JSON.parse(data.toString()), id = prev ?? `d${++n}`; sessions.set(id, { kind: 'drive', ...b }); return json({}, 200, { location: `https://www.googleapis.com/session/${id}` }); }
      if (q.startsWith('/upload/youtube/v3/videos')) { const id = `y${++n}`; sessions.set(id, { kind: 'yt', meta: JSON.parse(data.toString()), total: Number(req.headers['x-upload-content-length']), got: 0 }); return json({}, 200, { location: `https://www.googleapis.com/session/${id}` }); }
      if (q.startsWith('/upload/youtube/v3/thumbnails')) return json({});
      const s = sessions.get(q.split('/').pop()!)!, id = q.split('/').pop()!;
      if (s.kind === 'drive') { const x = { ...f.drive.get(id), id, ...(s.name ? { name: s.name, parent: s.parents[0] } : {}), data, rev: `r${++n}` }; f.drive.set(id, x); return json({ id }); }
      if (data.length) s.got += data.length; if (f.cut > 0 && data.length) { f.cut--; return req.socket.destroy(); } // the bytes arrived but the reply was lost
      if (s.got >= s.total) { s.done ??= (f.videos.push({ id, ...s.meta, bytes: s.got }), { id, status: { privacyStatus: s.meta.status.privacyStatus } }); return json(s.done); } res.writeHead(308, s.got ? { range: `bytes=0-${s.got - 1}` } : {}); return res.end();
    }
    if (p.startsWith('/bucket')) {
      const k = decodeURIComponent(p.slice(8)), o = f.s3.get(k), m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? ''), part = o && m ? o.subarray(+m[1], +m[2] + 1) : o; if (k && f.s3Down > 0) { f.s3Down--; res.writeHead(503); return res.end(); }
      if (req.method === 'PUT') { f.s3.set(k, data); res.writeHead(200, { etag: '"e"' }); return res.end(); } if (req.method === 'DELETE') { f.s3.delete(k); res.writeHead(204); return res.end(); } if (!k) { res.writeHead(200); return res.end(); }
      if (!o) { res.writeHead(404, { 'content-type': 'application/xml' }); return res.end(req.method === 'HEAD' ? undefined : '<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>'); }
      res.writeHead(m ? 206 : 200, { 'content-length': part!.length, etag: `"${createHash('md5').update(o).digest('hex')}"`, ...(m ? { 'content-range': `bytes ${m[1]}-${m[2]}/${o.length}` } : {}) }); return res.end(req.method === 'HEAD' ? undefined : part);
    }
    json({ error: `no stand-in for ${req.url}` }, 501);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); f.url = `http://127.0.0.1:${(srv.address() as any).port}`; return f;
}
