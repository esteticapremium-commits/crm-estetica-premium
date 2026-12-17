import { useEffect, useState } from "react";
import { supabase } from "./supabaseClient";
import { callInfo, readFathom } from "./fathomCalendar";
import { listGoogleCalendarEvents } from "./calendarGoogle";
import { romeAppointmentTime } from "./settingDiscovery";
import { currentBookings } from "./calendlyRebooking";
import type { Lead, LeadActivity, SalesTask } from "./types";
import type { GoogleSale } from "./googleSales";

type Match = { event: string; url?: string; minutes: number | null };
type Result = { state: "ready"; linked: Match[]; partial: boolean };
type Period = { from: string; to: string };
type Inputs = { clientId: string; leadId?: string; range: Period; sales: GoogleSale[]; leads?: Lead[] };
const day = 86400000;
const client = "fae0d66c-0e93-4e5e-b6f1-82ad0c47674c";
const owner = "cc9de596-9011-4d70-b3f5-4c5e49f6cec3";

export type CallMatch = Match & { leadId: string; at: string; setter?: string | null; pending: boolean };
type Data = { matches: CallMatch[]; partial: boolean };
const empty: Data = { matches: [], partial: false };

// Reconcile the entire time slot before filtering by lead, seller or channel.
// A recording must not be claimed by two different leads in two separate views.
export async function loadFathomMetrics({ clientId, leadId, range, sales, leads }: Inputs, signal: AbortSignal): Promise<Data> {
  if (clientId !== client || range.from > range.to) return empty;
  const from = romeAppointmentTime(range.from + "T00:00");
  const until = Math.min(Date.now() + 1, romeAppointmentTime(range.to + "T23:59") + 60000);
  if (!(from < until)) return empty;
  const { data: { session } } = await supabase.auth.getSession();
  if (session?.user.id !== owner || signal.aborted) return empty;
  const tasks: SalesTask[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.from("sales_tasks")
      .select("id,lead_id,title,google_event_id,due_at,appointment_type,appointment_status,appointment_outcome,completed_at,setter_id,created_by,commercial_tracked")
      .eq("client_id", clientId).not("appointment_type", "is", null)
      .gte("due_at", new Date(from).toISOString()).lt("due_at", new Date(until).toISOString())
      .order("id").range(offset, offset + 499).abortSignal(signal);
    if (error || !data) throw new Error("Agenda");
    tasks.push(...data as SalesTask[]);
    if (data.length < 500) break;
  }
  const taskEvents = new Set(tasks.map(t => t.google_event_id).filter(Boolean));
  const candidates = [
    ...tasks.filter(t => t.lead_id && !["cancelled", "no_show"].includes(t.appointment_status || "") &&
      !["no_answer", "no_show"].includes(t.appointment_outcome || "")).map(t => ({
      id: "crm-" + t.id, leadId: t.lead_id!, at: t.due_at, title: t.title, googleId: t.google_event_id,
      setter: t.setter_id ? t.created_by : null,
      pending: t.appointment_type === "discovery" && t.commercial_tracked !== false &&
        !t.completed_at && !t.appointment_outcome && ["scheduled","rescheduled"].includes(t.appointment_status || ""),
    })),
    ...sales.filter(s => s.client_id === clientId && s.lead_id && s.owner_id === owner && !taskEvents.has(s.google_event_id) &&
      Date.parse(s.starts_at) >= from && Date.parse(s.starts_at) < until &&
      !["no_show","excluded","rescheduled"].includes(s.outcome)).map(s => ({
      id: "google-" + s.google_event_id, leadId: s.lead_id!, at: s.starts_at, title: s.title,
      googleId: s.google_event_id, setter: null, pending: s.appointment_type === "discovery" && s.outcome === "pending",
    })),
  ];
  if (!candidates.length) return empty;
  const byLead = new Map((leads || []).map(l => [l.id, l]));
  const missing = [...new Set(candidates.map(c => c.leadId).filter(id => !byLead.has(id)))];
  for (let i = 0; i < missing.length; i += 75) {
    const { data, error } = await supabase.from("leads").select("id,name,email").eq("client_id", clientId)
      .in("id", missing.slice(i,i+75)).abortSignal(signal);
    if (error) throw new Error("Lead");
    for (const lead of data || []) byLead.set(lead.id, lead as Lead);
  }
  const result: Data = { matches: [], partial: false };
  const windows = new Set(candidates.filter(c => !leadId || c.leadId === leadId).map(c => from + Math.floor((Date.parse(c.at)-from)/(7*day))*7*day));
  for (const start of windows) {
    if (signal.aborted) throw new Error("Annullato");
    const end = Math.min(until, start + 7*day);
    const calls = candidates.filter(c => Date.parse(c.at) >= start && Date.parse(c.at) < end);
    try {
      const google = await listGoogleCalendarEvents(new Date(start), new Date(end));
      const byId = new Map(google.map(g => [g.id,g]));
      const events = calls.flatMap(c => {
        const g = c.googleId ? byId.get(c.googleId) : undefined;
        if (g && Date.parse(g.start?.dateTime || "") !== Date.parse(c.at)) return [];
        if (c.googleId && !g) return [];
        const lead = byLead.get(c.leadId);
        if (!lead) return [];
        return [{ id: c.id, at: Date.parse(c.at), ...callInfo(c.title, lead, g), checkPresence: !leadId && c.pending }];
      });
      if (!events.length) continue;
      const response = await readFathom<Result | { state: "unavailable" | "connection" }>(
        { mode: "metrics", from: start, to: end, events }, signal);
      if (response.state !== "ready") { result.partial = true; break; }
      result.partial ||= response.partial;
      for (const entry of response.linked) {
        const c = calls.find(c => c.id === entry.event);
        if (c && (!leadId || leadId === c.leadId)) result.matches.push({ ...entry, at:c.at, leadId:c.leadId, setter:c.setter, pending:c.pending });
      }
    } catch { result.partial = true; }
  }
  return result;
}

