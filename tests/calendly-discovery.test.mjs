import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

function fixture(path, deps = {}, deno) {
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX },
  });
  const result = {};
  new Function("exports", "require", "Deno", outputText)(result, name => {
    assert.ok(deps[name], name);
    return deps[name];
  }, deno);
  return result;
}
const core = fixture("src/googleSales.ts");
const calendar = fixture("src/calendarSales.ts", { "./googleSales": core });
const { matchCalendly } = fixture("src/calendlyDiscovery.ts", { "./calendarSales": calendar });
const rebooking = fixture("src/calendlyRebooking.ts", {"./googleSales": core});
const deps = { "./calendlyRebooking": rebooking, "./dates": fixture("src/dates.ts"), "./googleSales": core, "./salesKpi": fixture("src/salesKpi.ts") };
const kpi = fixture("src/salesKpiRows.ts", deps);
const { suggestDailyReport } = fixture("src/salesReporting.ts", {
  ...deps, "./dailySales": fixture("src/dailySales.ts"), "./salesKpiRows": kpi,
});

const start = "2026-12-15T11:30:00.000000Z", booked = "2026-12-12T09:31:02.000000Z";
const uri = "https://api.calendly.com/scheduled_events/E1";
const booking = {
  inizio: start, fine: "2026-12-15T12:10:00.000000Z", link: "https://meet.google.com/abc-defg-hij",
  invitee_uuid: "I1", invitee_uri: uri + "/invitees/I1", scheduled_event_uuid: "E1", scheduled_event_uri: uri,
  event_type_uri: "https://api.calendly.com/event_types/ET1", nome_prenotante: "Valentina X",
  telefono_calendly: "+39 3330000002", centro_calendly: "Centro Blu", email: "valentina@example.test",
  utm: {utm_source:"wa",utm_medium:null,utm_campaign:null,utm_content:null,utm_term:null},
  rescheduled: false, old_invitee: null, new_invitee: null, annullata_da: null, motivo_annullamento: null,
  riconosciuto_da: "telefono",
};
const body = { evento:"prenotazione", id_evento:"calendly:I1", quando:booked, telefono:"393330000001", prenotazione:booking };
const canceled = { ...body, evento:"prenotazione_annullata", id_evento:"calendly:I1:canceled", quando:"2026-12-13T10:00:00Z",
  prenotazione:{...booking, annullata_da:"invitee",motivo_annullamento:"Imprevisto"} };

function endpoint() {
  let serve;
  const calls = [];
  const db = { rpc: async (name, args) => {
    calls.push({name, args});
    return { data:{ok:true,lead_id:null,nuovo:false},error:null };
  }};
  fixture("supabase/functions/whatsapp-campaign-lead/index.ts", {
    "node:crypto":crypto, "https://esm.sh/@supabase/supabase-js@2":{createClient:() => db},
  }, { serve: fn => {serve=fn;}, env:{get:()=>"test"} });
  return { calls, post: (payload,token="test") => serve(new Request("https://crm.example.test", {
    method:"POST", headers:{authorization:"Bearer "+token}, body:JSON.stringify(payload),
  })) };
}
test("Bearer, date, URI e chiavi incoerenti bloccati prima della RPC",async()=>{
  const {post,calls}=endpoint();
  assert.equal((await post(body,"errato")).status,401);
  for (const patch of [{id_evento:"calendly:I2"}, {quando:null}, {evento:"prenotazione_annullata"},
    {prenotazione:null}, ...[{inizio:"2026-12-15T12:30"},{fine:booked},{invitee_uri:uri+"/invitees/I2"},
      {old_invitee:booking.invitee_uri},
      {riconosciuto_da:"orario"}].map(p=>({prenotazione:{...booking,...p}}))]) {
    assert.equal((await post({...body,...patch})).status,400);
  }
  assert.equal(calls.length,0);
});
test("prenotazione e disdetta conservano i campi consentiti e usano il telefono WhatsApp",async()=>{
  const {post,calls}=endpoint();
  for (const input of [body,canceled]) {
    const result=await post({...input,prenotazione:{...input.prenotazione,cancel_url:"privato"}});
    assert.equal(result.status,200);
    const {name,args}=calls.at(-1);
    assert.equal(name,"receive_calendly_discovery");
    assert.equal(args.p_phone,"+393330000001");
    assert.equal(args.p_details.quando,input.quando);
    assert.deepEqual(args.p_details.prenotazione,input.prenotazione);
  }
});
test("spostamento in entrambi gli ordini e retry inoltrano alla RPC gli stessi ID",async()=>{
  const nextUri=uri.replace("E1","E2");
  const next={...body,id_evento:"calendly:I2",prenotazione:{...booking,scheduled_event_uuid:"E2",
    scheduled_event_uri:nextUri,invitee_uuid:"I2",invitee_uri:nextUri+"/invitees/I2",old_invitee:booking.invitee_uri}};
  const old={...canceled,prenotazione:{...canceled.prenotazione,rescheduled:true,new_invitee:next.prenotazione.invitee_uri}};
  for (const order of [[old,next,old],[next,old,next]]) {
    const {post,calls}=endpoint();
    for(const input of order) assert.equal((await post(input)).status,200);
    assert.deepEqual(calls.map(c=>c.args.p_details.id_evento),order.map(i=>i.id_evento));
    assert.deepEqual(calls.map(c=>c.args.p_details.prenotazione),order.map(i=>i.prenotazione));
  }
});

