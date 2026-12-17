import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import ts from "typescript";
import vm from "node:vm";

const code = ts.transpileModule(readFileSync("supabase/functions/owner-observer/index.ts","utf8"),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText;
const login={email:"demo@example.com",password:"x".repeat(32)};
const start="2026-12-17T09:00:00Z";
const current="f8cd3213-dd94-4b45-b02f-3b5316aaa8e7";
function fixture({revoked=false,tasks=[],sales=[],items=[],canReadNotes=false,notes=null,records={}}={}) {
  const calls=[];
  let handler;
  const Deno={serve:fn=>{handler=fn;},env:{get:k=>k==="SUPABASE_URL"?"https://mock.test":"demo"}};
  async function fetch(url,options) {
    const path=new URL(url);
    calls.push(path);
    if(path.hostname==="oauth2.googleapis.com")return Response.json({access_token:"test-only"});
    if(path.hostname==="www.googleapis.com") return Response.json({items:[...items,
      {id:"crm",summary:"Duplicate",start:{dateTime:start},end:{dateTime:"2026-12-17T09:30:00Z"}},
      {id:"private",visibility:"private",summary:"PRIVATE TITLE",start:{date:"2026-12-17"},end:{date:"2026-12-18"}},
      {id:"visible",summary:"Appuntamento",start:{dateTime:start},end:{dateTime:"2026-12-17T09:30:00Z"}},
    ]});
    assert.equal(options.method,undefined);
    const table=path.pathname.split("/").pop();
    if (records[table]) return Response.json(records[table](path.searchParams));
    switch(table){
      case "owner_observers": return Response.json(revoked?[]:[{key_digest:createHash("sha256").update(login.password).digest("hex")}]);
      case "profiles":return Response.json([{id:"admin"}]);
      case "google_calendar_connections":return Response.json([{refresh_token:"fixture"}]);
      case "google_sales_appointments":return Response.json(sales);
      case "sales_tasks":return Response.json([...tasks,
        {id:"task-a",title:"Discovery",due_at:start,duration_minutes:30,appointment_type:"discovery",google_event_id:"crm",lead_id:"1",leads:{pipeline_id:current}},
        {title:"Archived",due_at:start,lead_id:"2",leads:{pipeline_id:"other"}}
      ]);
      case "leads":return Response.json(path.searchParams.get("select")==="notes"?[{notes}]:[]);
      case "stages":return Response.json([]);
      default:throw Error("unexpected query");
    }
  }
  const testDigest=createHash("sha256").update(login.email).digest("hex");
  const source=canReadNotes?code.replace(/const NOTES_OBSERVER = "[a-f0-9]{64}"/,'const NOTES_OBSERVER = "'+testDigest+'"'):code;
  vm.runInNewContext(source,{Deno,fetch,crypto:webcrypto,exports:{},TextEncoder,AbortSignal,URL,URLSearchParams,Response});
  const run=body=>handler(new Request("https://mock.test",{method:"POST",body:JSON.stringify({...login,...body})}));
  return {calls,run};
}

test("Osservatore: verifica la chiave e la revoca prima di leggere dati aziendali",async()=>{
  for(const revoked of [true,false]){
    const {calls,run}=fixture({revoked});
    const result=await run({view:"pipeline",password:revoked?login.password:"y".repeat(32)});
    assert.equal(result.status,403);
    assert.deepEqual(calls.map(c=>c.pathname),["/rest/v1/owner_observers"]);
    assert.equal(calls[0].searchParams.get("revoked_at"),"is.null");
  }
});
test("Osservatore: pipeline vincolata, senza contatti, importi e note, nessuna operazione di scrittura",async()=>{
  const {calls,run}=fixture();
  assert.equal((await run({view:"pipeline",pipeline_id:"other",client_id:"other"})).status,200);
  const leads=calls.find(c=>c.pathname.endsWith("/leads"));
  assert.equal(leads.searchParams.get("pipeline_id"),"eq."+current);
  assert.equal(leads.searchParams.get("select"),"stage_id,name,source,next_action_date,created_at");
  for(const view of ["sales","settings","delete","update","setter","contracts"]) assert.equal((await run({view})).status,400);
});
test("Osservatore: calendario solo titolare, privacy e collegamenti duplicati",async()=>{
  const {calls,run}=fixture();
  const result=await run({view:"calendar",day:"2026-12-14"});
  assert.equal(result.status,200);
  assert.equal(result.headers.get("cache-control"),"no-store");
  const {events,googleAvailable}=await result.json();
  assert.equal(googleAvailable,true);
  assert.deepEqual(events.map(x=>x.title).sort(),["Appuntamento","Discovery","Occupato"]);
  const sales=calls.find(c=>c.pathname.endsWith("/google_sales_appointments"));
  assert.match(sales.searchParams.get("owner_id"),/^eq\./);
  assert.match(sales.searchParams.get("client_id"),/^eq\./);
  for (const q of [sales,calls.find(c=>c.pathname.endsWith("/sales_tasks"))])
    assert.doesNotMatch(q.searchParams.get("select"),/note|amount|contract|fathom|email|phone|description/);
  assert.ok(calls.find(c=>c.pathname.endsWith("/sales_tasks")).searchParams.get("or").includes("Titolare"));
  const google=calls.find(c=>c.hostname==="www.googleapis.com");
  assert.equal(google.searchParams.get("timeMin"),"2026-12-13T23:00:00.000Z");
  assert.equal(google.searchParams.get("timeMax"),"2026-12-20T23:00:00.000Z");
  assert.doesNotMatch(google.searchParams.get("fields"),/description|attendees|location/);
});

test("Osservatore: prenotazioni, esiti espliciti e disdette hanno precedenza sull'orario",async()=>{
  const past="2020-01-02T12:00:00Z", future="2099-01-01T10:00:00Z";
  const cases=[
    ["discovery",future,"scheduled",null,"Discovery","Prenotata"],
    ["demo",past,"scheduled",null,"Demo","Senza esito"],
    ["demo",past,"no_show","no_show","Demo","No-show"],
    ["discovery",future,"no_show","no_show","Discovery","Disdetta"],
    ["discovery",past,"no_show","no_answer","Discovery","No-show"],
    ["setting",past,"no_show","no_answer","Setting","Non risponde"],
    ["demo",past,"held","won","Demo","Svolta","Vendita conclusa"],
    ["discovery",past,"held","qualified","Discovery","Svolta","In target"],
    ["demo",future,"rescheduled",null,"Demo","Riprogrammata"]
  ];
  const tasks=cases.map(([appointment_type,due_at,appointment_status,appointment_outcome],i)=>({
    appointment_type,due_at,appointment_status,appointment_outcome,title:"Call "+i,note:"secret"}));
  const {run}=fixture({tasks});
  const {events}=await (await run({view:"calendar",day:"2026-12-14"})).json();
  for(const [i,row] of cases.entries()){
    const item=events.find(e=>e.title==="Call "+i);
    assert.deepEqual([item.type,item.badge,item.detail],[row[4],row[5],row[6]]);
  }
  assert.doesNotMatch(JSON.stringify(events),/secret/);
});
test("Osservatore: solo l'occorrenza Google classificata e visibile riceve l'esito",async()=>{
  const end={dateTime:"2026-12-17T09:30:00Z"};
  const items=["one","two","other","hidden","moved"].map(id=>({
    id,summary:id,iCalUID:"repeat",originalStartTime:{date:id},start:{dateTime:start},end,
    visibility:id==="hidden"?"confidential":"default"}));
  const sales=["one","other","hidden","moved"].map(id=>({
    google_key:"repeat|"+id,google_event_id:"copy-"+id,starts_at:id==="moved"?end.dateTime:start,
    appointment_type:"discovery",outcome:"closing_booked",lead_id:id,leads:{pipeline_id:id==="other"?"other":current}
  }));
  sales.push({google_event_id:"visible",starts_at:start,appointment_type:"demo",outcome:"no_show",early_no_show:true});
  const {run}=fixture({items,sales});
  const {events}=await (await run({view:"calendar",day:"2026-12-14"})).json();
  assert.equal(events.find(x=>x.title==="one").detail,"Demo prenotata");
  assert.equal(events.find(x=>x.title==="Appuntamento").badge,"Disdetta");
  for (const item of events.filter(x=>["two","other","Occupato","moved"].includes(x.title))) {
    assert.equal(item.badge,undefined);
    assert.equal(item.type,undefined);
  }
  assert.ok(!events.some(x=>x.title==="hidden"));
});

const week={view:"calendar",day:"2026-12-14"};
const notesRequest={...week,view:"appointment_notes"};
test("Note: solo l'osservatore abilitato e solo aprendo un evento valido, niente ID lead in risposta",async()=>{
  const entry="17/12/2026 10:00 — [Setting · 16/12/2026 09:00] Nota condivisa\nSeconda riga";
  const notes=entry+"\n\n---\n\nRisposta Instantly\nRiservata\n\n---\n\n16/12/2026 08:00 — Storico";
  const {calls,run}=fixture({canReadNotes:true,notes});
  const result=await (await run(week)).json();
  assert.doesNotMatch(JSON.stringify(result),/Nota condivisa|lead_id|task-a|linked|notes"/);
  assert.ok(!calls.some(c=>c.pathname.endsWith("/leads")));
  const noteRef=result.events.find(e=>e.title==="Discovery").noteRef;
  assert.match(noteRef,/^[a-f0-9]{64}$/);
  const response=await run({...notesRequest,noteRef,lead_id:"other",client_id:"other",pipeline_id:"other"});
  assert.equal(response.headers.get("cache-control"),"no-store");
  assert.deepEqual(await response.json(),{notes:[entry,"16/12/2026 08:00 — Storico"]});
  const query=calls.find(c=>c.pathname.endsWith("/leads")).searchParams;
  assert.equal(query.get("select"),"notes");
  assert.equal(query.get("pipeline_id"),"eq."+current);
  assert.match(query.get("client_id"),/^eq\./);
  assert.equal(query.get("id"),"eq.1");
  for(const forged of [undefined,"1","b".repeat(64)]) {
    assert.equal((await run({...notesRequest,noteRef:forged})).status,404);
  }
  assert.equal(calls.filter(c=>c.pathname.endsWith("/leads")).length,1);
  const other=fixture({notes});
  assert.ok(!(await (await other.run(week)).json()).events.some(e=>e.noteRef));
  assert.equal((await other.run({...notesRequest,noteRef})).status,404);
  assert.equal((await fixture({canReadNotes:true,revoked:true}).run({...notesRequest,noteRef})).status,403);
});
test("Note: esclude privati, altre pipeline e appuntamenti senza lead, distingue eventi omonimi",async()=>{
  const task={title:"Discovery",due_at:start,duration_minutes:30,appointment_type:"discovery",leads:{pipeline_id:current}};
  const tasks=[
    {...task,id:"B",lead_id:"2"},
    {...task,id:"private",lead_id:"3",google_event_id:"private"},
    {...task,id:"no-lead",lead_id:null},
    {...task,id:"missing",lead_id:"4",google_event_id:"missing"}
  ];
  const sales=[{id:"google",google_event_id:"visible",starts_at:start,appointment_type:"demo",outcome:"pending",
    lead_id:"5",leads:{pipeline_id:current}}];
  const {run,calls}=fixture({tasks,sales,canReadNotes:true});
  const events=(await (await run(week)).json()).events;
  const eligible=events.filter(e=>e.noteRef);
  assert.equal(eligible.length,3);
  assert.equal(new Set(eligible.map(e=>e.noteRef)).size,3);
  assert.ok(!events.some(e=>e.title==="Occupato" && e.noteRef));
  const noteRef=eligible.find(e=>e.title==="Appuntamento").noteRef;
  assert.deepEqual(await (await run({...notesRequest,noteRef})).json(),{notes:[]});
  assert.equal(calls.find(c=>c.pathname.endsWith("/leads")).searchParams.get("id"),"eq.5");
  sales[0].lead_id="6";
  assert.equal((await run({...notesRequest,noteRef})).status,404);
  assert.equal(calls.filter(c=>c.pathname.endsWith("/leads")).length,1);
});

const leadRef="3a22c047-1a19-4e31-8552-bda9fc50cbb9";
test("Scheda pipeline: autorizzazione nominativa, perimetro e controllo dopo lo spostamento",async()=>{
  for (const [canReadNotes,revoked] of [[false,false],[true,true]]) {
    const {calls,run}=fixture({canReadNotes,revoked});
    const response=await run({view:"lead_history",leadRef});
    assert.ok([403,400].includes(response.status));
    assert.ok(!calls.some(c=>c.pathname.endsWith("/leads")));
  }
  const {calls,run}=fixture({canReadNotes:true});
  for (const value of ["eq.1","*",null,{},leadRef]) {
    assert.equal((await run({view:"lead_history",leadRef:value})).status,404);
  }
  assert.equal(calls.filter(c=>c.pathname.endsWith("/leads")).length,1);
  assert.ok(!calls.some(c=>c.pathname.endsWith("/lead_activities")));
  const moved=fixture({canReadNotes:true,records:{leads:q=>q.get("select")==="id"?[]:[{notes:"Riservata",created_at:start}],
    lead_activities:()=>[],lead_stage_events:()=>[],contracts:()=>[]}});
  assert.equal((await moved.run({view:"lead_history",leadRef})).status,404);
});
test("Scheda pipeline: note, cambi di fase ed esiti in ordine, nessun accesso a pagamenti o documenti",async()=>{
  const past="2026-12-10T09:00:00Z";
  const {calls,run}=fixture({canReadNotes:true,records:{
    leads:q=>q.has("id")?[{id:leadRef,created_at:past,notes:"Nota condivisa\n\n---\n\nRisposta Instantly\nSEGRETO"}]
      :[{name:"Centro",id:leadRef,stage_id:"b"}],
    stages:()=>[{id:"a",name:"Setting"},{id:"b",name:"Discovery"}],
    lead_stage_events:()=>[{changed_at:start,from_stage_id:"a",to_stage_id:"b",changed_by:"Ettore"}],
    lead_activities:()=>[
      {event_type:"discovery_call",outcome:"no_answer",scheduled_at:start,occurred_at:start,created_by:"SEGRETO@esempio.it",note:"SEGRETO"},
      {event_type:"discovery_call",outcome:"no_show",scheduled_at:start,occurred_at:start},
      {event_type:"appointment_rescheduled",previous_at:past,new_at:start,occurred_at:past},
      {event_type:"SEGRETO",outcome:"SEGRETO",created_at:past}],
    google_sales_appointments:()=>[{appointment_type:"discovery",outcome:"closing_booked",starts_at:start,note:"SEGRETO"}],
    contracts:()=>[{created_at:past,signed_at:"2026-12-18T12:30:00Z",sign_token:"SEGRETO",body:"SEGRETO"}],
  }});
  const board=await (await run({view:"pipeline"})).json();
  assert.equal(board.leads[0].leadRef,leadRef);
  assert.ok(!("notes" in board.leads[0]));
  const result=await run({view:"lead_history",leadRef,client_id:"other",pipeline_id:"other"});
  assert.equal(result.status,200);
  assert.equal(result.headers.get("cache-control"),"no-store");
  const data=await result.json();
  assert.deepEqual(data.notes,["Nota condivisa"]);
  assert.equal(data.history[0].title,"Contratto firmato");
  for (const detail of ["No-show","Disdetta","Setting → Discovery","Svolta · Demo prenotata"])
    assert.ok(data.history.some(e=>e.detail===detail));
  assert.ok(data.history.some(e=>e.before===new Date(past).toISOString() && e.scheduled===new Date(start).toISOString()));
  assert.doesNotMatch(JSON.stringify(data),/SEGRETO|sign_token|lead_id|event_key/);
  for (const c of calls) {
    const params=c.searchParams;
    if(c.pathname.endsWith("/leads") && params.has("id")) {
      assert.equal(params.get("id"),"eq."+leadRef);
      assert.equal(params.get("pipeline_id"),"eq."+current);
    }
    if (params.has("lead_id")) {
      assert.equal(params.get("lead_id"),"eq."+leadRef);
      assert.equal(params.get("client_id"),"eq.fae0d66c-0e93-4e5e-b6f1-82ad0c47674c");
      assert.doesNotMatch(params.get("select"),/amount|sign_token|body|email|phone|note|value/);
    }
    assert.doesNotMatch(c.pathname,/fathom|revenue|google_calendar_connections/);
  }
});
