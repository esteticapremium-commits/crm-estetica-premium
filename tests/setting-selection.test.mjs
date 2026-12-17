import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const api = {};
vm.runInNewContext(ts.transpileModule(readFileSync("src/settingSelection.ts","utf8"), {
  compilerOptions:{ module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022 }
}).outputText,{ exports:api });

test("La scelta per colonna conserva le schede delle altre colonne e non le duplica",()=>{
  const chosen = new Set(["a","b"]);
  const extended = api.toggleGroup(chosen,["b","c"]);
  assert.deepEqual([...extended],["a","b","c"]);
  assert.deepEqual([...api.toggleGroup(extended,["b","c"])],["a"]);
  assert.deepEqual([...chosen],["a","b"]);
});

test("Sono selezionabili i primi contatti e richiami con numero",()=>{
  for(const name of ["setting"," Recall ","NO ANSWER","NO ANSWER 1-3","NO ANSWER 4-5"]) {
    assert.equal(api.eligibleForSetting({phone:"+39 333"}, name),true);
  }
  for(const name of ["DISCOVERY","DEMO","CLOSING","CLOSED","LOST",""]) {
    assert.equal(api.eligibleForSetting({phone:"333"}, name),false);
  }
  assert.equal(api.eligibleForSetting({phone:null},"SETTING"),false);
});

test("Discovery e demo future escludono una nuova chiamata di setting",()=>{
  const task = {appointment_type:"discovery",due_at:"2026-12-20T12:00Z",lead_id:"a"};
  assert.deepEqual([...api.bookedLeads([task,{...task,appointment_type:"demo",lead_id:"b"},
    {...task,lead_id:"c",appointment_status:"cancelled"},{...task,lead_id:"d",appointment_type:"setting"},
    {...task,lead_id:"e",due_at:"2026-12-09T12:00Z"}],Date.parse("2026-12-15T12:00Z"))],["a","b"]);
});

test("Bozza, lead disponibili e incarichi sono insiemi distinti",()=>{
  const entries = [undefined,{lead_id:"a",setter_id:null},{lead_id:"b",setter_id:"s"}];
  for (const [index,mode] of ["pick","draft","assigned"].entries()) {
    assert.deepEqual(entries.filter(entry=>api.inSettingView(mode,entry)),[entries[index]]);
  }
  assert.equal(api.settingLabel({...entries[2],state:"booked"}),"Discovery prenotata");
});

test("La bozza locale conserva solo gli ID e non abilita assegnazioni",()=>{
  const saved = JSON.stringify(api.updateDraft(null,"add",["a","b","a"]));
  assert.deepEqual([...api.updateDraft(saved,"read",[])],["a","b"]);
  assert.deepEqual([...api.updateDraft(saved,"remove",["a"])],["b"]);
  for(const operation of ["assign","withdraw"]) assert.throws(()=>api.updateDraft(saved,operation,["a"]));
  assert.throws(()=>api.updateDraft('[{"phone":"123"}]',"read",[]));
});

test("Il monitor del titolare mostra solo le assegnazioni della persona e della pipeline scelte", () => {
  const a = {lead_id:"lead-1", setter_id:"asmaa"};
  assert.equal(api.matchesOperatorAssignment("asmaa",a,a),true);
  assert.equal(api.matchesOperatorAssignment("asmaa",a,undefined),false);
  assert.equal(api.matchesOperatorAssignment("asmaa",a,{...a,setter_id:null}),false);
  assert.equal(api.matchesOperatorAssignment("asmaa",a,{...a,lead_id:"lead-2"}),false);
  assert.equal(api.matchesOperatorAssignment("asmaa",a,{...a,setter_id:"collega"}),false);
  assert.equal(api.matchesOperatorAssignment("collega",a,a),false);
});

test("Il titolare può ritirare dalla pipeline solo un incarico attuale senza discovery", () => {
  const entry = { lead_id:"centro", setter_id:"asmaa", state:"new" };
  const lead = { ...entry, discovery_at:null };
  for (const state of ["new", "follow_up", "not_interested"]) {
    assert.equal(api.canWithdrawSetting("asmaa", { ...lead, state }, entry), true);
  }
  assert.equal(api.canWithdrawSetting(undefined,lead,entry), false);
  assert.equal(api.canWithdrawSetting("asmaa",lead,undefined), false);
  for (const patch of [{setter_id:null}, {setter_id:"altra"}, {lead_id:"altro"}, {state:"booked"}]) {
    assert.equal(api.canWithdrawSetting("asmaa",lead,{ ...entry, ...patch }), false);
  }
  for (const patch of [{state:"booked"}, {discovery_at:"2026-12-18T14:00Z"}, {database_contact:true}, {setter_id:"altra"}]) {
    assert.equal(api.canWithdrawSetting("asmaa",{...lead,...patch},entry), false);
  }
});
