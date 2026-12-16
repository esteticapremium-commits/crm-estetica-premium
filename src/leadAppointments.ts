import { saleStatus, undatedReason, type GoogleSale } from "./googleSales";
import type { SalesTask } from "./types";

export type LeadAppointment = {
  source: "crm"; task: SalesTask;
} | {
  source: "google"; sale: GoogleSale;
};

export function appointmentRows(tasks: SalesTask[], sales: GoogleSale[]) {
  const linked = new Set(tasks.map(task => task.google_event_id).filter(Boolean));
  const rows: LeadAppointment[] = [
    ...tasks.filter(task => task.appointment_type && task.appointment_status !== "cancelled").map(task => ({ source: "crm" as const, task })),
    ...sales.filter(sale => sale.lead_id && !linked.has(sale.google_event_id) &&
      (sale.outcome !== "excluded" || undatedReason(sale))).map(sale => ({ source: "google" as const, sale })),
  ];
  const sorted = rows.map(row => {
    if (row.source === "crm") {
      const t = row.task;
      return { row, id: t.id, type: t.appointment_type!, at: t.due_at, host: t.appointment_host || t.assigned_to,
        active: !t.completed_at && !["held","no_show"].includes(t.appointment_status || ""),
        missed: t.appointment_status === "no_show", label: "" };
    }
    const s = row.sale;
    const postponed = s.outcome === "rescheduled" && s.next_action_at;
    return { row, id: s.id, type: s.appointment_type, at: postponed || s.starts_at, host: s.assigned_to,
      active: s.outcome === "pending" || !!postponed, missed: s.outcome === "no_show" || !!undatedReason(s), label: saleStatus(s) };
  }).sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
  const counts = { setting: 0, discovery: 0, demo: 0, follow_up: 0 };
  const visits = sorted.map(visit => ({...visit, attempt: ++counts[visit.type]}));
  const active = visits.filter(v => v.active);
  const history = visits.filter(v => !v.active).reverse().map(v => ({
    ...v, canRebook: v.missed && v.type !== "follow_up" && v.attempt === counts[v.type] && !active.some(a => a.type === v.type),
  }));
  return { active, history };
}