const lead={id:"L",name:"Centro Blu",phone:"3330000001"};
const activity={id:"A",lead_id:"L",scheduled_at:start,occurred_at:booked,details:body,event_type:"discovery_booked",
  event_key:"whatsapp:calendly:I1",activity_type:"meeting",channel:"video_call",call_type:"lead"};
const event={id:"G",summary:"Discovery",start:{dateTime:"2026-12-15T12:30:00+01:00"},
  description:"Offerto da Calendly.com",attendees:[{email:booking.email}]};
const sale={id:"S",google_event_id:"G",google_key:"G|",lead_id:"L",contact_name:lead.name,appointment_type:"discovery",
  starts_at:event.start.dateTime,booked_at:"2026-12-13T09:00:00Z",outcome:"pending",revenue_type:"new"};
function match(e, rows=[activity], leads=[lead], sales=[], tasks=[]) {
  return matchCalendly([e],rows,leads,sales,tasks)[0];
}
test("email, numero Calendly e UUID univoci consentono il collegamento al lead della campagna",()=>{
  assert.equal(match(event).automatic,true);
  const tel={...event,attendees:[],description:"Calendly.com<br>Telefono: +39 333 000 0002"};
  assert.equal(match(tel).automatic,true);
  const byId={...event,attendees:[],description:"https://calendly.com/reschedulings/I1"};
  assert.equal(match(byId).automatic,true);
  assert.equal(match({...byId,description:uri}).automatic,true);
  assert.equal(match(event,[activity],[lead],[{...sale,lead_id:null}]).automatic,true);
});
test("nome, conflitti, doppie copie e identificazione per nome richiedono conferma",()=>{
  assert.equal(match({...event,attendees:[],description:"Calendly.com<br>Nome del centro: Centro Blu"}).automatic,false);
  assert.equal(match({...event,description:"https://calendly.com/cancellations/I9"}).automatic,false);
  assert.equal(match(event,[activity],[lead,{id:"B",email:booking.email}]).automatic,false);
  const uncertain={...activity,details:{...body,prenotazione:{...booking,riconosciuto_da:"nome_centro"}}};
  assert.equal(match(event,[uncertain]).automatic,false);
  const copies=matchCalendly([event,{...event,id:"G2"}],[activity],[lead],[],[]);
  assert.deepEqual(copies.map(m=>m.automatic),[false,false]);
});
test("nessun automatismo per disdette, orari diversi, attività doppie, eventi privati, ricorrenze o esiti",()=>{
  assert.equal(match(event,[{...activity,details:{...body,calendly_inactive:true}}]),undefined);
  assert.equal(match(event,[activity,activity]),undefined);
  assert.equal(match({...event,start:{dateTime:booked}}),undefined);
  assert.equal(match({...event,description:"Evento privato"}),undefined);
  assert.equal(match({...event,originalStartTime:event.start}),undefined);
  assert.equal(match(event,[activity],[lead],[sale]),undefined);
  assert.equal(match(event,[activity],[lead],[{...sale,lead_id:null,outcome:"excluded"}]),undefined);
  assert.equal(match(event,[activity],[lead],[],[{google_event_id:"G"}]),undefined);
});
const inputs={activities:[activity],outreach:[],standalone:[],revenue:[],externalSales:[sale],
  range:{from:"2026-12-12",to:"2026-12-16"},now:new Date("2026-12-17T10:00Z")};
