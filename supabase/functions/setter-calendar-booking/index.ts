import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CRM = "https://crm-estetica-premium.vercel.app";
const CALENDAR = "ettoreandrosoni@estetica-premium.it";
const EVENTS = `/calendars/${encodeURIComponent(CALENDAR)}/events`;
const TIME_ZONE = "Europe/Rome";
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const calendarError = "Impossibile verificare Google Calendar del titolare. Riprova tra poco.";
const uncertain = "Prenotazione in corso di verifica. Riprova sullo stesso orario.";
const occupied = "Questo orario è occupato. Scegli un altro orario.";

type Reservation = {
  owner_id?: string;
  request_id?: string;
  lease_until?: string;
  title?: string;
  busy?: boolean;
  booked?: boolean;
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json", "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": CRM, "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
    },
  });
}

function boundedFetch(url: string, init: RequestInit = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(7_000) });
}

async function accessToken(refreshToken: string) {
  const response = await boundedFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: Deno.env.get("GOOGLE_CALENDAR_CLIENT_ID") ?? "",
      client_secret: Deno.env.get("GOOGLE_CALENDAR_CLIENT_SECRET") ?? "",
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!response.ok) throw new Error(calendarError);
  const token = (await response.json()).access_token;
  if (typeof token !== "string" || !token) throw new Error(calendarError);
  return token;
}

