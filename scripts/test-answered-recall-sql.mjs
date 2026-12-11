import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db = new PGlite();
const uuid = number => `00000000-0000-0000-0000-${String(number).padStart(12, "0")}`;
const [client, pipeline, setting, recall, lost, lead, bookedLead, googleLead, otherLead] =
  Array.from({ length: 9 }, (_, index) => uuid(index + 1));

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$ select '${uuid(20)}'::uuid $$;
    create function public.my_full_name() returns text language sql as $$ select 'Ettore'::text $$;
    create table leads(id uuid primary key, client_id uuid, pipeline_id uuid, stage_id uuid,
      position int, name text, assigned_to text, lost_reason text, next_action_date date);
    create table stages(id uuid primary key, client_id uuid, pipeline_id uuid, name text, position int);
    create table sales_tasks(id uuid primary key, client_id uuid, lead_id uuid, title text, description text,
      due_at timestamptz, assigned_to text, created_by text, appointment_type text, appointment_status text, completed_at timestamptz);
    create table google_sales_appointments(client_id uuid, lead_id uuid, appointment_type text, outcome text);
    create table lead_activities(lead_id uuid, client_id uuid, pipeline_id uuid, activity_type text, event_type text,
      channel text, call_type text, outcome text, occurred_at timestamptz, note text, next_action_date date,
      created_by text, details jsonb, event_key text unique);
    grant usage on schema auth to authenticated;
    grant select on stages, google_sales_appointments to authenticated;
    grant select, update on leads to authenticated;
    grant select, insert on sales_tasks, lead_activities to authenticated;
    alter table leads enable row level security;
    create policy own_client on leads to authenticated using (client_id = '${client}');
    insert into stages values ('${setting}', '${client}', '${pipeline}', 'SETTING', 0),
      ('${recall}', '${client}', '${pipeline}', 'RECALL', 1), ('${lost}', '${client}', '${pipeline}', 'LOST', 2);
    insert into leads(id, client_id, pipeline_id, stage_id, position, name, assigned_to) values
      ('${lead}', '${client}', '${pipeline}', '${setting}', 0, 'Lead test', 'Ettore'),
      ('${bookedLead}', '${client}', '${pipeline}', '${setting}', 0, 'Discovery CRM', 'Ettore'),
      ('${googleLead}', '${client}', '${pipeline}', '${setting}', 0, 'Discovery Google', 'Ettore'),
      ('${otherLead}', '${uuid(21)}', '${pipeline}', '${setting}', 0, 'Altro account', 'Altro');
    insert into sales_tasks(id, client_id, lead_id, due_at, appointment_type, appointment_status)
      values ('${uuid(22)}', '${client}', '${bookedLead}', now() + interval '1 day', 'discovery', 'scheduled');
    insert into google_sales_appointments values ('${client}', '${googleLead}', 'discovery', 'pending');
  `);
  const migration = readFileSync("supabase/upgrade_lead_contact_dispositions.sql", "utf8");
  await db.exec(migration);
  await db.exec(migration);
  await db.exec("set role authenticated");
  const call = (id, request, at, outcome = "answered", expected = setting) =>
    db.query("select * from record_lead_contact_disposition($1,$2,$3,$4,'setting','Richiamare la titolare',$5)",
      [id, expected, request, outcome, at]);
  const due = new Date(Date.now() + 86400_000).toISOString();
  await assert.rejects(call(lead, uuid(30), null), /data e un orario futuri/);
  await assert.rejects(call(lead, uuid(30), "2000-01-01T10:00:00Z"), /data e un orario futuri/);
  await assert.rejects(call(lead, uuid(30), "infinity"), /data e un orario futuri/);
  await assert.rejects(call(bookedLead, uuid(30), due), /già una Discovery/);
  await assert.rejects(call(googleLead, uuid(30), due), /già una Discovery/);
  await assert.rejects(call(otherLead, uuid(30), due), /non accessibile/);
  await assert.rejects(call(lead, uuid(30), due, "answered", lost), /fase del lead è cambiata/);
  const result = await call(lead, uuid(30), due);
  assert.equal(result.rows[0].stage_id, recall);
  assert.equal((await call(lead, uuid(30), due)).rows[0].stage_id, recall);
  const { rows: [task] } = await db.query("select * from sales_tasks where lead_id = $1", [lead]);
  assert.equal(task.due_at.toISOString(), due);
  assert.equal(task.assigned_to, "Ettore");
  assert.equal(task.appointment_type, null);
  const { rows: activities } = await db.query("select outcome, event_type, details from lead_activities where lead_id = $1", [lead]);
  assert.deepEqual(activities, [{ event_type: "setting_call", outcome: "answered",
    details: { assigned_to: "Ettore", owner_at_event: "Ettore", contact_type: "setting" } }]);
  assert.equal((await call(bookedLead, uuid(31), null, "not_available_now")).rows[0].stage_id, recall);
  assert.equal((await call(googleLead, uuid(32), null, "not_interested")).rows[0].stage_id, lost);
  console.log("SQL OK: risposta, RECALL, orario, tentativi ripetuti e appuntamenti esistenti");
} finally {
  await db.close();
}
