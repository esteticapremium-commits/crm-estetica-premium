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

async function authorized(email: string, password: string) {
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+$/.test(email) || email.length > 254 || !/^[A-Za-z0-9_-]{32}$/.test(password)) {
    return false;
  }
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
  const digest = Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, "0")).join("");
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
async function board() {
  const [stages, leads] = await Promise.all([
    rows("stages", "id,name,color", { ...scope, order: "position,id" }, true),
    rows("leads", "stage_id,name,source,next_action_date,created_at", {
      ...scope,
      order: "position,created_at.desc,id",
    }, true),
  ]);
  return { stages, leads };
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
type Sale = Pick<Task, "appointment_type" | "lead_id" | "leads"> & {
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

function calendarEntries(tasks: Task[], items: GoogleItem[], sales: Sale[]): Slot[] {
  const byKey = new Map(sales.map(s => [s.google_key, s]));
  const byId = new Map(sales.map(s => [s.google_event_id, s]));
  const external = new Map(items.map((item) => [item.id, item]));
  const slots: Slot[] = [];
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
async function calendar(day: string) {
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))) return reply({}, 400);
  const from = midnight(day), to = midnight(new Date(Date.parse(day) + 7 * DAY).toISOString().slice(0, 10));
  const [tasks, items, sales] = await Promise.all([
    rows<Task>(
      "sales_tasks",
      "title,due_at,duration_minutes,appointment_type,appointment_status,appointment_outcome,confirmation_for,completed_at,google_event_id,lead_id,leads(pipeline_id)",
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
      "google_key,google_event_id,starts_at,appointment_type,outcome,early_no_show,lead_id,leads(pipeline_id)",
      {
        client_id: "eq." + CLIENT,
        owner_id: "eq." + OWNER,
        and: "(starts_at.gte." + from + ",starts_at.lt." + to + ")",
        order: "starts_at,id",
      },
      true,
    ),
  ]);
  return reply({ events: calendarEntries(tasks, items || [], sales), googleAvailable: items !== null });
}

export async function observe(req: Request) {
  if (req.method === "OPTIONS") return reply({});
  if (req.method !== "POST" || (req.headers.has("origin") && req.headers.get("origin") !== ORIGIN)) {
    return reply({}, 403);
  }
  try {
    const { email, password, view, day } = await req.json().catch(() => ({}));
    if (
      typeof email !== "string" || typeof password !== "string" ||
      !(await authorized(email.trim().toLowerCase(), password))
    ) return reply({}, 403);
    if (view === "pipeline") return reply(await board());
    if (view === "calendar" && typeof day === "string") return await calendar(day);
    return reply({}, 400);
  } catch {
    return reply({ error: "Dati temporaneamente non disponibili" }, 503);
  }
}
Deno.serve(observe);
