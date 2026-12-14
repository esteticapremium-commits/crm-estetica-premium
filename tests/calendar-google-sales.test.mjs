import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
function fixture(file, imports = {}) {
  const { outputText } = ts.transpileModule(readFileSync("src/" + file, "utf8"), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  });
  const result = {};
  new Function("exports", "require", outputText)(result, name => imports[name] ?? require(name));
  return result;
}
const core = fixture("googleSales.ts");
const sales = fixture("calendarSales.ts", { "./googleSales": core });
const { GoogleAppointmentFacts, AppointmentFacts } = fixture("CalendarAppointmentFacts.tsx", {
  "./calendarSales": sales, "./leadNotes": fixture("leadNotes.ts", { "./async": {} }),
});
const event = {
  id: "original", iCalUID: "uid", summary: "Anna e Venditore",
  description: "Prenota la discovery.<br>Numero di Telefono: +39 333 000 0001<br>Nome del Centro: Centro Blu<br>Offerto da Calendly.com",
  attendees: [{ self: true, email: "owner@example.test" }, { email: "anna@example.test" }],
  hangoutLink: "https://meet.google.com/abc-defg-hij",
  start: { dateTime: "2035-01-15T12:30:00+01:00" }, end: { dateTime: "2035-01-15T13:00:00+01:00" },
};
const sale = {
  google_key: core.googleSaleKey(event), google_event_id: event.id, contact_name: "Centro Blu",
  starts_at: "2035-01-15T11:30:00Z", appointment_type: "discovery", assigned_to: "Venditore",
  outcome: "pending", note: "Nota commerciale", lead_id: "one",
};
const lead = { id: "one", name: "Centro blu", phone: "3330000001", email: "crm@example.test", notes: "Nota lead" };

test("Google personale ed escluso restano grigi, vendita salvata usa lo stile CRM e i colori degli esiti", () => {
  const display = fields => sales.googleAppointment(event, fields);
  assert.equal(display().kind, "google");
  assert.equal(display({...sale, outcome:"excluded"}).kind, "google");
  assert.equal(display(sale).kind, "crm");
  assert.equal(display(sale).title, "Centro Blu");
  assert.equal(display(sale).skipAsNext, false);
  assert.equal(display({...sale, outcome:"no_show"}).state, "absent");
  assert.equal(display({...sale, outcome:"won"}).state, "won");
  assert.equal(display({...sale, outcome:"lost"}).state, "negative");
  assert.equal(display({...sale, appointment_type:"follow_up"}).label, "Follow-up");
});
test("riconosce copie e ID precedenti senza associare due occorrenze diverse", () => {
  const lookup = sales.indexCalendarSales([sale]);
  assert.equal(lookup({...event, id:"copy"}), sale);
  assert.equal(lookup({...event, iCalUID:undefined}), sale);
  assert.equal(lookup({...event, id:"other", iCalUID:"other"}), undefined);
  const a = {...event, id:"a", originalStartTime:event.start};
  const b = {...event, id:"b", originalStartTime:event.end};
  const first = {...sale, google_key:core.googleSaleKey(a), google_event_id:"a"};
  assert.equal(sales.indexCalendarSales([first])(b), undefined);
});
test("usa durata e data reali, segnala uno spostamento solo se cambia l’istante", () => {
  const a = sales.googleAppointment(event, sale);
  assert.equal(a.minutes, 30);
  assert.equal(a.changed, false);
  const b = sales.googleAppointment({...event, start:{dateTime:"2035-01-15T12:15:00+01:00"}},sale);
  assert.equal(b.changed, true);
  assert.equal(b.minutes, 45);
  assert.equal(sales.googleAppointment({...event,end:undefined},sale).minutes,null);
});
test("Calendly propone il lead unico, nessun abbinamento per dati ambigui o numeri parziali", () => {
  const f = sales.bookingFields(event);
  assert.equal(f.center, "Centro Blu");
  assert.equal(f.discovery, true);
  assert.equal(f.email, "anna@example.test");
  assert.equal(sales.suggestedBookingLead([lead], f), lead);
  assert.equal(sales.suggestedBookingLead([lead], {phone:f.phone}), lead);
  assert.equal(sales.suggestedBookingLead([lead], {center:"CentroBlu"}), lead);
  assert.equal(sales.suggestedBookingLead([lead], {phone:"0000001"}), undefined);
  assert.equal(sales.suggestedBookingLead([lead, {...lead,id:"two"}], f), undefined);
  assert.equal(sales.bookingFields({...event, attendees:[...event.attendees, {email:"b@example.test"}]}).email,undefined);
  assert.equal(sales.bookingFields({hangoutLink:"javascript:alert(1)"}).meet,undefined);
});
test("scheda commerciale identica nei campi condivisi, dettaglio Meet e note separati", () => {
  const render = (component, props) => renderToStaticMarkup(createElement("dl",null,createElement(component,props)));
  const native = render(AppointmentFacts, {at:sale.starts_at,minutes:30,status:"Da svolgere",assigned:sale.assigned_to,lead,note:sale.note});
  const external = render(GoogleAppointmentFacts,{event,sale,lead});
  assert.ok(external.startsWith(native.slice(0,-5)));
  for (const value of ["Quando","30 minuti","Esito","Assegnato a","Venditore","Centro blu",lead.phone,lead.email,lead.notes,sale.note,event.hangoutLink,"anna@example.test"]) assert.ok(external.includes(value),value);
  assert.ok(!external.includes("<small>+39 333 000 0001</small>"));
  const other = render(GoogleAppointmentFacts,{event:{...event,organizer:{displayName:"Responsabile"}},sale,lead:{...lead,phone:"3330000002"}});
  assert.ok(other.includes("Responsabile") && other.includes("<small>+39 333 000 0001</small>") && other.includes("3330000002"));
  const separate=render(GoogleAppointmentFacts,{event,sale:{...sale,lead_id:null}});
  assert.match(separate,/Nessun lead collegato/);
  assert.ok(!separate.includes(lead.email));
  assert.ok(separate.includes("<small>+39 333 000 0001</small>"));
});

