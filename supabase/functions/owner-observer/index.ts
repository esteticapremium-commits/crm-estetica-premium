// Independent read-only endpoint. Never exchange an observer key for an Auth session.
const OWNER = "cc9de596-9011-4d70-b3f5-4c5e49f6cec3";
const CLIENT = "fae0d66c-0e93-4e5e-b6f1-82ad0c47674c";
const PIPELINE = "f8cd3213-dd94-4b45-b02f-3b5316aaa8e7";
const ORIGIN = "https://crm-estetica-premium.vercel.app";
const ZONE = "Europe/Rome";
const DAY = 86400000;

function reply(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Methods": "OPTIONS, POST",
      "Access-Control-Allow-Headers": "content-type, authorization, apikey",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// All queries, including the owner and pipeline, are fixed on the server.
async function rows<T>(
  table: string,
  select: string,
  filters: Record<string, string>,
  paginate = false,
): Promise<T[]> {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const url = new URL("/rest/v1/" + table, Deno.env.get("SUPABASE_URL")!);
  url.search = new URLSearchParams({ select, ...filters }).toString();
  const result: T[] = [];
  for (let page = 0; page < 100; page++) {
    url.searchParams.set("limit", "500");
    url.searchParams.set("offset", String(page * 500));
    const r = await fetch(url, {
      headers: { apikey: key, Authorization: "Bearer " + key },
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) throw Error("Database non disponibile");
    const part: T[] = await r.json();
    result.push(...part);
    if (!paginate || part.length < 500) return result;
  }
  throw Error("Risultati incompleti");
}

// Scope this extra permission to the existing observer, including after future invitations.
const NOTES_OBSERVER = "ae27b04e4c7b54c7f8190a7b69f155db1f90fd55900e8b5a38a09ae8045b52bc";
async function digestOf(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}

async function authorized(email: string, password: string) {
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+$/.test(email) || email.length > 254 || !/^[A-Za-z0-9_-]{32}$/.test(password)) {
    return false;
  }
  const digest = await digestOf(password);
  const [grant] = await rows<{ key_digest: string }>("owner_observers", "key_digest", {
    owner_id: "eq." + OWNER,
    client_id: "eq." + CLIENT,
    pipeline_id: "eq." + PIPELINE,
    email: "eq." + email,
    revoked_at: "is.null",
  });
  let mismatch = 0;
  for (let i = 0; i < 64; i++) {
    mismatch |= digest.charCodeAt(i) ^ (grant?.key_digest || "0".repeat(64)).charCodeAt(i);
  }
  if (!grant || mismatch) return false;
  const [owner] = await rows("profiles", "id", { id: "eq." + OWNER, role: "eq.admin" });
  return !!owner;
}

const scope = { client_id: "eq." + CLIENT, pipeline_id: "eq." + PIPELINE };
async function board(allowDetails: boolean) {
  const [stages, leads] = await Promise.all([
    rows("stages", "id,name,color", { ...scope, order: "position,id" }, true),
    rows<{id?: string}>("leads", (allowDetails ? "id," : "") + "stage_id,name,source,next_action_date,created_at", {
      ...scope,
      order: "position,created_at.desc,id",
    }, true),
  ]);
  return { stages, leads: leads.map(({ id, ...summary }) => ({ ...summary, leadRef: allowDetails ? id : undefined })) };
}

type Slot = { title: string; at: string; endAt: string; allDay: boolean; type?: string; state?: string; badge?: string; detail?: string };
type GoogleItem = {
  id: string;
  summary?: string;
  iCalUID?: string;
  originalStartTime?: { dateTime?: string; date?: string };
  visibility?: string;
  status?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
};
type Task = {
  id: string;
  title: string;
  due_at: string;
  duration_minutes: number | null;
  appointment_type: string | null;
  confirmation_for: string | null;
  appointment_status: string | null;
  appointment_outcome: string | null;
  completed_at: string | null;
  google_event_id: string | null;
  lead_id: string | null;
  leads: { pipeline_id: string } | null;
};
type Sale = Pick<Task, "id" | "appointment_type" | "lead_id" | "leads"> & {
  google_key: string;
  google_event_id: string;
  starts_at: string;
  outcome: string;
  early_no_show: boolean;
};

// Project only predefined labels. Do not copy records or infer attendance from elapsed time.
function labels(type: string | null, outcome: string | null, status: string | null, at: string, endAt: string) {
  const name = new Map([
    ["setting", "Setting"], ["discovery", "Discovery"], ["demo", "Demo"],
    ["confirmation", "Conferma"], ["follow_up", "Follow-up"],
  ]).get(type || "");
  if (!name) return { type: "Promemoria" };
  const show = (badge: string, state?: string, detail?: string) => ({ type: name, badge, state, detail });
  if (status === "cancelled") return show("Disdetta", "cancelled");
  if (status === "no_show" || outcome === "no_answer" || outcome === "no_show") {
    return show(type === "setting" ? "Non risponde" : "No-show", "absent");
  }
  if (outcome === "rescheduled") return show("Riprogrammata", "moved");
  switch (outcome) {
    case "won": return show("Svolta", "won", "Vendita conclusa");
    case "lost": return show("Svolta", "negative", "Offerta rifiutata");
    case "not_interested": return show("Svolta", "negative", "Non interessato");
    case "qualified": return show("Svolta", "held", "In target");
    case "not_qualified": return show("Svolta", "negative", "Fuori target");
    case "closing_booked": return show("Svolta", "held", "Demo prenotata");
    case "follow_up": return show("Svolta", "held", "Da ricontattare");
    case "answered": return show("Svolta", "held", "Ha risposto");
    case "held": return show("Svolta", "held");
  }
  if (status === "held") return show("Svolta", "held");
  const now = Date.now();
  if (Date.parse(at) > now) return status === "rescheduled" ? show("Riprogrammata", "moved") : show("Prenotata");
  return Date.parse(endAt) > now ? show("In corso") : show("Senza esito");
}

type InternalSlot = Slot & { linked?: { source: string; id: string; lead: string } };
function calendarEntries(tasks: Task[], items: GoogleItem[], sales: Sale[]): InternalSlot[] {
  const byKey = new Map(sales.map(s => [s.google_key, s]));
  const byId = new Map(sales.map(s => [s.google_event_id, s]));
  const external = new Map(items.map((item) => [item.id, item]));
  const slots: InternalSlot[] = [];
  for (const task of tasks) {
    const event = task.google_event_id && external.get(task.google_event_id);
    if (task.google_event_id) external.delete(task.google_event_id);
    if (task.lead_id && task.leads?.pipeline_id !== PIPELINE) continue;
    if (event && ["private", "confidential"].includes(event.visibility || "")) {
      slots.push({
        title: "Occupato",
        at: task.due_at,
        endAt: new Date(Date.parse(task.due_at) + (task.duration_minutes || 30) * 60000).toISOString(),
        allDay: false,
      });
      continue;
    }
    const type = task.confirmation_for ? "confirmation" : task.appointment_type;
    const disdetta = task.appointment_outcome === "no_show" && (type === "setting" || type === "discovery");
    const status = disdetta ? "cancelled" : task.appointment_status || (task.completed_at ? "held" : null);
    const endAt = new Date(Date.parse(task.due_at) + (task.duration_minutes || 30) * 60000).toISOString();
    slots.push({
      // If Google cannot confirm visibility, do not disclose the linked notes.
      linked: task.lead_id && (!task.google_event_id || (event && event.status !== "cancelled" &&
          Date.parse(event.start?.dateTime || "") === Date.parse(task.due_at)))
        ? { source: "crm", id: task.id, lead: task.lead_id } : undefined,
      title: task.title,
      at: task.due_at,
      endAt,
      allDay: false,
      ...labels(type, task.appointment_outcome, status, task.due_at, endAt),
    });
  }
  for (const item of external.values()) {
    const at = item.start?.dateTime || item.start?.date;
    const endAt = item.end?.dateTime || item.end?.date;
    if (!at || !endAt || item.status === "cancelled" || !(Date.parse(endAt) > Date.parse(at))) continue;
    const hidden = ["private", "confidential"].includes(item.visibility || "");
    const title = hidden ? "Occupato" : item.summary?.trim() || "Impegno";
    if (!hidden && slots.some((s) => s.title === title && Date.parse(s.at) === Date.parse(at))) continue;
    const occurrence = item.originalStartTime?.dateTime || item.originalStartTime?.date || "";
    const sale = byKey.get((item.iCalUID || item.id) + "|" + occurrence) || byId.get(item.id);
    const visible = !hidden && sale && sale.outcome !== "excluded" &&
      (!sale.lead_id || sale.leads?.pipeline_id === PIPELINE) && Date.parse(sale.starts_at) === Date.parse(at);
    const status = sale?.outcome === "no_show" && sale.early_no_show ? "cancelled" : null;
    slots.push({
      linked: visible && sale.lead_id ? { source: "google", id: sale.id, lead: sale.lead_id } : undefined,
      title, at, endAt, allDay: !!item.start?.date,
      ...(visible ? labels(sale.appointment_type, sale.outcome, status, at, endAt) : {}),
    });
  }
  return slots.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

async function google(from: string, to: string): Promise<GoogleItem[]> {
  const [account] = await rows<{ refresh_token: string }>("google_calendar_connections", "refresh_token", {
    user_id: "eq." + OWNER,
  });
  if (!account?.refresh_token) throw Error("Calendario non collegato");
  const token = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    signal: AbortSignal.timeout(6000),
    redirect: "error",
    body: new URLSearchParams({
      client_id: Deno.env.get("GOOGLE_CALENDAR_CLIENT_ID")!,
      client_secret: Deno.env.get("GOOGLE_CALENDAR_CLIENT_SECRET")!,
      refresh_token: account.refresh_token,
      grant_type: "refresh_token",
    }),
  });
  if (!token.ok) throw Error("Google non disponibile");
  const { access_token } = await token.json();
  const query = new URLSearchParams({
    timeMin: from,
    timeMax: to,
    timeZone: ZONE,
    singleEvents: "true",
    showDeleted: "false",
    maxResults: "250",
    fields: "nextPageToken,items(id,iCalUID,originalStartTime(date,dateTime),summary,visibility,status,start(date,dateTime),end(date,dateTime))",
  });
  const all: GoogleItem[] = [];
  for (let i = 0; i < 8; i++) {
    const response = await fetch(
      "https://www.googleapis.com/calendar/v3/calendars/ettoreandrosoni%40estetica-premium.it/events?" + query,
      {
        headers: { Authorization: "Bearer " + access_token },
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      },
    );
    if (!response.ok) throw Error("Google non disponibile");
    const page = await response.json();
    all.push(...page.items || []);
    if (!page.nextPageToken) return all;
    query.set("pageToken", page.nextPageToken);
  }
  throw Error("Calendario incompleto");
}

