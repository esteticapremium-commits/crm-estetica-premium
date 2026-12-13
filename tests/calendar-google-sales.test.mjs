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
  assert.equal(display({...sale, outcome:"lost"}).state, "held");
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
  for (const value of ["Quando","30 minuti","Stato","Assegnato a","Venditore","Centro blu",lead.phone,lead.email,lead.notes,sale.note,event.hangoutLink,"anna@example.test"]) assert.ok(external.includes(value),value);
  assert.ok(!external.includes("<small>+39 333 000 0001</small>"));
  const other = render(GoogleAppointmentFacts,{event:{...event,organizer:{displayName:"Responsabile"}},sale,lead:{...lead,phone:"3330000002"}});
  assert.ok(other.includes("Responsabile") && other.includes("<small>+39 333 000 0001</small>") && other.includes("3330000002"));
  const separate=render(GoogleAppointmentFacts,{event,sale:{...sale,lead_id:null}});
  assert.match(separate,/Nessun lead collegato/);
  assert.ok(!separate.includes(lead.email));
  assert.ok(separate.includes("<small>+39 333 000 0001</small>"));
});
