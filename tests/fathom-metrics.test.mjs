import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import handler from "../api/discovery-summary.js";

function fixture(name, deps = {}) {
  const { outputText } = ts.transpileModule(readFileSync("src/" + name + ".ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext }
  });
  const result = {};
  new Function("exports", "require", outputText)(result, key => {
    assert.ok(deps[key],key);
    return deps[key];
  });
  return result;
}
const google = fixture("googleSales");
const rebooking = fixture("calendlyRebooking", {"./googleSales":google});
const deps = {"./dates":fixture("dates"),"./salesKpi":fixture("salesKpi"),"./googleSales":google,"./calendlyRebooking":rebooking};
const kpi = fixture("salesKpiRows",deps);
const reports = fixture("salesReporting",{...deps,"./dailySales":fixture("dailySales"),"./salesKpiRows":kpi});
const owner = "cc9de596-9011-4d70-b3f5-4c5e49f6cec3";
const clientId = "fae0d66c-0e93-4e5e-b6f1-82ad0c47674c";
const range = { from:"2026-03-29", to:"2026-03-29" };
const at = "2026-03-29T12:30:00Z";
const meet = "https://meet.google.com/abc-defg-hij";
const booking = { id:"b",lead_id:"lead",client_id:clientId,scheduled_at:at,occurred_at:"2026-03-28T15:00:00Z",
  event_type:"discovery_booked",outcome:"scheduled",created_by:"Ettore",
  details:{task_id:"task",owner_at_event:"Ettore",booked_by:"Asmaa",setter_id:"setter"} };
const task = { id:"task",lead_id:"lead",due_at:at,appointment_type:"discovery",appointment_status:"scheduled",
  google_event_id:"google",title:"Studio Esempio — Discovery",created_by:"Asmaa",setter_id:"setter",commercial_tracked:true };
const match = {event:"crm-task",at,leadId:"lead",pending:true,minutes:20};
const event = {id:match.event,at:Date.parse(at),meet,checkPresence:true,title:task.title,name:"Studio Esempio"};
const recording = {recording_id:123,meeting_title:"Impromptu Google Meet Meeting",meeting_url:meet,
  url:"https://fathom.video/calls/456",recording_start_time:"2026-03-29T12:35:00Z",
  recording_end_time:"2026-03-29T12:55:00Z",scheduled_start_time:"2026-03-29T12:35:00Z",calendar_invitees:[]};
