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
  // Stesso progetto e chiave pubblica anon del client, anche quando Vite non li espone al server.
  const url = 'https://mvujbtygcmowkbvoqcgp.supabase.co';
  const apikey = process.env.VITE_SUPABASE_ANON_KEY?.trim() || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im12dWpidHlnY21vd2tidm9xY2dwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc0MzQ3MDMsImV4cCI6MjEwMzAxMDcwM30.Xk3CUy-3ESAuHvTAQRDtDrrAN4iTQlhQ2pYc9Lb_PSw";
  const key = process.env.WA_MODULE_SIGNING_KEY?.trim();
  if (!key) { console.error('Campagne: firma non configurata'); return deny(503); }
  let step = 'utente';
  try {
    const options = { headers: { apikey, authorization }, signal: AbortSignal.timeout(10000), redirect: 'error' };
    const user = await fetch(new URL('/auth/v1/user', url), options);
    if (!user.ok || (await user.json()).id !== owner) return deny(403);
    step = 'profilo';
    const profile = await fetch(new URL('/rest/v1/profiles?select=role&id=eq.' + owner, url), options);
    if (!profile.ok || (await profile.json())[0]?.role !== 'admin') return deny(403);
    // Il modulo riceve solo un permesso temporaneo, mai il token Supabase del CRM.
    const payload = Buffer.from(JSON.stringify({
      sub: owner, aud: 'ep-campagne', exp: Date.now() + 45000, id: randomUUID(),
    })).toString('base64url');
    step = 'firma';
    const privateKey = createPrivateKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8' });
    const signature = sign(null, Buffer.from(payload), privateKey).toString('base64url');
    return res.status(200).json({ ticket: payload + '.' + signature });
  } catch (error) {
    console.error('Campagne: errore durante il controllo', step, error?.name);
    return deny(503);
  }
}