const totals=patch=>kpi.calculateKpiRows({...inputs,...patch}).rows.reduce((a,r)=>
  [a[0]+r.discoveryBooked,a[1]+r.discoveryScheduled,a[2]+r.discoveryHeld],[0,0,0]);
test("KPI e report giornaliero contano una discovery al giorno di prenotazione reale e una prevista",()=>{
  assert.deepEqual(totals({}),[1,1,0]);
  assert.deepEqual(totals({externalSales:[]}),[1,1,0]);
  assert.deepEqual(totals({externalSales:[{...sale,booked_at:null,outcome:"lost"}]}),[1,1,1]);
  assert.equal(kpi.calculateKpiRows(inputs).evidence.filter(e=>e.kind==="discovery").length,1);
  assert.equal(suggestDailyReport("2026-12-12",inputs).discovery_booked,1);
  assert.equal(suggestDailyReport("2026-12-13",inputs).discovery_booked,0);
});
test("altro lead o altro orario restano separati, il link esplicito sopravvive al cambio d'ora",()=>{
  const moved={...sale,starts_at:"2026-12-15T12:30:00Z"};
  assert.deepEqual(totals({externalSales:[moved]}),[2,2,0]);
  assert.deepEqual(totals({externalSales:[{...sale,lead_id:"B"}]}),[2,2,0]);
  assert.deepEqual(totals({externalSales:[moved],activities:[{...activity,details:{...body,google_sale_id:"S"}}]}),[1,1,0]);
});
test("annullata fuori dai KPI netti, spostamento conta solo la nuova prenotazione",()=>{
  const old={...activity,details:{...body,calendly_inactive:true}};
  const cancel={...activity,event_type:"discovery_cancelled",details:canceled};
  const excluded={...sale,outcome:"excluded"};
  assert.deepEqual(totals({activities:[old,cancel],externalSales:[excluded]}),[0,0,0]);
  assert.deepEqual(totals({activities:[old,cancel,activity],externalSales:[excluded,sale]}),[1,1,0]);
});
test("campi Calendly parziali e disdette incoerenti non entrano nel percorso precedente",async()=>{
  const {post,calls}=endpoint();
  const {invitee_uuid,invitee_uri,...partial}=booking;
  assert.equal((await post({...body,prenotazione:partial})).status,400);
  assert.equal((await post({...canceled,prenotazione:{...booking,new_invitee:uri+"/invitees/I2"}})).status,400);
  assert.equal((await post({...body,evento:"risposta",prenotazione:null})).status,400);
  assert.equal(calls.length,0);
});
test("più invitati e task già esistente bloccano la classificazione automatica",()=>{
  const group={...event,description:booking.invitee_uri,attendees:[...event.attendees,{email:"extra@example.test"}]};
  assert.equal(match(group).automatic,false);
  assert.equal(match(event,[activity],[lead],[],[{lead_id:"L",appointment_type:"discovery",due_at:start}]),undefined);
});
test("migrazione CRM, controlli statici sui permessi e sulle protezioni concorrenti",()=>{
  const sql=readFileSync("supabase/upgrade_calendly_discovery.sql","utf8");
  assert.match(sql,/enable row level security/i);
  assert.match(sql,/revoke all on public.calendly_discoveries from public, anon, authenticated/i);
  assert.match(sql,/grant execute on function public.receive_calendly_discovery\(jsonb,text\) to service_role/i);
  assert.doesNotMatch(sql,/grant execute on function public.receive_calendly_discovery[^;]+authenticated/i);
  assert.equal(sql.match(/pg_advisory_xact_lock/g).length,2);
  assert.match(sql,/active := not cancelled and current_row.cancellation is null and current_row.replaced_by is null/);
  assert.match(sql,/if active and not historical and target.id is null then\s+insert into public.leads/);
  assert.match(sql,/on conflict \(client_id,event_key\) do nothing/);
  assert.match(sql,/g.outcome='pending'/);
  assert.match(sql,/sale := public.save_google_sale/);
  assert.doesNotMatch(sql,/delete from|insert into public.sales_tasks|stage_id\s*=\s*'SETTING'/i);
});
test("link non Meet o non utilizzabile diventa null senza bloccare la coda", async () => {
  const {post, calls} = endpoint();
  for (const link of ["https://zoom.us/j/123", "https://meet.google.com.example.test/abc",
    "https://calendly.com/cancellations/I1", "javascript:alert(1)", null, {}, ""]) {
    for (const input of [body, canceled]) {
      const response = await post({...input, prenotazione:{...input.prenotazione, link}});
      assert.equal(response.status, 200);
      assert.equal(calls.at(-1).args.p_details.prenotazione.link, null);
      assert.equal(calls.at(-1).args.p_details.id_evento, input.id_evento);
    }
  }
  assert.equal(calls.length, 14);
});