async function api(t, {user=owner, speakers=["Host","Cliente"], events=[event], meetings=[recording], reviews=[], error=false}={}) {
  process.env.FATHOM_API_KEY="test";
  let reads=0;
  t.mock.method(globalThis,"fetch",async (url, opts)=>{
    if (url.pathname==="/auth/v1/user") return Response.json({id:user});
    if (url.pathname.endsWith("/profiles")) return Response.json([{role:"admin"}]);
    if (url.pathname.endsWith("/fathom_calendar_reviews")) return Response.json(reviews);
    assert.equal(url.hostname,"api.fathom.ai");
    assert.equal(opts.headers.authorization,undefined);
    if(url.pathname.endsWith("/transcript")){
      reads++;
      if(error) return new Response(null,{status:429});
      return Response.json({transcript:speakers.map(display_name=>({speaker:{display_name},text:"privato"}))});
    }
    assert.equal(url.searchParams.has("include_summary"),false);
    return Response.json({items:meetings});
  });
  const host="crm-estetica-premium.vercel.app";
  const res={setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;}};
  await handler({method:"POST",headers:{host,origin:"https://"+host,apikey:"anon",authorization:"Bearer test"},
    body:{mode:"metrics",events,from:event.at-3600000,to:event.at+3600000}},res);
  t.mock.restoreAll();
  return {code:res.code,...res.data,reads};
}
function load({user=owner,tasks=[task],start=at}={}) {
  const db={auth:{getSession:async()=>({data:{session:{user:{id:user}}}})},from(table){
    assert.equal(table,"sales_tasks");
    const q={abortSignal:async()=>({data:tasks})};
    for(const key of ["select","eq","not","gte","lt","order","range"])q[key]=()=>q;
    return q;
  }};
  return fixture("fathomMetrics",{...deps,react:{}, "./supabaseClient":{supabase:db},
    "./settingDiscovery":fixture("settingDiscovery"),
    "./calendarGoogle":{listGoogleCalendarEvents:async()=>[{id:"google",start:{dateTime:start},hangoutLink:meet}]},
    "./fathomCalendar":{callInfo:(title,lead,g)=>({title,meet:g?.hangoutLink}),readFathom:async body=>{
      assert.equal(body.mode,"metrics");assert.equal(body.events[0].meet,meet);
      assert.equal(body.to-body.from,23*3600000);
      return {state:"ready",partial:false,linked:body.events.map(e=>({event:e.id,minutes:e.checkPresence?20:null}))};
    }}});
}
const {applyPresence}=load();
const calculate=(rows=[booking],matches=[match],sales=[])=>{
  const {activities,google:externalSales}=applyPresence(rows,sales,matches);
  const input={activities,externalSales,outreach:[],standalone:[],revenue:[],range};
  const data=kpi.calculateKpiRows(input);
  return {...data,total:kpi.sumRows(data.rows),report:reports.suggestDailyReport(range.from,input)};
};
test("Fathom senza invitati, titolo generico e ritardo: solo durata e link privato",async t=>{
  const data=await api(t);
  assert.deepEqual(data.linked,[{event:"crm-task",minutes:20,url:recording.url}]);
  assert.equal(data.reads,1);
  assert.equal((await api(t,{user:"setter"})).code,403);
});
test("Attesa in solitaria, trascrizione incompleta o esito già scritto non producono presenze",async t=>{
  assert.equal((await api(t,{speakers:["Host","Host","Unknown"]})).linked[0].minutes,null);
  assert.equal((await api(t,{error:true})).partial,true);
  assert.equal((await api(t,{events:[{...event,checkPresence:false}]})).reads,0);
});
test("Rifiuta Meet diverso, ambiguità, registrazioni fuori funnel e corrispondenze solo orarie",async t=>{
  for(const options of [{events:[event,{...event,id:"altra"}]}, {events:[{...event,meet:undefined}]},
    {meetings:[{...recording,meeting_url:meet+"a"}]}, {reviews:[{call_id:"456",label:"Interna"}]},
    {meetings:[recording,{...recording,recording_id:321}]}]){
    const data=await api(t,options);
    assert.equal(data.linked.length,0); assert.equal(data.reads,0);
  }
});
test("Asmaa fissa, Ettore conduce: una presenza, zero qualifiche, niente doppioni nel report", async ()=>{
  const inputs={clientId,range,sales:[],leads:[{id:"lead"}]};
  const sync=async opts=>(await load(opts).loadFathomMetrics(inputs,new AbortController().signal)).matches;
  const [m]=await sync();
  assert.equal(m.setter,"Asmaa");
  for(const options of [{user:"setter"},{start:"2026-03-29T12:40:00Z"},{tasks:[{...task,appointment_status:"cancelled"}]}])
    assert.deepEqual(await sync(options),[]);
  const {total,evidence,report}=calculate([booking],[m,m]);
  assert.deepEqual([total.discoveryScheduled,total.discoveryHeldBooked,total.discoveryHeld,total.discoveryUnrated,total.qualified,total.callMinutes,total.discoveryBooked],[1,1,1,1,0,20,0]);
  assert.equal(evidence[0].owner,"Ettore");assert.equal(evidence[0].event,"crm-task");
  assert.equal(report.discovery_held,1);
});
test("Precedenza agli esiti manuali, ai no-show e alle correzioni di orario o lead",()=>{
  for(const outcome of ["qualified","not_qualified","no_show","no_answer"]){
    const row={...booking,id:"out",event_type:"discovery_call",outcome,duration_minutes:12};
    const {total}=calculate([booking,row]);
    assert.equal(total.discoveryHeld,outcome.startsWith("no_")?0:1);
    assert.equal(total.discoveryUnrated,0); assert.equal(total.qualified,outcome==="qualified"?1:0);
  }
  for(const m of [{...match,at:"2026-03-29T13:30:00Z"},{...match,leadId:"other"},{...match,minutes:null},{...match,pending:false}])
    assert.equal(calculate([booking],[m]).total.discoveryHeld,0);
});
test("Appuntamento Google collegato: presenza unica, nessuna proposta o vendita dedotta",()=>{
  const sale={id:"sale",google_event_id:"g",lead_id:"lead",starts_at:at,booked_at:at,appointment_type:"discovery",outcome:"pending",revenue_type:"new"};
  const m={...match,event:"google-g"};
  const {total}=calculate([booking],[match,m],[sale]);
  assert.deepEqual([total.discoveryHeld,total.discoveryHeldBooked,total.discoveryScheduled,total.proposals,total.won],[1,1,1,0,0]);
  assert.equal(calculate([],[m],[{...sale,outcome:"no_show"}]).total.discoveryHeld,0);
});