function midnight(day: string) {
  const utc = Date.parse(day + "T00:00:00Z");
  const hour = Number(
    new Intl.DateTimeFormat("it-IT", { hour: "2-digit", hourCycle: "h23", timeZone: ZONE }).format(utc),
  );
  return new Date(utc - hour * 3600000).toISOString();
}
// Same multiline boundaries as src/leadNotes.ts. Strip Instantly replies before returning any data.
const NOTE_SEPARATOR = "\n\n---\n\n";
const noteDate = String.raw`\d{2}/\d{2}/\d{4}[ \t]+\d{2}:\d{2}`;
const noteDash = String.raw`[ \t]+—[ \t]+`;
const datedNote = new RegExp(`^(${noteDate})${noteDash}`);
const emailLabel = "(?:Risposta|Anteprima) Instantly\\b";
const emailNote = new RegExp(`^(?:${noteDate}${noteDash})?${emailLabel}`, "i");
const noteBoundary = new RegExp(`\\n{2,}(?:---\\n{2,})?(?=${noteDate}${noteDash})|\\n\\n---\\n\\n(?=${emailLabel})`, "i");

function splitNoteHistory(history: string) {
  const text = history.replace(/\r\n?/g, "\n").trim();
  if (!text) return [];

  const entries = text.split(noteBoundary);
  if (entries.length === 1 && !text.includes(NOTE_SEPARATOR) && !emailNote.test(text) && datedNote.test(text) && !/— \[[^\]\n]+ · \d{2}\//.test(text)) {
    // Older quick notes used a single line above the previous, undated history.
    const firstBreak = text.indexOf("\n");
    if (firstBreak !== -1) return [text.slice(0, firstBreak), text.slice(firstBreak + 1).trim()].filter(Boolean);
  }
  return entries.flatMap(entry => emailNote.test(entry) ? [entry] : entry.split(NOTE_SEPARATOR)).map(entry => entry.trim()).filter(Boolean);
}

