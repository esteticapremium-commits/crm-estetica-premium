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
function fixture({revoked=false}={}) {
  const calls=[];
  let handler;
  const Deno={serve:fn=>{handler=fn;},env:{get:k=>k==="SUPABASE_URL"?"https://mock.test":"demo"}};
  async function fetch(url,options) {
    const path=new URL(url);
    calls.push(path);
    if(path.hostname==="oauth2.googleapis.com")return Response.json({access_token:"test-only"});
    if(path.hostname==="www.googleapis.com") return Response.json({items:[
      {id:"crm",summary:"Duplicate",start:{dateTime:start},end:{dateTime:"2026-12-17T09:30:00Z"}},
      {id:"private",visibility:"private",summary:"PRIVATE TITLE",start:{date:"2026-12-17"},end:{date:"2026-12-18"}},
      {id:"visible",summary:"Appuntamento",start:{dateTime:start},end:{dateTime:"2026-12-17T09:30:00Z"}},
    ]});
    assert.equal(options.method,undefined);
    switch(path.pathname.split("/").pop()){
      case "owner_observers": return Response.json(revoked?[]:[{key_digest:createHash("sha256").update(login.password).digest("hex")}]);
      case "profiles":return Response.json([{id:"admin"}]);
      case "google_calendar_connections":return Response.json([{refresh_token:"fixture"}]);
      case "sales_tasks":return Response.json([
        {title:"Discovery",due_at:start,duration_minutes:30,appointment_type:"discovery",google_event_id:"crm",lead_id:"1",leads:{pipeline_id:current}},
        {title:"Archived",due_at:start,lead_id:"2",leads:{pipeline_id:"other"}}
      ]);
      case "leads":case "stages":return Response.json([]);
      default:throw Error("unexpected query");
    }
  }
  vm.runInNewContext(code,{Deno,fetch,crypto:webcrypto,exports:{},TextEncoder,AbortSignal,URL,URLSearchParams,Response});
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
  assert.ok(calls.find(c=>c.pathname.endsWith("/sales_tasks")).searchParams.get("or").includes("Titolare"));
  const google=calls.find(c=>c.hostname==="www.googleapis.com");
  assert.equal(google.searchParams.get("timeMin"),"2026-12-13T23:00:00.000Z");
  assert.equal(google.searchParams.get("timeMax"),"2026-12-20T23:00:00.000Z");
  assert.doesNotMatch(google.searchParams.get("fields"),/description|attendees|location/);
});
