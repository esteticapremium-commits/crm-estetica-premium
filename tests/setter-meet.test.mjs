import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function compile(path) {
  return ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
}
const code = compile("supabase/functions/setter-calendar-booking/index.ts");
const client_id = "fae0d66c-0e93-4e5e-b6f1-82ad0c47674c";
const owner = "cc9de596-9011-4d70-b3f5-4c5e49f6cec3";
const lead_id = "00000000-0000-0000-0000-000000000001";
const task = "00000000-0000-0000-0000-000000000002";
const id = task.replaceAll("-", "");
const start = "2031-07-12T08:30:00Z";
const meet = "https://meet.google.com/abc-defg-hij";
const payload = { action: "meet", contactId: lead_id, start, eventId: "ignored", setterId: "other" };

function fixture(changes = {}, event = {}, access = "RESTRICTED", write = "RESTRICTED", caller = "operator") {
  let serve;
  const calls = [];
  const tables = {
    profiles: { id: "operator", role: "setter", client_id },
    setting_pipeline_picks: { lead_id, client_id, owner_id: owner },
    leads: { id: lead_id, client_id, pipeline_id: "active" },
    setter_assignments: { lead_id, client_id, setter_id: "operator", seller_id: owner, state: "booked", discovery_task_id: task },
    sales_tasks: { id: task, lead_id, client_id, setter_id: "operator", due_at: start, duration_minutes: 30,
      google_event_id: id, appointment_type: "discovery", appointment_status: "scheduled", completed_at: null },
    google_calendar_connections: { user_id: owner, refresh_token: "fixture" },
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: caller } } }) },
    from(name) {
      const row = { ...tables[name], ...changes[name] };
      let ok = true;
      return {
        select() { return this; },
        eq(key, value) { ok &&= row[key] === value; return this; },
        neq(key, value) { ok &&= row[key] !== value; return this; },
        maybeSingle: async () => ({ data: ok ? row : null }),
      };
    },
  };
  const fetch = async (url, init) => {
    calls.push([url,init.method || "GET",init.body]);
    if (url.startsWith("https://meet.googleapis.com/")) {
      const mode = init.method === "PATCH" ? write : access;
      if (mode === "denied") return new Response(null, {status:403});
      return Response.json({ name: "spaces/qa_01", meetingUri: meet,
        config: { accessType: mode, moderation: mode === "RESTRICTED" ? "ON" : "OFF" } });
    }
    if (url.endsWith("/token")) return Response.json({ access_token: "fixture" });
    return Response.json({
      id, status: "confirmed", organizer: { email: "ettoreandrosoni@estetica-premium.it" },
      extendedProperties: { shared: { epAppointmentId: id } }, summary: "Private", attendees: [{organizer:true,email:"ettoreandrosoni@estetica-premium.it"}],
      start: { dateTime: start }, end: { dateTime: "2031-07-12T09:00:00Z" }, hangoutLink: meet + "?authuser=1", ...event,
    });
  };
  vm.runInNewContext(code, { require: () => ({ createClient: () => client }), exports: {}, fetch, Response, URLSearchParams, AbortSignal,
    Deno: { serve: fn => { serve = fn; }, env: { get: () => "fixture" } } });
  return { calls, send: (body = payload) => serve(new Request("https://example.test", {
    method: "POST", headers: { authorization: "Bearer fixture" }, body: JSON.stringify(body),
  })) };
}

test("solo il Meet della discovery assegnata, senza dati Google o inviti", async () => {
  const f = fixture();
  const response = await f.send();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { meetUrl: meet });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[1][1], "GET");
  assert.ok(f.calls[1][0].split("?")[0].endsWith("/events/" + id));
  assert.equal(f.calls[2][0], "https://meet.googleapis.com/v2/spaces/abc-defg-hij");
  assert.equal(f.calls[2][1], "GET");
});

