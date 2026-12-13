import { createPrivateKey, randomUUID, sign } from 'node:crypto';

const owner = 'cc9de596-9011-4d70-b3f5-4c5e49f6cec3';
const origin = 'https://crm-estetica-premium.vercel.app';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const deny = status => res.status(status).json({ ok: false });
  if (req.method !== 'POST') return deny(405);
  if (req.headers.origin !== origin || req.headers.host !== new URL(origin).host) return deny(403);
  const authorization = req.headers.authorization || '';
  if (!/^Bearer [\w.-]+$/.test(authorization)) return deny(401);
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: apikey, WA_MODULE_SIGNING_KEY: key } = process.env;
  if (!key || !apikey || !url) return deny(503);
  try {
    const options = { headers: { apikey, authorization }, signal: AbortSignal.timeout(10000), redirect: 'error' };
    const user = await fetch(new URL('/auth/v1/user', url), options);
    if (!user.ok || (await user.json()).id !== owner) return deny(403);
    const profile = await fetch(new URL('/rest/v1/profiles?select=role&id=eq.' + owner, url), options);
    if (!profile.ok || (await profile.json())[0]?.role !== 'admin') return deny(403);
    // Il modulo riceve solo un permesso temporaneo, mai il token Supabase del CRM.
    const payload = Buffer.from(JSON.stringify({
      sub: owner, aud: 'ep-campagne', exp: Date.now() + 45000, id: randomUUID(),
    })).toString('base64url');
    const privateKey = createPrivateKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8' });
    const signature = sign(null, Buffer.from(payload), privateKey).toString('base64url');
    return res.status(200).json({ ticket: payload + '.' + signature });
  } catch {
    return deny(503);
  }
}
