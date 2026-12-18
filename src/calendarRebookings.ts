import { romeStamp } from "./dates";
import type { BookingSource, BookingTask } from "./calendarOutcomes";
import { undatedReason, type GoogleSale } from "./googleSales";

export function missedAppointment(task: BookingTask) {
  return !!task.appointment_type && !task.confirmation_for && task.appointment_status !== "cancelled" &&
    (task.appointment_status === "no_show" || task.appointment_outcome === "no_show" || task.appointment_outcome === "no_answer");
}

export function missedSale(sale: GoogleSale) {
  return sale.outcome === "no_show" || !!undatedReason(sale);
}

export function rebookingCard(at: string, type: string) {
  const [day, time] = romeStamp(at).split(" ");
  const movedTo = day.slice(0, 5) + " alle " + time;
  const badge = "Riprogrammato";
  return { state: "moved" as const, movedTo, badge, subtitle: [type, badge, movedTo].join(" · "), skipAsNext: true };
}

type Visit = {
  id: string;
  at: string;
  created: string | null;
  missed: boolean;
  origin?: string;
  independent: boolean;
};

// Project the latest replacement onto the original card without changing the recorded outcome.
export function rebookedAppointments(tasks: BookingTask[], sources: BookingSource[], sales: GoogleSale[]) {
  const moved = new Map<string, string>();
  const groups = new Map<string, Visit[]>();
  function add(lead: string, type: string, client: boolean, visit: Visit) {
    const key = [lead, type, client].join(":");
    const group = groups.get(key) || [];
    group.push(visit);
    groups.set(key, group);
  }
  const origins = new Map(sources.map(row => [row.details?.task_id, row.details]));
  const closings = new Set(sales.filter(s => s.outcome === "closing_booked").map(s => s.closing_reference));
  const copies = new Set(tasks.map(task => task.google_event_id).filter(Boolean));
  for (const task of tasks) {
    if (!task.lead_id || !task.appointment_type || task.confirmation_for || task.appointment_status === "cancelled") continue;
    const source = origins.get(task.id);
    add(task.lead_id, task.appointment_type, task.audience === "client", {
      id: task.id, at: task.due_at, created: task.created_at, missed: missedAppointment(task),
      origin: source?.source_outcome_key, independent: !!source?.source_reply_id || closings.has("crm:" + task.id),
    });
  }
  for (const sale of sales) {
    if (!sale.lead_id || copies.has(sale.google_event_id) || (sale.outcome === "excluded" && !undatedReason(sale))) continue;
    const next = sale.outcome === "rescheduled" && sale.next_action_at;
    if (next && Date.parse(next) !== Date.parse(sale.starts_at)) moved.set(sale.id, next);
    add(sale.lead_id, sale.appointment_type, sale.revenue_type === "renewal" || sale.revenue_type === "upsell", {
      id: sale.id, at: next || sale.starts_at, created: sale.booked_at, missed: missedSale(sale),
      independent: closings.has("google:" + sale.google_key),
    });
  }
  for (const group of groups.values()) {
    group.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    // Work backwards so repeated rebookings point straight to the latest slot.
    for (let i = group.length - 1; i > 0; i--) {
      const visit = group[i];
      if (visit.independent) continue;
      const linked = visit.origin && group.find(v => visit.origin === "appointment:" + v.id + ":outcome");
      const prior = linked || group[i - 1];
      if (!prior.missed || Date.parse(visit.at) <= Date.parse(prior.at)) continue;
      if (!linked) {
        // Standalone closings can inherit the same discovery from the DB trigger.
        // Never infer a move from a parallel booking or a different recorded origin.
        if (visit.origin && visit.origin !== prior.origin) continue;
        if (!visit.created || !(Date.parse(visit.created) >= Date.parse(prior.at))) continue;
      }
      if (!moved.has(prior.id)) moved.set(prior.id, moved.get(visit.id) || visit.at);
    }
  }
  return moved;
}