test("prima di Google blocca lead non assegnati, altri ruoli, archiviati, eventi estranei, annullati o già svolti", async () => {
  for (const changes of [
    { profiles: { role: "admin" } }, { profiles: { client_id: "other" } },
    { setter_assignments: { setter_id: "other" } }, { setter_assignments: { seller_id: "other" } },
    { setting_pipeline_picks: { owner_id: "other" } }, { leads: { pipeline_id: "c5038ac8-5431-47a2-920b-9271dd06593e" } },
    ...[{ setter_id: "other" }, { lead_id: "other" }, { appointment_type: "demo" }, { appointment_status: "cancelled" },
      { completed_at: start }, { appointment_status: "no_show" }, { due_at: "2031-07-13T08:30:00Z" },
      { google_event_id: "other" }].map(sales_tasks => ({ sales_tasks })),
  ]) {
    const f = fixture(changes);
    assert.ok(!(await (await f.send()).json()).meetUrl);
    assert.deepEqual(f.calls, []);
  }
});

test("nessun link per appuntamento Google diverso o cancellato, Meet non valido o in preparazione", async () => {
  for (const event of [{ status: "cancelled" }, { id: "other" }, { extendedProperties: {} }, { organizer: {} },
    { start: { dateTime: "2031-07-12T10:00:00Z" } }, { hangoutLink: "https://meet.google.com.example.org/abc-defg-hij" }]) {
    assert.ok(!(await (await fixture({}, event).send()).json()).meetUrl);
  }
  const pending = fixture({}, { conferenceData: { createRequest: { status: { statusCode: "pending" } } } });
  assert.deepEqual(await (await pending.send()).json(), { meetUrl: null, pending: true });
  const video = fixture({}, { hangoutLink: null, conferenceData: { entryPoints: [{ entryPointType: "video", uri: meet }] } });
  assert.deepEqual(await (await video.send()).json(), { meetUrl: meet });
});

test("agenda in ordine cronologico, senza richiami o disdette, copia solo per discovery attive", () => {
  const api = {};
  vm.runInNewContext(compile("src/settingDiscovery.ts"), { exports: api });
  const lead = { state: "booked", discovery_at: start, discovery_status: "scheduled" };
  const previous = { ...lead, discovery_at: "2020-07-12T08:30:00Z", discovery_status: "held" };
  const rows = api.bookedDiscoveries([lead, previous, { ...lead, state: "follow_up" },
    { ...lead, discovery_status: "cancelled" }, { ...lead, discovery_at: null }]);
  assert.deepEqual(rows, [previous, lead]);
  assert.ok(api.canCopyMeet(lead, Date.parse(start)));
  assert.ok(!api.canCopyMeet(previous, Date.parse(start)));
  assert.ok(!api.canCopyMeet(lead, Date.parse(start) + 1800000));
});

test("imposta accesso limitato e gestione host, senza modificare altre opzioni", async () => {
  const f = fixture({}, {}, "OPEN");
  assert.deepEqual(await (await f.send()).json(), { meetUrl: meet });
  const [url, method, body] = f.calls[3];
  assert.equal(method, "PATCH");
  assert.equal(url, "https://meet.googleapis.com/v2/spaces/qa_01?updateMask=config.accessType,config.moderation");
  assert.deepEqual(JSON.parse(body), { config: { accessType: "RESTRICTED", moderation: "ON" } });
});

test("non comunica il link se Google non conferma la protezione o ci sono invitati diretti", async () => {
  for (const f of [fixture({}, {}, "denied"), fixture({}, {}, "OPEN", "denied"),
    fixture({}, {}, "TRUSTED", "OPEN"), fixture({}, { attendeesOmitted: true }),
    fixture({}, { attendees: [{ email: "guest@example.org" }] })]) {
    const response = await f.send();
    assert.equal(response.status, 409);
    assert.ok(!(await response.text()).includes(meet));
  }
});

test("il titolare verifica la protezione senza ottenere dati dell’operatrice, gli altri non possono impersonarla", async () => {
  const setterId = "00000000-0000-0000-0000-000000000003";
  const data = { profiles: { id: setterId }, setter_assignments: { setter_id: setterId }, sales_tasks: { setter_id: setterId } };
  const request = { ...payload, action: "verifyMeet", setterId };
  const f = fixture(data, {}, "RESTRICTED", "RESTRICTED", owner);
  assert.deepEqual(await (await f.send(request)).json(), { protected: true });
  const denied = fixture(data);
  assert.equal((await denied.send(request)).status, 400);
  assert.deepEqual(denied.calls, []);
});
