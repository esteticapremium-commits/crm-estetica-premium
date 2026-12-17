import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import handler from '../api/discovery-summary.js';

function moduleFor(name) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync('src/' + name + '.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText, { exports, require: () => ({ withTimeout: p => p }), window: {} });
  return exports;
}

test('Dettatura: le ipotesi provvisorie vengono sostituite e la bozza resta', () => {
  const { transcript, speechEngine, speechError } = moduleFor('voiceNote');
  const results = (...text) => text.map(transcript => [{ transcript }]);
  assert.equal(transcript('Prima.', results('Vuole', 'due')), 'Prima. Vuole due');
  assert.equal(transcript('Prima.', results('Vuole', 'due sedi.')), 'Prima. Vuole due sedi.');
  assert.equal(speechEngine(), undefined);
  assert.match(speechError('not-allowed'), /microfono/);
});

test('Nota dettata su più righe, scrittura concorrente e nuovo invio della stessa nota', async () => {
  const { appendLeadNote, splitNoteHistory } = moduleFor('leadNotes');
  const entry = '14/12/2026 10:15 — [Setting · 14/12/2026 10:00] Due sedi\nRichiamare';
  assert.equal(splitNoteHistory(entry).length, 1);
  let history = 'Prima nota';
  let writes = 0;
  const client = {
    from(table) { assert.equal(table, 'leads'); return this; },
    eq() { return this; },
    single() { return { data: { notes: history } }; },
    update(item) { assert.deepEqual(Object.keys(item), ['notes']); this.next = item.notes; return this; },
    select(field) {
      if (field === 'notes') return this;
      if (++writes === 1) { history = 'Nota concorrente'; return { data: [] }; }
      history = this.next;
      return { data: [{ id: 'lead' }] };
    }
  };
  const submit = () => appendLeadNote(client, 'lead', entry, { clientId: 'company', deduplicate: true });
  await submit();
  assert.deepEqual([...splitNoteHistory(await submit())], [entry, 'Nota concorrente']);
  assert.equal(writes, 2);
});

const owner = 'cc9de596-9011-4d70-b3f5-4c5e49f6cec3';
const leadId = 'aaaaaaaa-abcd-abcd-abcd-000000000001';
const eventId = 'bbbbbbbb-abcd-abcd-abcd-000000000002';
const at = '2026-03-20T08:30:00.000Z';
const demo = '2026-03-25T10:00:00.000Z';
const title = 'Studio Esempio — Discovery';
const row = { recording_id: 1, url: 'https://fathom.video/calls/1', scheduled_start_time: at, meeting_title: title,
  calendar_invitees: [{ email: ' LEAD@example.org ' }], default_summary: { markdown_formatted: 'Riepilogo' } };
