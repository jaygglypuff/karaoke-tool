import { env } from '../env.ts';
import { one, update, type Row } from '../db.ts';
import { FatalError, getJson, HttpError, seal, unseal } from '../util.ts';

export type Provider = 'google-drive' | 'dropbox' | 'onedrive' | 's3' | 'youtube' | 'facebook';
type Family = keyof typeof env.oauth;
export const FAMILY: Record<string, Family> = { 'google-drive': 'google', youtube: 'google', login: 'google', dropbox: 'dropbox', onedrive: 'microsoft', facebook: 'meta' };
export const PROVIDER_NAME: Record<string, string> = { 'google-drive': 'Google Drive', dropbox: 'Dropbox', onedrive: 'OneDrive', s3: 'S3-compatible storage', youtube: 'YouTube', facebook: 'Facebook Page' };
const graph = process.env.META_GRAPH_VERSION || 'v23.0';
export const META = `https://graph.facebook.com/${graph}`, META_VIDEO = `https://graph-video.facebook.com/${graph}`;
const CFG: Record<Family, { auth: string; token: string; extra: Record<string, string> }> = {
  google: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false' } },
  dropbox: { auth: 'https://www.dropbox.com/oauth2/authorize', token: 'https://api.dropboxapi.com/oauth2/token', extra: { token_access_type: 'offline' } },
  microsoft: { auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', extra: {} },
  meta: { auth: `https://www.facebook.com/${graph}/dialog/oauth`, token: `${META}/oauth/access_token`, extra: {} },
};
/** The narrowest scopes that do the job: Drive and OneDrive only expose files this app creates. */
const SCOPE: Record<string, string> = {
  login: 'openid email profile', 'google-drive': 'openid email https://www.googleapis.com/auth/drive.file', youtube: 'openid email https://www.googleapis.com/auth/youtube.upload',
  dropbox: 'account_info.read files.content.write files.content.read files.metadata.read', onedrive: 'offline_access User.Read Files.ReadWrite.AppFolder', facebook: 'pages_show_list,pages_read_engagement,pages_manage_posts',
};
export const configured = (p: string) => p === 's3' || !!(env.oauth[FAMILY[p]]?.id && env.oauth[FAMILY[p]]?.secret);
export const redirectUri = (f: Family) => `${env.appUrl}/api/oauth/${f}/callback`;
export function authorizeUrl(purpose: string, state: string) {
  const f = FAMILY[purpose], c = CFG[f];
  return `${c.auth}?${new URLSearchParams({ client_id: env.oauth[f].id, redirect_uri: redirectUri(f), response_type: 'code', scope: SCOPE[purpose], state, ...(purpose === 'login' ? {} : c.extra) })}`;
}
export interface Tokens { access_token: string; refresh_token?: string; expires_at?: number; id_token?: string; [k: string]: unknown }
async function tokenCall(f: Family, body: Record<string, string>): Promise<Tokens> {
  const t = await getJson(CFG[f].token, { method: 'POST', body: new URLSearchParams({ client_id: env.oauth[f].id, client_secret: env.oauth[f].secret, ...body }) });
  return { ...t, expires_at: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined };
}
export const exchange = (f: Family, code: string) => tokenCall(f, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(f) });

/** A working access token, refreshed and stored when needed. */
export async function accessToken(conn: Row): Promise<string> {
  const c = (await one('SELECT * FROM connections WHERE id=$1', [conn.id]))!, t = JSON.parse(unseal(c.credentials)) as Tokens;
  if (!t.expires_at || t.expires_at > Date.now() + 120_000 || !t.refresh_token) return t.access_token;
  try {
    const n = await tokenCall(FAMILY[c.provider], { grant_type: 'refresh_token', refresh_token: t.refresh_token });
    const merged = { ...t, ...n, refresh_token: n.refresh_token ?? t.refresh_token };
    await update('connections', c.id, { credentials: seal(JSON.stringify(merged)) });
    return merged.access_token;
  } catch (e) {
    if (e instanceof HttpError && e.status >= 400 && e.status < 500) { await update('connections', c.id, { status: 'expired', error: 'Access was withdrawn or has expired. Connect again.' }); throw new FatalError(`${PROVIDER_NAME[c.provider]} no longer accepts this connection. Connect it again.`); }
    throw e;
  }
}
export async function accountLabel(purpose: string, t: Tokens): Promise<string> {
  const h = { authorization: `Bearer ${t.access_token}` };
  if (FAMILY[purpose] === 'google') return (await getJson('https://openidconnect.googleapis.com/v1/userinfo', { headers: h })).email;
  if (purpose === 'dropbox') return (await getJson('https://api.dropboxapi.com/2/users/get_current_account', { method: 'POST', headers: h })).email;
  if (purpose === 'onedrive') { const u = await getJson('https://graph.microsoft.com/v1.0/me', { headers: h }); return u.mail ?? u.userPrincipalName; }
  return PROVIDER_NAME[purpose];
}
