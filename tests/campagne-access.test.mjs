import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import handler from '../api/campagne-access.js';

const origin = 'https://crm-estetica-premium.vercel.app';
const owner = 'cc9de596-9011-4d70-b3f5-4c5e49f6cec3';
const {privateKey, publicKey} = generateKeyPairSync('ed25519');
process.env.WA_MODULE_SIGNING_KEY = privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
process.env.VITE_SUPABASE_URL = 'https://crm.invalid';
process.env.VITE_SUPABASE_ANON_KEY = 'test';
async function request(t, {id=owner, role='admin', source=origin, auth='Bearer test-session'}={}) {
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.pathname === '/auth/v1/user' ? {id} : [{role}]));
  const headers = {origin:source, authorization:auth, host:new URL(origin).host};
  const res = {setHeader(){}, status(code) {this.code=code;return this;}, json(body){return {code:this.code,body};}};
  return handler({method:'POST', headers},res);
}

for(const [description, options, status] of [
  ['altra origine',{source:'https://example.org'},403],
  ['sessione assente',{auth:''},401],
  ['altro amministratore',{id:'other'},403],
  ['ruolo non autorizzato',{role:'setter'},403],
]) test('Campagne rifiuta ' + description, async t => {
  const {code, body} = await request(t,options);
  assert.equal(code,status);
  assert.equal(body.ticket,undefined);
});

test('il permesso per il titolare è firmato, breve e privo di credenziali',async t=>{
  const {code,body} = await request(t);
  assert.equal(code,200);
  const [payload,sig]=body.ticket.split('.');
  assert.ok(verify(null,Buffer.from(payload),publicKey,Buffer.from(sig,'base64url')));
  const data=JSON.parse(Buffer.from(payload,'base64url'));
  assert.equal(data.sub,owner);
  assert.equal(data.aud,'ep-campagne');
  assert.ok(data.exp > Date.now() && data.exp <= Date.now()+45000);
  assert.doesNotMatch(JSON.stringify(data), /test-session/);
});

test('il menu apre la sezione interna del CRM',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  assert.match(app,/title="Campagne WhatsApp"[^>]*onClick=\{\(\) => setTab\("whatsapp"\)/);
  assert.doesNotMatch(app,/window\.open\("https:\/\/ep-gestionale-whatsapp/);
});
