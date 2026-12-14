import type { SalesTask } from "./types";
import type { GoogleSale } from "./googleSales";

export type CalendarState = "won" | "held" | "negative" | "absent" | "cancelled" | "moved";
const statuses: Record<string, [CalendarState, string]> = {
  answered: ["held", "Ha risposto"], not_interested: ["negative", "Non interessato"],
  qualified: ["held", "In target"], not_qualified: ["negative", "Fuori target"],
  held: ["held", "Svolta"], won: ["won", "Chiuso"], lost: ["negative", "Offerta rifiutata"],
};

// Follow the choices offered for each appointment type. Both no_answer
// and no_show have the same generic status in sales_tasks.
export function crmResult(task: SalesTask, discoveryBooked = false): { state?: CalendarState; label: string } {
  const { appointment_type: type, appointment_status: status, appointment_outcome: outcome } = task;
  if (status === "cancelled") return { state: "cancelled", label: "Annullato" };
  if (outcome === "no_show" && (type === "setting" || type === "discovery") && !task.confirmation_for)
    return { state: "cancelled", label: "Disdetta" };
  if (status === "no_show" || outcome === "no_answer" || outcome === "no_show")
    return { state: "absent", label: type === "setting" ? "Non risponde" : "No-show" };
  if (discoveryBooked && type === "setting" && outcome === "answered")
    return { state: "held", label: "Discovery prenotata" };
  if (outcome && Object.prototype.hasOwnProperty.call(statuses, outcome)) {
    const [state, label] = statuses[outcome];
    return { state, label };
  }
  if (status === "held" || task.completed_at) return { state: "held", label: "Svolta" };
  if (status === "rescheduled") return { state: "moved", label: "Riprogrammato" };
  return { label: "Da svolgere" };
}

type Step = { at: string; label: string };
export type NextTask = Pick<SalesTask, "id" | "lead_id" | "appointment_status" | "appointment_type" | "completed_at" | "due_at" | "confirmation_for">;
const types = { setting: "Setting", discovery: "Discovery", demo: "Closing", follow_up: "Follow-up" };

export function nextLeadStep(leadId: string, tasks: NextTask[], sales: GoogleSale[], currentId: string, now = Date.now()) {
  const visits: Step[] = [];
  const reminders: Step[] = [];
  for (const task of tasks) {
    if (task.lead_id !== leadId || task.id === currentId || task.completed_at ||
        ["held", "cancelled", "no_show"].includes(task.appointment_status || "")) continue;
    if (task.confirmation_for || task.appointment_type) {
      visits.push({ at: task.due_at, label: task.confirmation_for ? "Conferma" : types[task.appointment_type!] });
    } else reminders.push({ at: task.due_at, label: "Richiamo" });
  }
  for (const sale of sales) {
    if (sale.lead_id !== leadId) continue;
    if (sale.outcome === "pending" && sale.id !== currentId)
      visits.push({ at: sale.starts_at, label: types[sale.appointment_type] });
    if (!sale.next_action_at) continue;
    if (sale.outcome === "follow_up") reminders.push({ at: sale.next_action_at, label: "Follow-up" });
    if (sale.outcome === "closing_booked" || sale.outcome === "rescheduled")
      visits.push({ at: sale.next_action_at, label: sale.outcome === "closing_booked" ? "Closing" : types[sale.appointment_type] });
  }
  const first = (steps: Step[]): Step | undefined => steps.filter(step => Date.parse(step.at) >= now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  return first(visits) || first(reminders);
}

export type BookingTask = Pick<SalesTask, "id" | "lead_id" | "appointment_type" | "appointment_status" |
  "appointment_outcome" | "due_at" | "created_at" | "confirmation_for" | "google_event_id">;
type BookingSource = { details?: { task_id?: string; source_outcome_key?: string; source_reply_id?: string } | null };

// Prefer the recorded origin. For a separate booking, attribute it only to
// the last setting on the same lead at the time the discovery was booked.
export function settingsWithDiscovery(tasks: BookingTask[], sources: BookingSource[], sales: GoogleSale[]) {
  const booked = new Set<string>();
  const origins = new Map(sources.map(row => [row.details?.task_id, row.details]));
  const settings = tasks.filter(task => task.lead_id && task.appointment_type === "setting" &&
    task.appointment_status !== "cancelled" && !task.confirmation_for)
    .sort((a, b) => Date.parse(b.due_at) - Date.parse(a.due_at));
  const link = (lead: string, start: string, created: string | null, origin?: string) => {
    const setting = settings.find(task => task.lead_id === lead && (origin
      ? origin === "appointment:" + task.id + ":outcome"
      : created && Date.parse(task.due_at) <= Date.parse(created) && Date.parse(task.due_at) < Date.parse(start)));
    if (setting?.appointment_outcome === "answered") booked.add(setting.id);
  };
  const copies = new Set(tasks.map(task => task.google_event_id).filter(Boolean));
  for (const task of tasks) {
    if (!task.lead_id || task.appointment_type !== "discovery" || task.confirmation_for ||
        ["cancelled", "no_show"].includes(task.appointment_status || "")) continue;
    const source = origins.get(task.id);
    if (!source?.source_reply_id) link(task.lead_id, task.due_at, task.created_at, source?.source_outcome_key);
  }
  for (const sale of sales) {
    if (sale.lead_id && sale.appointment_type === "discovery" && !copies.has(sale.google_event_id) &&
        !["excluded", "no_show"].includes(sale.outcome)) {
      link(sale.lead_id, sale.outcome === "rescheduled" && sale.next_action_at || sale.starts_at, sale.booked_at);
    }
  }
  return booked;
}
