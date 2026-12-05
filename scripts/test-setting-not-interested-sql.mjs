import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db = new PGlite();
const uuid = number => `00000000-0000-0000-0000-${String(number).padStart(12, "0")}`;
const [client, pipeline, noAnswer, lost, closing, lead, advancedLead, oldLead, otherLead, closed, closedLead] =
  Array.from({ length: 11 }, (_, index) => uuid(index + 1));

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create table public.stages(id uuid primary key, client_id uuid, pipeline_id uuid, name text, position int);
    create table public.leads(id uuid primary key, client_id uuid, pipeline_id uuid, stage_id uuid, position int,
      lost_reason text, next_action_date date);
    create table public.lead_activities(id uuid default gen_random_uuid(), lead_id uuid, client_id uuid,
      pipeline_id uuid, event_type text, call_type text, outcome text, details jsonb,
      created_at timestamptz not null default now(), occurred_at timestamptz, event_key text unique);
    alter table public.leads enable row level security;
    create policy own_company on public.leads to authenticated using (client_id='${client}');
    grant select, update on public.leads to authenticated;
    grant select on public.stages to authenticated;
    grant select, insert, update on public.lead_activities to authenticated;
    insert into stages values ('${noAnswer}','${client}','${pipeline}','NO ANSWER 1-3',1),
      ('${lost}','${client}','${pipeline}','LOST',2), ('${closing}','${client}','${pipeline}','CLOSING',3),
      ('${closed}','${client}','${pipeline}','CLOSED',4);
    insert into leads values
      ('${lead}','${client}','${pipeline}','${noAnswer}',5,null,current_date),
      ('${advancedLead}','${client}','${pipeline}','${closing}',0,null,current_date),
      ('${oldLead}','${client}','${pipeline}','${noAnswer}',0,null,current_date),
      ('${closedLead}','${client}','${pipeline}','${closed}',0,null,null),
      ('${otherLead}','${uuid(30)}','${pipeline}','${noAnswer}',0,null,current_date);
  `);
  const migration = readFileSync("supabase/upgrade_setting_not_interested_pipeline.sql", "utf8");
  await db.exec(migration);
  await db.exec(migration);
  await db.exec("set role authenticated");

  const record = (id, task, outcome, age, key = `appointment:${task}:outcome`, clientId = client) => db.query(`
    insert into lead_activities (lead_id, client_id, pipeline_id, event_type, call_type, outcome, details, occurred_at, event_key)
    values($1,$2,$3,'setting_call','outbound',$4,jsonb_build_object('task_id',$5::text),now()-$6::interval,$7)
    on conflict(event_key) do update set outcome=excluded.outcome`, [id, clientId, pipeline, outcome, task, age, key]);
  const snapshot = async id => (await db.query("select stage_id, position, lost_reason, next_action_date from leads where id=$1", [id])).rows[0];

  await record(lead, uuid(21), "no_answer", "2 days");
  assert.equal((await snapshot(lead)).stage_id, noAnswer);
  await record(lead, uuid(21), "not_interested", "2 days");
  assert.deepEqual(await snapshot(lead), { stage_id: lost, position: -1, lost_reason: "Non interessato più", next_action_date: null });
  await record(lead, uuid(21), "not_interested", "2 days");
  assert.equal((await snapshot(lead)).position, -1);
  assert.equal((await db.query("select count(*)::int as n from lead_activities where lead_id=$1", [lead])).rows[0].n, 1);

  await record(oldLead, uuid(22), "answered", "1 day");
  await record(oldLead, uuid(23), "not_interested", "2 days");
  await record(closedLead, uuid(24), "not_interested", "1 day");
  await record(advancedLead, uuid(25), "not_interested", "1 day");
  await record(oldLead, uuid(26), "not_interested", "6 hours", "contact-disposition:manual");
  await record(otherLead, uuid(27), "not_interested", "1 day", undefined, uuid(30));
  assert.equal((await snapshot(oldLead)).stage_id, noAnswer);
  assert.equal((await snapshot(closedLead)).stage_id, closed);
  assert.equal((await snapshot(advancedLead)).stage_id, lost);
  await db.exec("reset role");
  assert.equal((await snapshot(otherLead)).stage_id, noAnswer);
  console.log("SQL OK: LOST, correzioni, retry, storico, clienti acquisiti e RLS");
} finally {
  await db.close();
}