function sharedNotes(history: string | null) {
  return splitNoteHistory(history || "").filter(entry => !emailNote.test(entry));
}

const EVENT_LABELS: Record<string, string> = {
  outreach_sent: "Outreach inviato",
  outreach_reply: "Risposta outreach",
  follow_up: "Follow-up",
  contact_call: "Contatto telefonico",
  lead_qualification: "Qualifica lead",
  setting_call: "Setting",
  setting_booked: "Setting fissato",
  discovery_call: "Discovery",
  discovery_booked: "Discovery fissata",
  discovery_cancelled: "Discovery annullata",
  demo_booked: "Demo fissata",
  appointment_rescheduled: "Appuntamento spostato",
  appointment_correction: "Esito appuntamento corretto",
  demo_call: "Demo",
  proposal_sent: "Proposta inviata",
  sale_outcome: "Esito vendita",
  call: "Chiamata", meeting: "Appuntamento", whatsapp: "WhatsApp",
};

const OUTCOME_LABELS: Record<string, string> = {
  sent: "Inviato",
  positive: "Risposta positiva",
  neutral: "Risposta neutra",
  negative: "Risposta negativa",
  answered: "Risposto",
  not_interested: "Non interessato",
  not_available_now: "Non disponibile ora",
  not_in_target: "Non in target",
  no_answer: "Non risponde",
  qualified: "Svolta · in target",
  not_qualified: "Svolta · fuori target",
  held: "Svolta",
  no_show: "No-show",
  rescheduled: "Riprogrammata",
  won: "Chiuso vinto",
  lost: "Perso",
};

