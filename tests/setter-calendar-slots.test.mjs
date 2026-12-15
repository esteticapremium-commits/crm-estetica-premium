import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const code = ts.transpileModule(readFileSync("supabase/functions/setter-calendar-booking/index.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const contactId = "00000000-0000-0000-0000-000000000001";
const requestId = "00000000-0000-0000-0000-000000000002";
const query = { action: "slots", day: "2031-07-12", contactId, databaseContact: false };
const booking = { ...query, action: "book", start: "2031-07-12T08:30:00Z", requestId, note:"", recordCall:true };
const span = (start, end) => ({start:"2031-07-12T" + start + ":00Z",end:"2031-07-12T" + end + ":00Z"});
function fixture({crm=[], google=[], denied=false, failure=false}={}) {
  let serve;
  const calls = [];
  const day = {owner_id:"owner",opens:"2031-07-12T06:00:00Z",closes:"2031-07-12T18:00:00Z",busy:crm};
  const client = {
    auth:{getUser:async()=>({data:{user:{id:"operator"}}})},
    rpc:async(name, args)=>{
      calls.push(name);
      if(name==="setter_discovery_day") {
        assert.equal(args.p_setter,"operator");
        return denied ? {error:{code:"P0001",message:"Lead non disponibile"}} : {data:day};
      }
      if(name==="prepare_setter_calendar_booking") return {data:{owner_id:"owner",request_id:requestId,lease_until:day.closes}};
      throw Error("Unexpected RPC");
    },
    from:name=>{
      calls.push(name);
      return {select(){return this},eq(){return this},delete(){calls.push("release");return this},maybeSingle:async()=>({data:{refresh_token:"fixture"}})};
    }
  };
  const fetch=async(url, init)=>{
    if(url.endsWith("/token"))return Response.json({access_token:"fixture"});
    if(url.endsWith("/freeBusy")){
      calls.push("freeBusy");
      const calendar=JSON.parse(init.body).items[0].id;
      return Response.json({calendars:{[calendar]:failure ? {errors:[{}]} : {busy:google}}});
    }
    if(init.method==="GET" && url.includes("/events/"))return new Response(null,{status:404});
    calls.push("write");
    throw Error("Unexpected write");
  };
  const sandbox={require:()=>({createClient:()=>client}),exports:{},fetch,Response,URLSearchParams,AbortSignal,
    Deno:{serve:fn=>{serve=fn},env:{get:()=>"fixture"}}};
  vm.runInNewContext(code,sandbox);
  return {calls, day, freeStarts:sandbox.freeStarts,send:body=>serve(new Request("https://example.test",{
    method:"POST",headers:{authorization:"Bearer fixture"},body:JSON.stringify(body)
  }))};
}

test("un solo controllo Google per il giorno, esclusi anche gli impegni CRM e le sovrapposizioni parziali",async()=>{
  const f=fixture({crm:[span("08:00","08:30")],google:[span("09:10","09:40")]});
  const result=await (await f.send(query)).json();
  assert.deepEqual(Object.keys(result).sort(),["day","slots"]);
  assert.deepEqual(f.calls,["setter_discovery_day","google_calendar_connections","freeBusy"]);
  assert.equal(result.slots[0],"08:00");
  assert.equal(result.slots.at(-1),"19:30");
  for(const time of ["09:30","10:30","11:45"])assert.ok(result.slots.includes(time));
  for(const time of ["09:45","10:00","10:15","10:45","11:00","11:15","11:30","19:45"])assert.ok(!result.slots.includes(time));
});
test("oggi esclude partenze passate, giornata piena e dati non validi non producono orari prenotabili",async()=>{
  const f=fixture({google:[span("00:00","23:59")]});
  assert.equal(f.freeStarts(f.day,[],Date.parse("2031-07-12T10:00Z"))[0],"12:15");
  assert.equal(f.freeStarts(f.day,[],Date.parse("2031-07-12T17:30Z")).length,0);
  assert.deepEqual((await (await f.send(query)).json()).slots,[]);
  assert.equal((await fixture({failure:true}).send(query)).status,503);
  assert.equal((await f.send({...query,day:"invalid"})).status,400);
});
test("senza assegnazione non legge il calendario",async()=>{
  const f=fixture({denied:true});
  assert.equal((await f.send(query)).status,409);
  assert.deepEqual(f.calls,["setter_discovery_day"]);
});
test("alla conferma un nuovo impegno Google o CRM libera la prenotazione temporanea senza creare eventi",async()=>{
  for(const source of ["crm","google"]){
    const f=fixture({[source]:[span("08:50","09:15")]});
    const result=await f.send(booking);
    assert.equal(result.status,409);
    assert.equal((await result.json()).available,false);
    assert.ok(f.calls.includes("release"));
    assert.ok(!f.calls.includes("write"));
    assert.ok(!f.calls.includes("finish_setter_calendar_booking"));
  }
});
