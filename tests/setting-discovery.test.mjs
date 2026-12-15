import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const api = {};
vm.runInNewContext(ts.transpileModule(readFileSync("src/settingDiscovery.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, { exports: api });

test("Le date rapide passano correttamente al mese e all'anno successivi", () => {
  assert.deepEqual(Array.from(api.quickDays("2026-12-31"), x=>x.date), ["2026-12-31","2027-01-01","2027-01-02"]);
});

test("La discovery usa l'ora di Roma anche sui telefoni con fuso diverso", () => {
  assert.equal(api.romeAppointmentTime("2026-12-16T10:30"), Date.parse("2026-12-16T09:30Z"));
  assert.equal(api.romeAppointmentTime("2026-07-14T10:30"), Date.parse("2026-07-14T08:30Z"));
  for (const invalid of ["","2026-12-16T","2026-03-29T02:15","2026-02-31T12:15"]) {
    assert.ok(Number.isNaN(api.romeAppointmentTime(invalid)));
  }
});

test("Conferma solo l'orario verificato, libero e futuro di un lead lavorabile", () => {
  const time = "2026-12-16T10:30", now = Date.parse("2026-12-15T12:00Z");
  const free = { time, status:"free" };
  for (const state of ["new","follow_up"]) {
    assert.ok(api.canConfirmDiscovery(state,time,free,now));
    for (const slot of [undefined, {...free,time:"2026-12-16T10:00"}, ...["occupied","checking","error"].map(status=>({time,status}))]) {
      assert.equal(api.canConfirmDiscovery(state,time,slot,now),false);
    }
    assert.equal(api.canConfirmDiscovery(state,time,free,Date.parse("2026-12-16T09:30Z")),false);
  }
  for (const state of ["booked","not_interested"]) {
    assert.equal(api.canConfirmDiscovery(state,time,free,now),false);
  }
});