type Activity = {
  activity_type: string; event_type: string | null; outcome: string | null;
  occurred_at: string | null; created_at: string; scheduled_at: string | null;
  previous_at: string | null; new_at: string | null; contact_type: string | null;
  task_id: string | null; event_key: string | null; created_by: string | null;
};
type Movement = { from_stage_id: string | null; to_stage_id: string | null; changed_at: string; changed_by: string | null };
type ContractDates = { created_at: string; signed_at: string | null; revoked_at: string | null };
type HistoryItem = { at: string; title: string; detail?: string; actor?: string; before?: string; scheduled?: string };

function actor(name: string | null) {
  return name && !name.includes("@") && name.length < 80 ? name : undefined;
}
function timestamp(value: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;
}
function activityItem(row: Activity, leadId: string): HistoryItem {
  let type = row.event_type || row.activity_type;
  const quick = row.event_key?.startsWith("quick:" + leadId + ":discovery_call:no_answer:");
  if (type === "discovery_call" && !row.scheduled_at && !row.task_id &&
      (row.outcome === "answered" || (row.outcome === "no_answer" && quick))) type = "contact_call";
  if (type === "setting_call" && row.contact_type && row.contact_type !== "setting") type = "contact_call";
  const moved = type === "appointment_rescheduled";
  const booked = ["discovery_booked", "demo_booked", "setting_booked"].includes(type);
  let detail = row.outcome && Object.hasOwn(OUTCOME_LABELS, row.outcome) ? OUTCOME_LABELS[row.outcome] : undefined;
  if (type === "discovery_call" && row.outcome === "no_answer") detail = "No-show";
  if (["setting_call","discovery_call"].includes(type) && row.outcome === "no_show") detail = "Disdetta";
  return {
    at: row.occurred_at || row.created_at, actor: actor(row.created_by),
    title: Object.hasOwn(EVENT_LABELS, type) ? EVENT_LABELS[type] : "Attività commerciale",
    detail: booked || moved ? undefined : detail,
    before: moved ? timestamp(row.previous_at) : undefined,
    scheduled: moved || booked ? timestamp((moved && row.new_at) || row.scheduled_at) : undefined,
  };
}

