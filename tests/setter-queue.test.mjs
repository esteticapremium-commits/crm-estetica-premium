import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(path, dependencies = {}) {
  const exports = {};
  const js = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(js, { exports, require: name => dependencies[name] });
  return exports;
}

const { matchesSetterQueue, setterWorkQueue, summarizeSetterQueue } = load("src/setterQueue.ts", {
  "./dates": load("src/dates.ts"),
});
const today = "2026-11-19";
const now = Date.parse("2026-11-19T09:00:00Z");
const lead = (state, fields = {}) => ({ state, callback_at: null, discovery_at: null, discovery_status: null, ...fields });

test("i richiami di oggi usano il fuso italiano e gli scaduti coincidono con il filtro della pipeline", () => {
  const queue = [
    lead("new"),
    lead("follow_up", { callback_at: "2026-11-18T23:30:00Z" }),
    lead("follow_up", { callback_at: "2026-11-19T11:00:00Z" }),
    lead("follow_up", { callback_at: "2026-11-18T19:00:00Z" }),
    lead("not_interested", { callback_at: "2026-11-19T08:00:00Z" }),
  ];
  const summary = summarizeSetterQueue(queue, today, now);
  assert.equal(summary.stages.follow_up, 3);
  assert.equal(summary.todayCallbacks, 2);
  assert.equal(summary.overdue, 2);
  assert.equal(queue.filter(item => matchesSetterQueue(item, "overdue", today, now)).length, summary.overdue);
});

test("la prossima discovery include solo appuntamenti futuri ancora attivi", () => {
  const queue = [
    lead("booked", { discovery_at: "2026-11-19T08:00:00Z", discovery_status: "held" }),
    lead("booked", { discovery_at: "2026-11-19T10:00:00Z", discovery_status: "no_show" }),
    lead("booked", { discovery_at: "2026-11-19T11:00:00Z", discovery_status: "scheduled" }),
    lead("booked", { discovery_at: "2026-11-19T10:30:00Z", discovery_status: "rescheduled" }),
  ];
  const summary = summarizeSetterQueue(queue, today, now);
  assert.equal(summary.stages.booked, 4);
  assert.equal(summary.nextDiscovery, "2026-11-19T10:30:00Z");
});

test("Da fare adesso mostra prima i nuovi, poi i richiami di oggi e gli scaduti", () => {
  const newLead = lead("new");
  const morning = lead("follow_up", { callback_at: "2026-11-19T08:50:00Z" });
  const yesterday = lead("follow_up", { callback_at: "2026-11-18T20:00:00Z" });
  const afternoon = lead("follow_up", { callback_at: "2026-11-19T15:00:00Z" });
  const future = lead("follow_up", { callback_at: "2026-11-20T08:00:00Z" });
  const undated = lead("follow_up");
  const booked = lead("booked");
  const work = setterWorkQueue([newLead, morning, future, afternoon, yesterday, undated, booked], today, now);
  assert.equal(JSON.stringify(work.map(group => group.id)), JSON.stringify(["new", "today", "overdue"]));
  assert.equal(JSON.stringify(work.flatMap(group => group.leads)), JSON.stringify([newLead, afternoon, yesterday, morning]));
});

test("la pipeline setting conta solo i tentativi consecutivi, con precedenza alle prenotazioni e ai richiami", () => {
  const { settingColumn } = load("src/setterQueue.ts", { "./dates": load("src/dates.ts") });
  const calls = Array(4).fill({ outcome: "no_answer" });
  const row = lead("follow_up", { calls, last_outcome: "no_answer" });
  assert.equal(settingColumn(row), "last_attempts");
  assert.equal(settingColumn({ ...row, calls: calls.slice(1) }), "first_attempts");
  assert.equal(settingColumn({ ...row, calls: [calls[0], { outcome: "answered" }, ...calls] }), "first_attempts");
  assert.equal(settingColumn({ ...row, callback_at: "2026-12-23" }), "follow_up");
  for (const state of ["new", "not_interested", "booked"]) assert.equal(settingColumn({ ...row, state }), state);
});

const { settingMove, settingBoardColumns } = load("src/setterQueue.ts", { "./dates": load("src/dates.ts") });
test("Sposta e trascina condividono le stesse fasi e non prenotano direttamente una discovery", () => {
  const fresh = lead("new", {last_outcome:null});
  for (const stage of ["follow_up", "not_interested"]) {
    assert.equal(settingMove(fresh,stage).state,stage);
    assert.equal(settingMove(lead(stage),"new").state,"new");
  }
  assert.equal(settingMove(fresh, "new").kind, "blocked");
  assert.equal(settingMove(fresh, "booked").action, "book");
  assert.equal(settingMove(lead("not_interested"), "booked").kind, "blocked");
  for (const [stage] of settingBoardColumns) assert.equal(settingMove(lead("booked"),stage).kind,"blocked");
});
test("Spostare in NO ANSWER chiede conferma del tentativo e rispetta la sequenza", () => {
  const fresh = lead("new", {last_outcome:null});
  assert.equal(settingMove(fresh,"first_attempts").action,"no_answer");
  assert.equal(settingMove(fresh,"last_attempts").kind,"blocked");
  const missed = lead("follow_up",{last_outcome:"no_answer", calls:Array(3).fill({outcome:"no_answer"})});
  assert.equal(settingMove(missed,"last_attempts").action,"no_answer");
  assert.equal(settingMove(missed,"follow_up").action,"answered");
  assert.equal(settingMove(missed,"first_attempts").kind,"blocked");
  assert.equal(settingMove(missed,"new").state,"new");
});