async function run(t, { request, reviews = [], user = owner, role = 'admin', source = 'crm', pages = [[row]], valid = true, status = 200, email = 'lead@example.org' } = {}) {
  process.env.FATHOM_API_KEY = 'test-fixture';
  delete process.env.VITE_SUPABASE_ANON_KEY;
  let calls = 0;
  const checks = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const { hostname, pathname, searchParams: q } = url;
    const respond = data => Response.json(data);
    if (hostname === 'api.fathom.ai') {
      calls++;
      checks.push(opts.headers.authorization === undefined && opts.headers['X-Api-Key'] === 'test-fixture');
      if (pathname.endsWith('/transcript')) {
        checks.push(pathname === '/external/v1/recordings/1/transcript');
        return respond({ transcript: [{ timestamp:'00:01:00', speaker:{ display_name:'Test', email:'hidden' }, text:'Esempio' }] });
      }
      checks.push(!url.href.includes('example.org') && !url.href.includes(leadId) && q.get('include_summary') === 'true');
      if (status !== 200) return new Response('private failure', { status });
      return respond({ items: pages[calls-1], next_cursor: pages.length > calls ? 'next' : null });
    }
    checks.push(hostname === 'mvujbtygcmowkbvoqcgp.supabase.co' && opts.headers.apikey === 'anon' && !opts.headers['X-Api-Key']);
    if (pathname === '/auth/v1/user') return respond({ id: user });
    if (pathname.endsWith('/profiles')) return respond([{ role }]);
    if (pathname.endsWith('/fathom_calendar_reviews')) {
      checks.push(q.get('owner_id') === 'eq.' + owner);
      return respond(reviews);
    }
    if (pathname.endsWith('/leads')) return respond([{ email, name: 'Studio Esempio' }]);
    checks.push(q.get('lead_id') === 'eq.' + leadId);
    const crm = pathname.endsWith('/sales_tasks');
    const date = crm ? 'due_at' : 'starts_at';
    if (q.get('appointment_type') === 'eq.demo') {
      checks.push(q.get('id') === 'eq.' + eventId && crm === (source === 'crm'));
      return respond(valid ? [{ client_id: 'company', [date]: demo }] : []);
    }
    checks.push(q.get('appointment_type') === 'eq.discovery' && q.get('client_id') === 'eq.company'
      && q.get(date) === 'lt.' + demo && q.get('order') === date + '.desc'
      && q.get(crm ? 'appointment_status' : 'outcome')?.includes(crm ? 'held' : 'no_show'));
    return respond([{ title, [date]: crm ? '2026-03-01T10:00:00Z' : at }]);
  });
  const host = 'crm-estetica-premium.vercel.app';
  const res = { setHeader(k,v) { this.cache = v; }, status(n) { this.code = n; return this; }, json(data) { this.data = data; } };
  await handler({ method: 'POST', headers: { authorization: 'Bearer fixture', apikey: 'anon', host, origin: 'https://' + host },
    body: request || { leadId, eventId, source } }, res);
  assert.equal(res.cache, 'private, no-store');
  assert.ok(checks.every(Boolean));
  t.mock.restoreAll();
  return { calls, code: res.code, ...res.data };
}
test('Anche un altro admin viene escluso prima di interrogare Fathom', async t => {
  assert.deepEqual(await run(t, { user: leadId }), { code: 403, state: 'unavailable', calls: 0 });
});
test('Ruolo revocato', async t => assert.equal((await run(t, { role: 'seller' })).code, 403));
test('Demo non collegata al lead', async t => assert.equal((await run(t, { valid: false })).calls, 0));
test('Demo CRM, ultima Discovery Google, link privato e trascrizione su richiesta', async t => {
  const { ticket, ...data } = await run(t);
  assert.deepEqual(data, { code: 200, calls: 1, state: 'ready', at, summary: 'Riepilogo', url: row.url });
  assert.match(ticket, /^1[.]/);
  const response = await run(t, {request: {mode:'transcript', ticket}});
  assert.deepEqual(response.lines, [{time:'00:01:00',speaker:'Test',text:'Esempio'}]);
  assert.equal((await run(t, {request: {mode:'transcript', ticket:'2' + ticket.slice(1)}})).calls,0);
  assert.equal((await run(t, {request: {mode:'transcript', ticket},user:leadId})).code,403);
});
test('Demo Google con titolo e orario esatti senza email', async t => {
  assert.equal((await run(t, { source: 'google', email: null })).state, 'ready');
});
test('Non mostra un altro lead allo stesso orario o la stessa persona in data diversa', async t => {
  const pages = [[{ ...row, calendar_invitees: [{ email: 'altro@example.org' }] }, { ...row, scheduled_start_time: demo }]];
  assert.equal((await run(t, { pages })).state, 'unmatched');
});
test('Due registrazioni su pagine diverse sono ambigue', async t => {
  assert.equal((await run(t, { pages: [[row], [{ ...row, recording_id: 2 }]] })).state, 'ambiguous');
});
test('Errore Fathom senza esporre contenuto', async t => {
  assert.deepEqual(await run(t, { status: 500 }), { code: 503, state: 'unavailable', calls: 1 });
});