async function leadHistory(id: unknown) {
  if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return reply({}, 404);
  const match = { ...scope, id: "eq." + id };
  const [lead] = await rows<{ notes: string | null; created_at: string }>("leads", "notes,created_at", match);
  if (!lead) return reply({}, 404);
  const linked = { client_id: scope.client_id, lead_id: "eq." + id };
  const [moves, stages, activities, googleSales, contracts] = await Promise.all([
    rows<Movement>("lead_stage_events", "changed_at,from_stage_id,to_stage_id,changed_by",
      { ...linked, pipeline_id: scope.pipeline_id, order: "changed_at.desc,id" }, true),
    rows<{ id: string; name: string }>("stages", "id,name", { ...scope, order: "id" }, true),
    rows<Activity>("lead_activities",
      "activity_type,event_type,outcome,occurred_at,created_at,created_by,scheduled_at,event_key," +
      "task_id:details->>task_id,contact_type:details->>contact_type,previous_at:details->>previous_at,new_at:details->>new_at",
      { ...linked, or: "(pipeline_id.is.null,pipeline_id." + scope.pipeline_id + ")", order: "created_at.desc,id" }, true),
    rows<Pick<Sale, "starts_at" | "appointment_type" | "outcome" | "early_no_show">>(
      "google_sales_appointments", "starts_at,appointment_type,outcome,early_no_show",
      { ...linked, owner_id: "eq." + OWNER, outcome: "in.(won,follow_up,lost,no_show,rescheduled,closing_booked)",
        appointment_type: "in.(discovery,demo)", order: "starts_at.desc,id" }, true),
    rows<ContractDates>("contracts", "created_at,signed_at,revoked_at", { ...linked, order: "created_at.desc,id" }, true),
  ]);
  const names = new Map(stages.map(stage => [stage.id, stage.name]));
  const history: HistoryItem[] = [{ at: lead.created_at, title: "Lead creato" }];
  for (const move of moves) {
    const from = names.get(move.from_stage_id || "");
    const to = names.get(move.to_stage_id || "");
    if (from && to) history.push({ at: move.changed_at, title: "Cambio fase", detail: from + " → " + to, actor: actor(move.changed_by) });
    else if (to) history.push({ at: move.changed_at, title: "Ingresso in " + to, actor: actor(move.changed_by) });
    else history.push({ at: move.changed_at, title: "Cambio fase", actor: actor(move.changed_by) });
  }
  for (const row of activities) history.push(activityItem(row, id));
  for (const sale of googleSales) {
    const cancelled = sale.outcome === "no_show" && sale.early_no_show;
    const label: Pick<Slot, "type" | "badge" | "detail"> = labels(sale.appointment_type, sale.outcome, cancelled ? "cancelled" : null, sale.starts_at, sale.starts_at);
    history.push({ at: sale.starts_at, title: label.type + " · Google Calendar",
      detail: [label.badge, label.detail].filter(Boolean).join(" · ") });
  }
  for (const c of contracts) {
    history.push({ at: c.created_at, title: "Contratto preparato" });
    if (c.signed_at) history.push({ at: c.signed_at, title: "Contratto firmato" });
    if (c.revoked_at) history.push({ at: c.revoked_at, title: "Link del contratto revocato" });
  }
  if (!(await rows("leads", "id", match)).length) return reply({}, 404);
  history.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return reply({ notes: sharedNotes(lead.notes), history });
}

