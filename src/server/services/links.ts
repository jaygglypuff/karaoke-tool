import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { env } from '../env.ts';

/** Short-lived links that work without signing in, so another service can fetch one recording or hand in one cover. */
const key = () => Buffer.from(hkdfSync('sha256', env.appSecret, 'kcs', 'signed-links', 32));
const sign = (s: string) => createHmac('sha256', key()).update(s).digest();
export const LINK_MINUTES = 120;
export type LinkUse = 'recording' | 'cover';
export function makeLink(use: LinkUse, id: string, name = ''): string {
  const body = Buffer.from(JSON.stringify([use, id, Math.floor(Date.now() / 1000) + LINK_MINUTES * 60])).toString('base64url');
  return `${env.appUrl}/link/${use}/${body}.${sign(body).toString('base64url')}${name ? `/${encodeURIComponent(name)}` : ''}`;
}
export function readLink(use: LinkUse, token: string): string | null {
  const [body, mac = ''] = token.split('.'), got = Buffer.from(mac, 'base64url'), want = sign(body);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const [u, id, exp] = JSON.parse(Buffer.from(body, 'base64url').toString()); return u === use && exp > Date.now() / 1000 ? id : null;
}