const event = {id:'crm-1',at:Date.parse(at),title:'Studio Esempio — Closing video',name:'Studio Esempio'};
const week = (...events) => ({mode:'week',from:Date.parse(at)-3600000,to:Date.parse(at)+86400000,events});
test('Settimana privata con Closing e Discovery, senza duplicare le registrazioni paginate', async t=>{
  const closing={...row,meeting_title:event.title,calendar_invitees:[]};
  const disco={...event,id:'google-a',at:event.at+3600000,title,email:'lead@example.org'};
  const other={...row,recording_id:2,url:'https://fathom.video/calls/2',scheduled_start_time:new Date(disco.at).toISOString()};
  const data=await run(t,{request:week(event,disco),pages:[[closing],[closing,other]]});
  assert.deepEqual(data.linked.map(c=>[c.event,c.url]),[[disco.id,other.url],[event.id,closing.url]]);
  assert.equal(data.separate.length,0);
  assert.equal((await run(t,{request:week(event),user:leadId})).calls,0);
  assert.equal((await run(t,{request:week(event),role:'seller'})).calls,0);
});
test('Link Meet esatto con titolo diverso, niente abbinamenti per solo orario o email in conflitto',async t=>{
  const meet='https://meet.google.com/abc-defg-hij';
  const pages=[[{...row,meeting_url:meet}]];
  const data=await run(t,{request:week({...event,meet}),pages});
  assert.equal(data.linked.length,1);
  for (const candidate of [event,{...event,meet,email:'altro@example.org'},{...event,title,meet:meet+'a'}]) {
    const {linked,separate}=await run(t,{request:week(candidate),pages});
    assert.equal(linked.length,0);
    assert.deepEqual(separate,[{title,at,url:row.url}]);
  }
});
test('Doppia corrispondenza in entrambe le direzioni resta separata',async t=>{
  const c={...event,title};
  const first=await run(t,{request:week(c,{...c,id:'second'})});
  assert.equal(first.linked.length,0);
  assert.equal(first.separate.length,1);
  const second=await run(t,{request:week(c),pages:[[row,{...row,recording_id:2}]]});
  assert.equal(second.linked.length,0);
  assert.equal(second.separate.length,2);
});
test('Il link funziona anche senza riepilogo, non usa mai share_url o URL esterni',async t=>{
  const data=await run(t,{pages:[[{...row,default_summary:null,share_url:'https://fathom.video/share/xxx'}]]});
  assert.equal(data.url,row.url);
  assert.equal(data.summary,'');
  for(const url of ['https://fathom.video/share/xxx','https://fathom.video.example.org/calls/1','javascript:alert(1)']){
    const result=await run(t,{pages:[[{...row,url}]]});
    assert.equal(result.url,undefined);
  }
});
test('La settimana esclude registrazioni fuori intervallo e limita la ricerca',async t=>{
  const data=await run(t,{request:week(event),pages:[[{...row,scheduled_start_time:demo}]]});
  assert.equal(data.linked.length+data.separate.length,0);
  assert.equal((await run(t,{request:{...week(event),from:0}})).calls,0);
});

test('Abbinamento verificato per ID privato, anche quando il titolo manca e la registrazione inizia dopo', async t=>{
  const reviews=[{call_id:'1',event_key:event.id,event_at:at}];
  const pages=[[{...row,recording_id:4321,meeting_title:'Impromptu',scheduled_start_time:null,recording_start_time:new Date(event.at+180000).toISOString()}]];
  const data=await run(t,{request:week(event),reviews,pages});
  assert.equal(data.linked[0].event,event.id);
  assert.match(data.linked[0].ticket,/^4321[.]/);
  for (const other of [{...event,id:'wrong',title},{...event,at:event.at+60000,title}]) {
    const check=await run(t,{request:week(other),reviews});
    assert.equal(check.separate.length,1);
    assert.equal(check.linked.length,0);
  }
});
test('Le sessioni fuori funnel non vengono abbinate neppure con titolo e ora coincidenti',async t=>{
  const reviews=[{call_id:'1',label:'Formazione'}];
  const data=await run(t,{request:week({...event,title}),reviews});
  assert.equal(data.reviewed[0].title,'Formazione');
  assert.equal(data.linked.length+data.separate.length,0);
  assert.equal((await run(t,{reviews})).state,'unmatched');
});
test('Associazione Google conservata anche dopo importazione in CRM',async t=>{
  const reviews=[{call_id:'1',event_key:'google-abc',event_at:at}];
  const data=await run(t,{request:week({...event,googleId:'abc'}),reviews});
  assert.equal(data.linked[0].event,event.id);
});