async function calendar(day: string, allowNotes: boolean, requested?: string) {
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))) return reply({}, 400);
  const from = midnight(day), to = midnight(new Date(Date.parse(day) + 7 * DAY).toISOString().slice(0, 10));
  const [tasks, items, sales] = await Promise.all([
    rows<Task>(
      "sales_tasks",
      "id,title,due_at,duration_minutes,appointment_type,appointment_status,appointment_outcome,confirmation_for,completed_at,google_event_id,lead_id,leads(pipeline_id)",
      {
        client_id: "eq." + CLIENT,
        and: "(due_at.gte." + from + ",due_at.lt." + to +
          ",or(appointment_status.is.null,appointment_status.neq.cancelled),or(appointment_type.not.is.null,confirmation_for.not.is.null,completed_at.is.null))",
        or: "(appointment_host.eq.Titolare,and(appointment_host.is.null,assigned_to.eq.Titolare))",
        order: "due_at,id",
      },
      true,
    ),
    google(from, to).catch(() => null),
    rows<Sale>(
      "google_sales_appointments",
      "id,google_key,google_event_id,starts_at,appointment_type,outcome,early_no_show,lead_id,leads(pipeline_id)",
      {
        client_id: "eq." + CLIENT,
        owner_id: "eq." + OWNER,
        and: "(starts_at.gte." + from + ",starts_at.lt." + to + ")",
        order: "starts_at,id",
      },
      true,
    ),
  ]);
  // Derive the lead only from a freshly validated, visible appointment. Never accept a lead ID from the caller.
  const entries = calendarEntries(tasks, items || [], sales);
  const events = await Promise.all(entries.map(async ({ linked, ...slot }) => {
    if (!allowNotes || !linked) return slot;
    const noteRef = await digestOf(JSON.stringify([linked.source, linked.id, linked.lead, slot.at]));
    return { ...slot, noteRef };
  }));
  if (requested === undefined) return reply({ events, googleAvailable: items !== null });
  const index = events.findIndex(slot => "noteRef" in slot && slot.noteRef === requested);
  const link = entries[index]?.linked;
  if (!allowNotes || !link) return reply({}, 404);
  const [lead] = await rows<{ notes: string | null }>("leads", "notes", { ...scope, id: "eq." + link.lead });
  if (!lead) return reply({}, 404);
  return reply({ notes: sharedNotes(lead.notes) });
}

export async function observe(req: Request) {
  if (req.method === "OPTIONS") return reply({});
  if (req.method !== "POST" || (req.headers.has("origin") && req.headers.get("origin") !== ORIGIN)) {
    return reply({}, 403);
  }
  try {
    const { email, password, view, day, noteRef, leadRef } = await req.json().catch(() => ({}));
    if (
      typeof email !== "string" || typeof password !== "string" ||
      !(await authorized(email.trim().toLowerCase(), password))
    ) return reply({}, 403);
    const allowNotes = await digestOf(email.trim().toLowerCase()) === NOTES_OBSERVER;
    if (view === "pipeline") return reply(await board(allowNotes));
    if (view === "lead_history" && allowNotes) return await leadHistory(leadRef);
    if ((view === "calendar" || view === "appointment_notes") && typeof day === "string") {
      if (view === "calendar") return await calendar(day, allowNotes);
      if (!allowNotes || typeof noteRef !== "string" || !/^[a-f0-9]{64}$/.test(noteRef)) return reply({}, 404);
      return await calendar(day, true, noteRef);
    }
    return reply({}, 400);
  } catch {
    return reply({ error: "Dati temporaneamente non disponibili" }, 503);
  }
}
Deno.serve(observe);
