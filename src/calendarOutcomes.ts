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
export function crmResult(task: SalesTask): { state?: CalendarState; label: string } {
  const { appointment_type: type, appointment_status: status, appointment_outcome: outcome } = task;
  if (status === "cancelled") return { state: "cancelled", label: "Annullato" };
  if (outcome === "no_show" && (type === "setting" || type === "discovery") && !task.confirmation_for)
    return { state: "cancelled", label: "Disdetta" };
  if (status === "no_show" || outcome === "no_answer" || outcome === "no_show")
    return { state: "absent", label: type === "setting" ? "Non risponde" : "No-show" };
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
