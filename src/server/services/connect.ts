import { env } from '../env.ts';
import { insert, one, update } from '../db.ts';
import { getJson, seal, UserError } from '../util.ts';
import { META, type Tokens } from './oauth.ts';
import { facebookPages } from './publish.ts';
export { accountLabel, authorizeUrl, configured, exchange, FAMILY, PROVIDER_NAME } from './oauth.ts';

/** One connection per Page. Page tokens taken from a long-lived user token do not expire on a schedule. */
export async function facebookConnect(userId: string, t: Tokens) {
  const long = await getJson(`${META}/oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: env.oauth.meta.id, client_secret: env.oauth.meta.secret, fb_exchange_token: t.access_token })}`);
  const pages = await facebookPages(long.access_token, META); if (!pages.length) throw new UserError('No Facebook Pages were shared with this app.');
  for (const p of pages) {
    const label = `Facebook Page (${p.name})`, v = { credentials: seal(JSON.stringify({ access_token: p.access_token, page_id: p.id })), status: 'connected', error: null }, old = await one('SELECT id FROM connections WHERE user_id=$1 AND provider=$2 AND label=$3', [userId, 'facebook', label]);
    if (old) await update('connections', old.id, v); else await insert('connections', { user_id: userId, provider: 'facebook', label, ...v });
  }
}