const { crmResult, nextLeadStep } = fixture("calendarOutcomes.ts");
const { EventButton } = fixture("CalendarSchedule.tsx", { "./dates": {}, "./calendarLayout": {} });

test("una setting non interessata resta rossa anche se svolta, con esito leggibile nella scheda breve", () => {
  const result = crmResult({appointment_type: "setting", appointment_status: "held", appointment_outcome: "not_interested"});
  assert.deepEqual(result, {state:"negative", label:"Non interessato"});
  const html = renderToStaticMarkup(createElement(EventButton, {compact:true, event:{
    at:"2026-12-14T10:30:00Z", title:"Centro", kind:"crm", subtitle:"Setting · Non interessato",
    state:result.state, badge:result.label,
  }}));
  assert.match(html, /data-state="negative"/);
  assert.match(html, />Non interessato<\/span>/);
  assert.match(html, />11:30<\/time>/);
});

test("distingue la disdetta dalla mancata risposta e dal no-show", () => {
  const missed = { appointment_status:"no_show", appointment_type:"discovery", appointment_outcome:"no_answer" };
  assert.equal(crmResult(missed).label,"No-show");
  assert.equal(crmResult({...missed,appointment_type:"setting"}).label,"Non risponde");
  assert.equal(crmResult({...missed,appointment_outcome:"no_show"}).label,"Disdetta");
  assert.equal(crmResult({...missed,appointment_outcome:"no_show",appointment_type:"demo"}).label,"No-show");
  assert.equal(crmResult({appointment_status:"held",appointment_outcome:"answered"}).label,"Ha risposto");
  assert.equal(crmResult({appointment_status:"held",appointment_outcome:"not_qualified"}).state,"negative");
  assert.equal(crmResult({appointment_status:"scheduled"}).state,undefined);
});

test("dalla setting del 14 trova la discovery del 22 anche fuori settimana, solo per lo stesso lead", () => {
  const now = Date.parse("2026-12-14T11:00:00Z");
  const task = {id:"next",lead_id:"one",appointment_type:"discovery",due_at:"2026-12-22T11:00:00Z"};
  const earlier = {...task,due_at:"2026-12-15T11:00:00Z"};
  const tasks = [task,{...earlier,lead_id:"other"},{...earlier,id:"selected"},
    {...earlier,appointment_status:"no_show"},{...earlier,appointment_status:"cancelled"},
    {...earlier,completed_at:earlier.due_at},{...earlier,appointment_type:null}];
  const next = nextLeadStep("one",tasks,[sale],"selected",now);
  assert.deepEqual(next,{at:task.due_at,label:"Discovery"});
  assert.match(fixture("CalendarAppointmentFacts.tsx", {"./calendarSales":sales,"./leadNotes":{}}).formatDateTime(next.at), /martedì 22 dicembre.*12:00/);
  assert.equal(nextLeadStep("one",[],[sale],"selected",now).at,sale.starts_at);
  assert.equal(nextLeadStep("other",[],[sale],"selected",now),undefined);
});