function calendarFetch(token: string, path: string, method = "GET", body?: unknown) {
  return boundedFetch(`https://www.googleapis.com/calendar/v3${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function busyIntervals(token: string, start: string, end: string) {
  const response = await calendarFetch(token, "/freeBusy", "POST", {
    timeMin: start, timeMax: end, timeZone: TIME_ZONE, items: [{ id: CALENDAR }],
  });
  if (!response.ok) throw new Error(calendarError);
  const calendar = (await response.json()).calendars?.[CALENDAR];
  if (calendar?.errors?.length || !Array.isArray(calendar?.busy)) throw new Error(calendarError);
  return calendar.busy as Interval[];
}

type Interval = { start: string; end: string };
type Day = { owner_id: string; opens: string; closes: string; busy: Interval[] };
const duration = 30 * 60_000;

function freeStarts(day: Day, google: Interval[], now: number) {
  const first = Date.parse(day.opens);
  const close = Date.parse(day.closes);
  if (close - first !== 12 * 60 * 60_000) throw new Error(calendarError);
  const blocks = [...day.busy, ...google].map(range => {
    const start = Date.parse(range.start), end = Date.parse(range.end);
    if (!(end > start)) throw new Error(calendarError);
    return { start, end };
  });
  const result: string[] = [];
  for (let at = first; at + duration <= close; at += 15 * 60_000) {
    if (at <= now || blocks.some(b => b.start < at + duration && b.end > at)) continue;
    // The local UTC offset is constant between 08:00 and 20:00 in Rome.
    const minutes = 480 + (at - first) / 60_000;
    result.push(String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0"));
  }
  return result;
}

async function isAvailable(token: string, start: string, end: string) {
  return (await busyIntervals(token, start, end)).length === 0;
}

function matchesBooking(event: any, id: string, start: string, end: string) {
  return event?.id === id && event.status !== "cancelled" &&
    event.extendedProperties?.shared?.epAppointmentId === id &&
    event.organizer?.email?.toLowerCase() === CALENDAR &&
    Date.parse(event.start?.dateTime) === Date.parse(start) &&
    Date.parse(event.end?.dateTime) === Date.parse(end);
}

const OWNER_ID = "cc9de596-9011-4d70-b3f5-4c5e49f6cec3";
const CLIENT_ID = "fae0d66c-0e93-4e5e-b6f1-82ad0c47674c";

function meetLink(event: { hangoutLink?: string; conferenceData?: {
  entryPoints?: { entryPointType?: string; uri?: string }[];
} }) {
  const video = event.conferenceData?.entryPoints?.find(point => point.entryPointType === "video");
  for (const candidate of [event.hangoutLink, video?.uri]) {
    const link = typeof candidate === "string" && candidate.match(/^(https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3})(?:[?#].*)?$/);
    if (link) return link[1];
  }
  return null;
}

type MeetingSpace = {
  name?: string; meetingUri?: string;
  config?: { accessType?: string; moderation?: string };
};

// RESTRICTED still lets Calendar invitees bypass knocking. These are link-only discoveries.
async function requireAdmission(token: string, link: string) {
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const root = "https://meet.googleapis.com/v2/";
  const read = await boundedFetch(root + "spaces/" + link.split("/").pop(), { headers });
  if (!read.ok) return false;
  const space: MeetingSpace = await read.json();
  if (space.meetingUri !== link || !space.name || !/^spaces\/[a-zA-Z0-9_-]+$/.test(space.name)) return false;
  const protectedSpace = (result: MeetingSpace) => result.name === space.name && result.meetingUri === link
    && result.config?.accessType === "RESTRICTED" && result.config?.moderation === "ON";
  if (protectedSpace(space)) return true;
  const changed = await boundedFetch(root + space.name + "?updateMask=config.accessType,config.moderation", {
    method: "PATCH", headers, body: JSON.stringify({ config: { accessType: "RESTRICTED", moderation: "ON" } }),
  });
  return changed.ok && protectedSpace(await changed.json());
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return reply({});
  if (request.method !== "POST") return reply({ error: "Metodo non consentito" }, 405);
  const signal = AbortSignal.timeout(20_000);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const auth = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false } });
    const jwt = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!jwt) return reply({ error: "Sessione CRM non valida" }, 401);
    const { data: { user }, error: authError } = await auth.auth.getUser(jwt);
    if (authError || !user) return reply({ error: "Sessione CRM non valida" }, 401);

    const payload = await request.json().catch(() => null);
    const booking = payload?.action === "book";
    const listing = payload?.action === "slots";
    const day = payload?.day;
    const startMs = typeof payload?.start === "string" ? Date.parse(payload.start) : NaN;
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
      global: { fetch: (input, init) => fetch(input, { ...init, signal }) },
    });
    const readDay = (lease: string | null) => admin.rpc("setter_discovery_day", {
      p_setter: user.id, p_lead: payload.contactId, p_day: day, p_lease: lease,
    });
    const ownerToken = async (id: string) => {
      const { data: connection } = await admin.from("google_calendar_connections").select("refresh_token")
        .eq("user_id", id).maybeSingle();
      if (!connection?.refresh_token) return null;
      return accessToken(connection.refresh_token);
    };
    const disconnected = () => reply({ error: "Google Calendar del titolare non è collegato." }, 503);
    const verify = payload?.action === "verifyMeet" && user.id === OWNER_ID;
    if (payload?.action === "meet" || verify) {
      const operator = verify ? payload.setterId : user.id;
      if (verify && (typeof operator !== "string" || !UUID.test(operator))) return reply({ error: "Verifica non valida." }, 400);
      const lead = payload.contactId;
      if (typeof lead !== "string" || !UUID.test(lead) || !Number.isFinite(startMs)) {
        return reply({ error: "Discovery non valida." }, 400);
      }
      // Only the owner can verify a different operator. Always derive the event ID from the current assignment.
      const unavailable = () => reply({ error: "Discovery non disponibile. Aggiorna la scheda." }, 409);
      const checks = await Promise.all([
        admin.from("setter_assignments").select("discovery_task_id").eq("client_id", CLIENT_ID)
          .eq("lead_id", lead).eq("setter_id", operator).eq("seller_id", OWNER_ID).eq("state", "booked").maybeSingle(),
        admin.from("profiles").select("id").eq("id", operator).eq("client_id", CLIENT_ID).eq("role", "setter").maybeSingle(),
        admin.from("setting_pipeline_picks").select("lead_id").eq("lead_id", lead)
          .eq("owner_id", OWNER_ID).eq("client_id", CLIENT_ID).maybeSingle(),
        admin.from("leads").select("id").eq("id", lead).eq("client_id", CLIENT_ID)
          .neq("pipeline_id", "c5038ac8-5431-47a2-920b-9271dd06593e").maybeSingle(),
      ]);
      if (checks.some(check => check.error || !check.data)) return unavailable();
      const taskId = checks[0].data?.discovery_task_id;
      if (!taskId || !UUID.test(taskId)) return unavailable();
      const { data: task, error } = await admin.from("sales_tasks")
        .select("google_event_id,due_at,duration_minutes,appointment_status,completed_at")
        .eq("id", taskId).eq("client_id", CLIENT_ID).eq("lead_id", lead)
        .eq("setter_id", operator).eq("appointment_type", "discovery").maybeSingle();
      if (error || !task || task.completed_at || !["scheduled", "rescheduled"].includes(task.appointment_status)
        || Date.parse(task.due_at) !== startMs) return unavailable();
      const endMs = startMs + (task.duration_minutes || 30) * 60_000;
      if (!(endMs > Date.now())) return unavailable();
      const eventId = task.google_event_id;
      const key = taskId.replaceAll("-", "");
      if (eventId !== key && eventId !== "epd" + key) return reply({ meetUrl: null });
      const token = await ownerToken(OWNER_ID);
      if (!token) return disconnected();
      const fields = "id,status,organizer(email),start(dateTime),end(dateTime),extendedProperties(shared),attendeesOmitted,attendees(email,organizer),hangoutLink,conferenceData(entryPoints(entryPointType,uri),createRequest(status(statusCode)))";
      const result = await calendarFetch(token, EVENTS + "/" + eventId + "?fields=" + encodeURIComponent(fields));
      if (result.status === 404 || result.status === 410) return unavailable();
      if (!result.ok) throw new Error(calendarError);
      const event = await result.json();
      if (!matchesBooking(event, eventId, task.due_at, new Date(endMs).toISOString())) return unavailable();
      const status = event.conferenceData?.createRequest?.status?.statusCode;
      if (status === "pending") return reply({ meetUrl: null, pending: true });
      const link = status === "failure" ? null : meetLink(event);
      if (!link) return reply({ meetUrl: null });
      if (event.attendeesOmitted || event.attendees?.some((guest: { email?: string; organizer?: boolean }) =>
        !guest.organizer || guest.email?.toLowerCase() !== CALENDAR)) {
        return reply({ error: "Copia bloccata. Chiedi a Ettore di verificare gli invitati su Google Calendar." }, 409);
      }
      if (!await requireAdmission(token, link).catch(() => false)) {
        if (verify) return reply({ error: "Copia bloccata. Verifica che Google Meet API sia attiva nel progetto del CRM e che Google abbia concesso il permesso di gestire le riunioni." }, 409);
        return reply({ error: "Copia bloccata. Ettore deve verificare il collegamento a Google Meet e l’accesso con approvazione." }, 409);
      }
      return reply(verify ? { protected: true } : { meetUrl: link });
    }
    if ((!booking && !listing && payload?.action !== "availability") ||
      typeof payload.contactId !== "string" || !UUID.test(payload.contactId) ||
      typeof payload.databaseContact !== "boolean" ||
      ((listing || day !== undefined) && (payload.databaseContact || typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day))) ||
      (!listing && (!Number.isFinite(startMs) || startMs <= Date.now())) ||
      (booking && (!UUID.test(payload.requestId ?? "") || typeof payload.recordCall !== "boolean" ||
        typeof payload.note !== "string" || payload.note.length > 3000))) {
      return reply({ error: "Dati della Discovery non validi." }, 400);
    }
    if (listing) {
      const { data, error } = await readDay(null);
      if (error) return reply({ error: error.code === "P0001" ? error.message : calendarError }, 409);
      const schedule = data as Day;
      const token = await ownerToken(schedule.owner_id);
      if (!token) return disconnected();
      const google = await busyIntervals(token, schedule.opens, schedule.closes);
      return reply({ day, slots: freeStarts(schedule, google, Date.now()) });
    }
    const start = new Date(startMs).toISOString();
    const end = new Date(startMs + duration).toISOString();
    const context = await admin.rpc("prepare_setter_calendar_booking", {
      p_setter_id: user.id, p_contact_id: payload.contactId, p_database_contact: payload.databaseContact,
      p_starts_at: start, p_request_id: booking ? payload.requestId : null,
    });
    if (context.error) return reply({ error: context.error.code === "P0001" ? context.error.message : calendarError }, 409);
    const reservation = context.data as Reservation;
    if (reservation.booked) return reply({ booked: true });
    if (reservation.busy) return booking
      ? reply({ available: false, error: "C’è una prenotazione in corso per questo lead o questo orario. Riprova tra poco." }, 409)
      : reply({ available: false });
    const leaseId = reservation.request_id;
    const leaseUntil = reservation.lease_until;
    const release = async () => {
      if (leaseId && leaseUntil) {
        await admin.from("setter_calendar_reservations").delete().eq("id", leaseId).eq("lease_until", leaseUntil);
      }
    };
    const token = await ownerToken(reservation.owner_id!);
    if (!token) return disconnected();
    if (!booking) {
      if (leaseId) {
        const eventId = leaseId.replaceAll("-", "");
        const matching = await calendarFetch(token, `${EVENTS}/${eventId}`);
        if (matching.ok && matchesBooking(await matching.json(), eventId, start, end)) return reply({ available: true });
      }
      return reply({ available: await isAvailable(token, start, end) });
    }
    if (!leaseId || !leaseUntil) return reply({ error: uncertain }, 503);

    const eventId = leaseId.replaceAll("-", "");
    const eventPath = `${EVENTS}/${eventId}`;
    let event: unknown;
    const existing = await calendarFetch(token, eventPath);
    if (existing.ok) {
      event = await existing.json();
    } else if (existing.status === 404) {
      if (day !== undefined) {
        const { data, error } = await readDay(leaseId);
        if (error || data?.owner_id !== reservation.owner_id) {
          await release();
          return reply({ error: error?.code === "P0001" ? error.message : calendarError }, 409);
        }
        const offset = startMs - Date.parse(data.opens);
        if (offset % 900_000 !== 0 || offset < 0 || startMs + duration > Date.parse(data.closes)
          || data.busy.some((b: Interval) => Date.parse(b.start) < startMs + duration && Date.parse(b.end) > startMs)) {
          await release();
          return reply({ available: false, error: occupied }, 409);
        }
      }
      if (!await isAvailable(token, start, end)) {
        await release();
        return reply({ available: false, error: occupied }, 409);
      }
      const marked = await admin.from("setter_calendar_reservations").update({ event_pending: true })
        .eq("id", leaseId).eq("lease_until", leaseUntil).select("id").single();
      if (marked.error) return reply({ error: uncertain }, 503);
      signal.throwIfAborted();
      const created = await calendarFetch(token, `${EVENTS}?conferenceDataVersion=1&sendUpdates=none`, "POST", {
        id: eventId, summary: reservation.title, colorId: "9",
        start: { dateTime: start, timeZone: TIME_ZONE }, end: { dateTime: end, timeZone: TIME_ZONE },
        extendedProperties: { shared: { epAppointmentId: eventId } },
        conferenceData: { createRequest: { requestId: eventId, conferenceSolutionKey: { type: "hangoutsMeet" } } },
      });
      if (created.ok) {
        event = await created.json();
      } else if (created.status === 409) {
        const retried = await calendarFetch(token, eventPath);
        if (retried.ok) event = await retried.json();
      } else if ([400, 401, 403, 404].includes(created.status)) {
        await release();
        return reply({ error: "Google Calendar non ha accettato la Discovery. Riprova." }, 503);
      }
    }
    if (!matchesBooking(event, eventId, start, end)) return reply({ error: uncertain }, 503);

    const saved = await admin.rpc("finish_setter_calendar_booking", {
      p_request_id: leaseId, p_lease_until: leaseUntil, p_note: payload.note.trim() || null, p_record_call: payload.recordCall,
    });
    if (saved.data?.booked) return reply({ booked: true });
    if (saved.data?.rejected) {
      const removed = await calendarFetch(token, `${eventPath}?sendUpdates=none`, "DELETE");
      if (removed.ok || removed.status === 404 || removed.status === 410) {
        await release();
        return reply({ error: saved.data.rejected }, 409);
      }
    }
    return reply({ error: uncertain }, 503);
  } catch {
    return reply({ error: calendarError }, 503);
  }
});
