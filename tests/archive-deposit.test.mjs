import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function load(name, deps = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync("src/" + name + ".ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText, {exports, require: key => deps[key], Date});
  return exports;
}
const {matchDeposit, transferDeposit} = load("depositTransfer", {
  "./async": {withTimeout: async request => request}, "./dates": load("dates")
});
const lead = {id:"new",client_id:"client",pipeline_id:"current",name:"Test",email:"a@example.com",value:500};
const row = {id:"pay",client_id:"client",lead_id:"old",status:"collected",revenue_type:"new",
  occurred_at:"2026-09-02T14:37:00.000Z",amount:500,note:"Cauzione storica"};

test("archivio escluso prima del limite di ricerca solo per chi lo ha nascosto", () => {
  const {excludeArchived} = load("pipelineVisibility", {react:{createContext:()=>null}});
  const filters = [];
  const query = {or(value) {filters.push(value);return this}};
  assert.equal(excludeArchived(query, null), query);
  assert.deepEqual(filters, []);
  excludeArchived(query, "archive");
  assert.deepEqual(filters, ["pipeline_id.is.null,pipeline_id.neq.archive"]);
});

test("solo una cauzione univoca, senza pagamenti sulla nuova scheda", () => {
  assert.equal(matchDeposit("old", lead, [row]),row);
  for (const patch of [{note:"Saldo"},{amount:100},{client_id:"other"},{lead_id:"new"},
    {status:"cancelled"},{sale_appointment_id:"demo"},{revenue_type:"renewal"}]) {
    assert.equal(matchDeposit("old", lead, [{...row,...patch}]),null);
  }
  assert.equal(matchDeposit("old", lead, [row,{...row,lead_id:"new"}]),null);
  assert.equal(matchDeposit("old", lead, [row,row]),null);
});

test("la cauzione cambia scheda e mese una volta sola preservando il riferimento originale", async () => {
  const payment = {...row};
  const writes = [];
  const db = {from(table) {
    return {
      select(){return this},eq(){return this},is(){return this},
      limit(){return {data:[{id:"old"}]}},in(){return {data:[payment]}},
      update(patch){assert.equal(table,"sales_revenue_events");writes.push(patch);Object.assign(payment, patch);return this},
      single(){return {data:{id:payment.id}}}
    }
  }};
  await transferDeposit(db,"archive",lead,row,"Titolare");
  assert.equal(payment.lead_id,lead.id);
  assert.equal(payment.pipeline_id,"current");
  assert.equal(payment.amount,500);
  assert.match(payment.note,/02\/09\/2026 16:37/);
  assert.match(payment.note,/Cauzione storica/);
  assert.notEqual(payment.occurred_at,row.occurred_at);
  await assert.rejects(transferDeposit(db,"archive",lead,row,"Titolare"),/Abbinamento cambiato/);
  assert.equal(writes.length,1);
});