const migration = readFileSync("supabase/upgrade_calendly_discovery.sql", "utf8");
test("SQL, solo la prenotazione Calendly attiva e futura può riaprire LOST nella stessa pipeline", () => {
  const reason = migration.indexOf("perform set_config('app.motivo_stage', 'Discovery prenotata su Calendly', true)");
  const sync = migration.indexOf("public.sync_calendar_lead_stage(");
  assert.ok(reason > 0 && reason < migration.indexOf("insert into public.leads") && reason < sync);
  const branch = migration.slice(reason, sync);
  assert.match(branch, /if active and not historical then[^;]+upper\(trim\(s.name\)\)='LOST'/);
  assert.match(branch, /s.pipeline_id=target.pipeline_id and upper\(trim\(s.name\)\)='DISCOVERY'/);
  assert.match(branch, /set stage_id=discovery_stage,lost_reason=null/);
  assert.doesNotMatch(migration, /create or replace function public.sync_calendar_lead_stage/);
});

test("SQL, solo la disdetta definitiva senza altre call riporta il lead tra i richiami di oggi a Roma", () => {
  const cancellation = migration.slice(migration.indexOf("elsif not historical and not active"), migration.indexOf("return jsonb_build_object('ok',true,'lead_id'"));
  assert.match(cancellation, /d.starts_at=target.next_action_at/);
  assert.match(cancellation, /not exists\(select 1 from public.sales_tasks/);
  assert.match(cancellation, /least\(next_time,min\(g.starts_at\)\)[^;]+g.appointment_type='discovery' and g.starts_at>now\(\)/);
  assert.match(cancellation, /next_time is null and current_row.cancellation is not null and current_row.replaced_by is null/);
  assert.match(cancellation, /not coalesce\(.*rescheduled.*false\) then\s+next_time := now\(\)/);
  assert.match(cancellation, /if next_time is not null then\s+update public.leads set next_action_at=next_time,next_action_date=\(next_time at time zone 'Europe\/Rome'\)::date/);
  const { matchesWork } = fixture("src/leadWork.ts", {"./dates":deps["./dates"]});
  const day = deps["./dates"].romeDay("2026-12-13T23:15:00Z");
  assert.equal(day, "2026-12-14");
  assert.equal(matchesWork({...lead,next_action_date:day}, [], "today", day, false), true);
});

test("recupero storico, attività nei KPI e sola proposta Google anche con ID esatto", () => {
  const history = {...activity, details:{...body,calendly_historical:true}};
  assert.equal(match({...event,description:booking.invitee_uri}, [history]).automatic, false);
  assert.deepEqual(totals({activities:[history]}), [1,1,0]);
  assert.match(migration,/historical boolean := at_time <= now\(\)/);
  assert.match(migration,/'calendly_historical',historical/);
  assert.match(migration,/a.details->>'calendly_historical'='false'[\s\S]*then return null; end if;[\s\S]*public.save_google_sale\(/);
});

const ep = {id:"ep",client_id:"crm",name:"EP Studio",assigned_to:"Titolare"};
const previousAt = "2026-12-14T12:00:00+01:00";
const callback = "2026-12-16T08:30:00Z";
const postponed = Object.freeze({...sale,lead_id:ep.id,client_id:ep.client_id,contact_name:ep.name,
  assigned_to:ep.assigned_to,starts_at:previousAt,outcome:"rescheduled",next_action_at:callback,note:"Richiamare"});
const undated = Object.freeze({...postponed,next_action_at:null,
  ...core.persistChoice("postponed","Richiamare EP Studio")});
const replacement = {...postponed,id:"S2",outcome:"pending",next_action_at:null,starts_at:start,booked_at:"2026-12-14T14:00:00Z"};
const prior = {...activity,client_id:ep.client_id,lead_id:ep.id,scheduled_at:previousAt,
  details:{...body,prenotazione:{...booking,inizio:previousAt}}};
const epBooking = old_invitee => ({...activity,client_id:ep.client_id,lead_id:ep.id,id:"A2",
  event_key:"whatsapp:calendly:I2",occurred_at:replacement.booked_at,details:{...body,
    id_evento:"calendly:I2",quando:replacement.booked_at,prenotazione:{...booking,invitee_uuid:"I2",
      invitee_uri:uri.replace("E1","E2")+"/invitees/I2",scheduled_event_uuid:"E2",old_invitee}}});
const forecast = (rows, sales) => rebooking.appointmentForecast([], rebooking.currentBookings(rows, sales), [ep])
  .map(t=>[t.lead_id, Date.parse(t.due_at)]);

for (const linked of [true,false]) {
  test("EP Studio, Rimandata a mano poi nuova discovery " + (linked ? "con old_invitee" : "senza link allo spostamento"), () => {
    const next = epBooking(linked ? booking.invitee_uri : null);
    const old = linked ? {...prior,details:{...prior.details,calendly_inactive:true}} : prior;
    assert.deepEqual(forecast([prior],[postponed]),[[ep.id, Date.parse(callback)]]);
    for (const activities of [[next],[next,old],[old,next]]) {
      for (const externalSales of [[postponed],[postponed,replacement]]) {
        const input = {...inputs,activities,externalSales};
        assert.deepEqual(forecast(activities,externalSales),[[ep.id, Date.parse(start)]]);
        assert.deepEqual(totals(input),[1,1,0]);
        const evidence = kpi.calculateKpiRows(input).evidence.filter(e=>e.kind==="discovery");
        assert.equal(evidence.length,1);
        assert.equal(Date.parse(evidence[0].scheduled),Date.parse(start));
        assert.equal(suggestDailyReport("2026-12-12",input).discovery_booked,0);
        assert.equal(suggestDailyReport("2026-12-13",input).discovery_booked,0);
        assert.equal(suggestDailyReport("2026-12-14",input).discovery_booked,1);
      }
    }
    for (const origin of ["google","pipeline"]) {
      assert.deepEqual(totals({activities:[old,next],externalSales:[postponed,replacement],origin}),[1,1,0]);
    }
    assert.equal(postponed.outcome,"rescheduled");
    assert.equal(postponed.next_action_at,callback);
  });
}

test("EP Studio, nessuna sostituzione per altri lead, richiami ambigui o prenotazioni anteriori", () => {
  const next=epBooking(null);
  for (const row of [{...next,lead_id:"diverso"},{...next,client_id:"altro"},
      {...next,occurred_at:booked},epBooking(uri+"/invitees/diverso")]) {
    assert.equal(rebooking.replacedDiscoveries([prior,row],[postponed]).saleIds.size,0);
  }
  const other={...postponed,id:"S3",starts_at:"2026-12-13T14:30:00Z"};
  assert.equal(rebooking.replacedDiscoveries([prior,next],[postponed,other]).saleIds.size,0);
  const direct=epBooking(booking.invitee_uri);
  assert.deepEqual([...rebooking.replacedDiscoveries([direct,prior],[postponed,other]).saleIds],["S"]);
  for (const outcome of ["no_show","lost","won","follow_up","pending"]) {
    assert.equal(rebooking.replacedDiscoveries([prior,direct],[{...postponed,outcome}]).saleIds.size,0);
  }
  assert.equal(rebooking.replacedDiscoveries([prior,direct],[{...postponed,appointment_type:"demo"}]).saleIds.size,0);
});

test("EP Studio, in home sparisce il richiamo sostituito ma la lettura del registro resta intatta",async()=>{
  const requests=[];
  const supabase={from(table) {
    requests.push(table);
    const builder={select:()=>builder,eq:()=>builder,in:()=>builder,like:()=>builder,order:()=>builder,
      range:async()=>({data:table==="lead_activities"?[prior,epBooking(null)]:[postponed,replacement],error:null})};
    return builder;
  }};
  const data=fixture("src/googleSalesData.ts",{"./supabaseClient":{supabase},"./calendlyRebooking":rebooking});
  assert.deepEqual((await data.loadGoogleActions(ep.client_id)).data,[replacement]);
  assert.deepEqual((await data.loadGoogleSales(ep.client_id)).data,[postponed,replacement]);
  assert.deepEqual(requests,["google_sales_appointments","lead_activities","google_sales_appointments"]);
});

test("EP Studio, lo storico mostra Rimandata e conserva la nota senza indicare un no-show",async()=>{
  const state=[], effects=[];
  let index=0;
  const react={
    useState(initial) {
      const i=index++;
      if (!(i in state)) state[i]=initial;
      return [state[i], value=>{state[i]=value;}];
    },
    useEffect(effect){effects.push(effect);},
  };
  const supabase={from(table) {
    let rows=table==="google_sales_appointments"?[postponed,
      {...undated,id:"undated"},
      {...undated,id:"cancelled",...core.persistChoice("cancelled","Nota disdetta")},
      {...undated,id:"excluded",note:"Esclusione privata"}]:[];
    const builder={select:()=>builder,eq:()=>builder,order:()=>builder,
      in(key,values){rows=rows.filter(s=>values.includes(s[key]));return builder;},
      limit:async()=>({data:rows,error:null})};
    return builder;
  }};
  const {default:timeline}=fixture("src/LeadTimeline.tsx",{
    react,"react/jsx-runtime":jsx,"./async":{withTimeout:p=>p},"./supabaseClient":{supabase},
    "./googleSales":core,"./dates":deps["./dates"],"./leadNotes":{},
  });
  const props={lead:{...ep,created_at:booked},activities:[],stages:[],notes:[],contracts:[],payments:[]};
  timeline(props);
  effects.forEach(effect=>effect());
  await new Promise(resolve=>setImmediate(resolve));
  index=0;
  const html=renderToStaticMarkup(timeline(props));
  assert.match(html,/Discovery · Rimandata/);
  assert.match(html,/Richiamare/);
  assert.match(html,/Discovery · Rimandato · data da definire/);
  assert.match(html,/Discovery · Disdetta/);
  assert.match(html,/Nota disdetta/);
  assert.doesNotMatch(html,/No-show|Svolta|Esclusione privata|\[Calendario ·/);
});

test("EP Studio, catena di due rinvii recuperata in ordine inverso e riferimento dal vecchio invito",()=>{
  const second=epBooking(null);
  const old={...prior,details:{...prior.details,calendly_inactive:true,replaced_by:"I2"}};
  const movedAgain={...replacement,outcome:"rescheduled",next_action_at:callback};
  const third={...second,id:"A3",occurred_at:"2026-12-15T13:00:00Z",scheduled_at:"2026-12-16T15:00:00Z",
    details:{prenotazione:{invitee_uuid:"I3"}}};
  const rows=[third,second,old];
  assert.deepEqual(forecast(rows,[movedAgain,postponed]),[[ep.id,Date.parse(third.scheduled_at)]]);
  assert.deepEqual(totals({activities:rows,externalSales:[movedAgain,postponed]}),[1,1,0]);
  assert.deepEqual(forecast([second,old],[postponed]),[[ep.id,Date.parse(start)]]);
});

for (const linked of [true,false]) {
  test("EP Studio rimandata senza data, poi nuova prenotazione " + (linked ? "con old_invitee" : "senza old_invitee"), () => {
    assert.equal(rebooking.isPostponedDiscovery(undated),true);
    assert.deepEqual(totals({activities:[prior],externalSales:[undated]}),[1,0,0]);
    assert.deepEqual(forecast([prior],[undated]),[]);
    const next = epBooking(linked ? booking.invitee_uri : null);
    const old = linked ? {...prior,details:{...prior.details,calendly_inactive:true,replaced_by:"I2"}} : prior;
    for (const activities of [[next],[next,old],[old,next]]) {
      for (const externalSales of [[undated],[undated,replacement]]) {
        const input = {...inputs,activities,externalSales};
        assert.deepEqual(forecast(activities,externalSales),[[ep.id, Date.parse(start)]]);
        assert.deepEqual(totals(input),[1,1,0]);
        const proofs = kpi.calculateKpiRows(input).evidence.filter(e=>e.kind==="discovery");
        assert.equal(proofs.length,1);
        assert.equal(Date.parse(proofs[0].scheduled),Date.parse(start));
        assert.equal(suggestDailyReport("2026-12-12",input).discovery_booked,0);
        assert.equal(suggestDailyReport("2026-12-13",input).discovery_booked,0);
        assert.equal(suggestDailyReport("2026-12-14",input).discovery_booked,1);
      }
    }
    for (const origin of ["google","pipeline"]) {
      assert.deepEqual(totals({activities:[old,next],externalSales:[undated,replacement],origin}),[1,1,0]);
    }
    assert.equal(core.undatedReason(undated),"postponed");
    assert.equal(core.saleDetails(undated),"Richiamare EP Studio");
  });
}

test("esclusioni con motivo, una prenotazione senza presenza, no-show o prossima azione",()=>{
  for (const reason of ["postponed","cancelled"]) {
    const marked = {...undated,...core.persistChoice(reason,"Nota originale")};
    for (const activities of [[],[prior],[{...prior,details:{...prior.details,calendly_inactive:true}}]]) {
      const input = {...inputs,activities,externalSales:[marked]};
      assert.deepEqual(totals(input),[1,0,0]);
      const {rows,evidence} = kpi.calculateKpiRows(input);
      assert.equal(rows.reduce((n,r)=>n+r.noShow+r.callFromCalendar,0),0);
      assert.equal(evidence.length,1);
      assert.ok(evidence[0].label.includes(core.undatedLabels[reason]));
      assert.deepEqual(forecast(activities,[marked]),[]);
      assert.equal(core.saleNeedsAction(marked,inputs.now),false);
    }
    assert.equal(rebooking.isPostponedDiscovery(marked),reason==="postponed");
  }
  assert.deepEqual(totals({activities:[],externalSales:[{...undated,note:"Esclusione manuale"}]}),[0,0,0]);
});

test("SQL, prefisso Disdetta solo per cancellazione definitiva di una discovery pendente",()=>{
  const sql = migration.slice(migration.indexOf("update public.google_sales_appointments g set outcome='excluded'"),migration.indexOf("end loop;"));
  assert.match(sql,/prior\.cancellation is not null and prior\.replaced_by is null/);
  assert.match(sql,/not coalesce\(\(prior\.cancellation #>> '\{prenotazione,rescheduled\}'\)::boolean,false\)/);
  assert.ok(sql.includes("then concat_ws(E'\\n','" + core.persistChoice("cancelled","").note + "',nullif(g.note,''))"));
  assert.match(sql,/else g\.note end/);
  assert.match(sql,/g\.appointment_type='discovery' and g\.outcome='pending'/);
  assert.match(sql,/booked_at=coalesce\(g\.booked_at,/);
  const old = {...prior, details:{...prior.details,calendly_inactive:true}};
  const final = {...undated,...core.persistChoice("cancelled","Nota commerciale")};
  assert.deepEqual(totals({activities:[old],externalSales:[final]}),[1,0,0]);
  assert.equal(core.saleDetails(final),"Nota commerciale");
  assert.deepEqual(totals({activities:[old],externalSales:[{...final,note:"Nota commerciale"}]}),[0,0,0]);
});