// Keep Fathom evidence separate from the editable outcomes. Saving a manual
// result immediately supersedes it and never creates a second booking.
export function applyPresence(rows: LeadActivity[], sales: GoogleSale[], matches: CallMatch[]) {
  const { activities, externalSales } = currentBookings(rows, sales);
  const completed = new Set(rows.filter(r => r.event_type === "discovery_call" ||
    r.event_type === "discovery_cancelled").map(r => r.details?.task_id));
  const bookings = activities.filter(r => r.event_type === "discovery_booked" && r.details?.task_id);
  const additions: LeadActivity[] = [];
  const attended = new Map<string, number>();
  for (const m of matches) {
    if (!m.pending || !m.minutes || attended.has(m.event)) continue;
    const sameSlot = (lead: string | null, at?: string | null) =>
      lead === m.leadId && Date.parse(at || "") === Date.parse(m.at);
    const fromGoogle = externalSales.filter(s => s.appointment_type === "discovery" && sameSlot(s.lead_id,s.starts_at));
    if (m.event.startsWith("google-")) {
      if (fromGoogle.length === 1 && fromGoogle[0].outcome === "pending" && "google-"+fromGoogle[0].google_event_id === m.event &&
          !rows.some(r => r.event_type === "discovery_call" && sameSlot(r.lead_id,r.scheduled_at))) attended.set(m.event, m.minutes);
      continue;
    }
    const slot = bookings.filter(b => sameSlot(b.lead_id, b.scheduled_at));
    if (slot.length !== 1 || fromGoogle.length || m.event !== "crm-" + slot[0].details?.task_id ||
        completed.has(slot[0].details?.task_id) || rows.some(r => r.event_type === "discovery_call" && sameSlot(r.lead_id,r.scheduled_at))) continue;
    const b = slot[0];
    attended.set(m.event, m.minutes);
    additions.push({ ...b, id: "fathom-" + m.event, activity_type: "call", event_type: "discovery_call",
      event_key: "appointment:" + b.details?.task_id + ":outcome", scheduled_at: m.at, occurred_at: m.at, created_at: m.at,
      note: null, duration_minutes: m.minutes, outcome: "fathom_attended" });
  }
  return {
    activities: additions.length ? [...rows, ...additions] : rows,
    google: sales.map(s => {
      const minutes = attended.get("google-" + s.google_event_id);
      return minutes && s.outcome === "pending" && s.appointment_type === "discovery" ? {...s, fathomMinutes: minutes} : s;
    }),
    attended,
  };
}

export function useFathomMetrics(enabled: boolean, inputs: Inputs) {
  const { clientId, leadId, range: { from, to }, sales, leads } = inputs;
  const [data, setData] = useState<{ key: string; value: Data }>();
  const key = enabled ? [clientId,leadId,from,to].join("|") : "";
  useEffect(() => {
    if (!key) { setData(undefined); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadFathomMetrics({clientId,leadId,range:{from,to},sales,leads},controller.signal)
        .catch(() => ({matches: [], partial: true}))
        .then(value => { if (!controller.signal.aborted) setData({ key, value }); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key,clientId,leadId,from,to,sales,leads]);
  return !key ? empty : data?.key === key ? data.value : null;
}