test("rinvio senza data e disdetta conservano nota e prenotazione, senza call, incasso o no-show", () => {
  for (const reason of ["postponed","cancelled"]) {
    const saved = {...sale,booked_at:sale.starts_at,...core.persistChoice(reason,"Nota\nseconda riga")};
    const info = sales.googleAppointment(event,saved);
    assert.equal(info.kind,"crm");
    assert.equal(info.state,reason === "postponed" ? "moved" : "cancelled");
    assert.equal(info.skipAsNext,true);
    assert.equal(core.undatedReason(saved),reason);
    assert.equal(info.note,"Nota\nseconda riga");
    assert.deepEqual(core.googleSaleMetrics(saved,"2035-01-15"),{discoveryBooked:1});
    assert.equal(core.undatedReason(core.persistChoice("no_show",info.note)),undefined);
    assert.equal(nextLeadStep("one",[],[saved],"current"),undefined);
  }
  assert.equal(sales.suggestedType(event),"discovery");
  assert.equal(sales.suggestedType({summary:"Follow-up post closing"}),"follow_up");
  assert.equal(sales.suggestedType({summary:"Evento privato"}),"");
});

const { callsWithBooking } = fixture("calendarOutcomes.ts");
const setting = { id:"call", lead_id:"one", appointment_type:"setting", appointment_outcome:"answered",
  appointment_status:"held", due_at:"2026-12-14T10:00:00Z" };
const discovery = { id:"disco", lead_id:"one", appointment_type:"discovery", appointment_status:"scheduled",
  due_at:"2026-12-22T11:00:00Z", created_at:"2026-12-14T10:12:00Z" };
const source = { details:{ task_id:"disco", source_outcome_key:"appointment:call:outcome" } };

test("la setting diventa Discovery prenotata in verde anche con discovery fuori settimana", () => {
  const later = {...setting, id:"second", due_at:"2026-12-14T10:05:00Z"};
  const booked = callsWithBooking([setting,later,discovery],[source],[]);
  assert.deepEqual([...booked],["call"]);
  const result = crmResult(setting,booked.has(setting.id));
  assert.deepEqual(result,{state:"held",label:"Discovery prenotata"});
  assert.equal(crmResult(later,booked.has(later.id)).label,"Ha risposto");
  for (const compact of [true,false]) {
    const html = renderToStaticMarkup(createElement(EventButton,{compact,event:{
      at:setting.due_at,title:"Centro",kind:"crm",subtitle:"Setting · "+result.label,state:result.state,badge:result.label,
    }}));
    assert.match(html,/data-state="held"/);
    assert.match(html,/>Discovery prenotata<\/span>/);
  }
});

test("discovery manuale o Google solo sull’ultima setting dello stesso lead precedente alla prenotazione", () => {
  const old = {...setting,id:"old",due_at:"2026-12-14T09:00:00Z"};
  const after = {...setting,id:"after",due_at:"2026-12-14T11:00:00Z"};
  const calls = [old,setting,after];
  assert.deepEqual([...callsWithBooking([...calls,discovery],[],[])],["call"]);
  const google = {...sale,starts_at:discovery.due_at,booked_at:discovery.created_at};
  assert.deepEqual([...callsWithBooking(calls,[],[google])],["call"]);
  assert.equal(callsWithBooking(calls,[],[{...google,outcome:"excluded"}]).size,0);
  assert.equal(callsWithBooking(calls,[],[{...google,lead_id:"two"}]).size,0);
});

test("una disdetta, un altro lead o un esito negativo non mostrano una discovery prenotata", () => {
  for (const patch of [{appointment_status:"cancelled"},{appointment_status:"no_show"},{lead_id:"other"},{appointment_type:"demo"}]) {
    assert.equal(callsWithBooking([setting,{...discovery,...patch}],[source],[]).size,0);
  }
  assert.equal(callsWithBooking([setting],[],[]).size,0);
  const negative = {...setting,appointment_outcome:"not_interested"};
  assert.equal(callsWithBooking([negative,discovery],[source],[]).size,0);
  assert.equal(crmResult(negative,true).state,"negative");
});

const qualified = {...discovery,appointment_status:"held",appointment_outcome:"qualified"};
const demo = {id:"demo",lead_id:"one",appointment_type:"demo",appointment_status:"scheduled",
  due_at:"2027-01-05T11:00:00Z",created_at:"2026-12-22T11:25:00Z"};
const demoSource = {details:{task_id:"demo",source_outcome_key:"appointment:disco:outcome"}};

test("setting e discovery mostrano entrambe la prenotazione successiva, anche fuori settimana", () => {
  const booked = callsWithBooking([setting,qualified,demo],[source,demoSource],[]);
  assert.equal(crmResult(setting,booked.has(setting.id)).label,"Discovery prenotata");
  const result = crmResult(qualified,booked.has(qualified.id));
  assert.deepEqual(result,{state:"held",label:"Demo prenotata"});
  for (const compact of [true,false]) {
    const html = renderToStaticMarkup(createElement(EventButton,{compact,event:{
      at:qualified.due_at,title:"Centro",kind:"crm",subtitle:"Discovery · "+result.label,state:result.state,badge:result.label,
    }}));
    assert.match(html,/data-state="held"/);
    assert.match(html,/>Demo prenotata<\/span>/);
  }
  const { AppointmentOutcomeChoices } = fixture("AppointmentFields.tsx",{
    "./LeadDateTimePicker":{}, "./appointments":{allowedOutcomes:()=>["qualified","not_qualified"]},
  });
  const choices = renderToStaticMarkup(createElement(AppointmentOutcomeChoices,{
    type:"discovery",value:"qualified",bookedLabel:result.label,onChange:()=>{},
  }));
  assert.match(choices,/data-booked="true"[^>]+aria-pressed="true">Demo prenotata/);
  assert.doesNotMatch(choices,/In target/);
});

test("in target resta visibile senza demo valida, senza scambiare conferme o rinnovi per demo", () => {
  for (const patch of [{appointment_status:"no_show"},{appointment_status:"cancelled"},{lead_id:"other"},
    {confirmation_for:"demo"},{audience:"client"},{created_at:"2026-12-02T10:00:00Z"}]) {
    const booked = callsWithBooking([qualified,{...demo,...patch}],[],[]);
    assert.equal(crmResult(qualified,booked.has(qualified.id)).label,"In target");
  }
  const negative = {...qualified,appointment_outcome:"not_qualified"};
  assert.equal(callsWithBooking([negative,demo],[demoSource],[]).size,0);
  assert.equal(crmResult(negative,true).state,"negative");
  assert.equal(crmResult(qualified).label,"In target");
});

test("una sola discovery riceve la demo, con precedenza al collegamento esplicito", () => {
  const other = {...qualified,id:"other",due_at:"2026-12-22T11:10:00Z"};
  const tasks = [qualified,other,demo];
  assert.deepEqual([...callsWithBooking(tasks,[demoSource],[])],["disco"]);
  assert.deepEqual([...callsWithBooking(tasks,[],[])],["other"]);
  assert.deepEqual([...callsWithBooking([qualified,other],[demoSource],[])],[]);
});

test("demo Google e discovery Google con demo esplicita mostrano lo stesso esito verde", () => {
  const googleDemo = {...sale,appointment_type:"demo",starts_at:demo.due_at,booked_at:demo.created_at};
  assert.deepEqual([...callsWithBooking([qualified],[],[googleDemo])],["disco"]);
  const googleDiscovery = {...sale,google_key:"other",outcome:"closing_booked",qualified:true,
    closing_reference:"google:"+googleDemo.google_key,next_action_at:demo.due_at};
  const info = sales.googleAppointment(event,googleDiscovery);
  assert.equal(info.status,"Demo prenotata");
  assert.equal(info.state,"held");
  assert.equal(callsWithBooking([qualified],[],[googleDemo,googleDiscovery]).size,0);
  assert.equal(callsWithBooking([qualified],[],[{...googleDemo,outcome:"excluded"}]).size,0);
  assert.equal(callsWithBooking([qualified],[],[{...googleDemo,revenue_type:"renewal"}]).size,0);
});

test("refresh settimanale, la stessa ora rimane visibile se la griglia si estende al mattino", () => {
  const grid = {scrollTop:370, scrollLeft:110};
  const refs = [{current:grid}, {current:undefined}];
  let index;
  const {default: Schedule} = fixture("CalendarSchedule.tsx", {
    react: {
      useRef: () => refs[index++],
      useEffect: () => {},
      useLayoutEffect: apply => apply(),
      useState: () => [new Date("2026-12-15T12:00:00+01:00")],
    },
    "./dates": fixture("dates.ts"),
    "./calendarLayout": fixture("calendarLayout.ts", {"./leadSearch":fixture("leadSearch.ts")}),
  });
  const render = events => {
    index = 0;
    Schedule({view:"week", days:[new Date("2026-12-15T12:00:00+01:00")], events});
  };
  render([]);
  render([]);
  assert.equal(grid.scrollTop, 370);
  render([{id:"early", at:"2026-12-15T06:00:00Z", endAt:"2026-12-15T06:30:00Z"}]);
  assert.equal(grid.scrollTop, 470);
  render([]);
  assert.deepEqual(grid, {scrollTop:370,scrollLeft:110});
});
