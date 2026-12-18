import { withTimeout } from "./async";
import { canHaveBooking, callsWithBooking, type BookingSource, type BookingTask } from "./calendarOutcomes";
import { missedAppointment, missedSale, rebookedAppointments } from "./calendarRebookings";
import type { GoogleSale } from "./googleSales";
import { supabase } from "./supabaseClient";
import type { SalesTask } from "./types";

// The next step or replacement can fall outside this week. Batch only relevant leads.
export async function calendarBookings(clientId: string, weekStart: Date, week: SalesTask[], sales: GoogleSale[]) {
  const end = new Date(weekStart);
  end.setDate(end.getDate() + 7);
  const ids = [...new Set([
    ...week.flatMap(task => (canHaveBooking(task) || missedAppointment(task)) && task.lead_id ? [task.lead_id] : []),
    ...sales.flatMap(sale => sale.lead_id && missedSale(sale) && Date.parse(sale.starts_at) >= weekStart.getTime()
      && Date.parse(sale.starts_at) < end.getTime() ? [sale.lead_id] : []),
  ])];
  const visits = new Map<string, BookingTask>(week.map(task => [task.id, task]));
  const origins: BookingSource[] = [];
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    const [tasks, sources] = await withTimeout(Promise.all([
      supabase.from("sales_tasks")
        .select("id,lead_id,appointment_type,appointment_status,appointment_outcome,audience,due_at,created_at,confirmation_for,google_event_id")
        .eq("client_id", clientId).in("lead_id", batch).in("appointment_type", ["setting", "discovery", "demo"])
        .gte("due_at", weekStart.toISOString()),
      supabase.from("lead_activities").select("details")
        .eq("client_id", clientId).in("lead_id", batch).in("event_type", ["setting_booked", "discovery_booked", "demo_booked"])
        .gte("scheduled_at", weekStart.toISOString()),
    ]));
    if (tasks.error || sources.error) throw tasks.error || sources.error;
    for (const task of tasks.data) visits.set(task.id, task);
    origins.push(...sources.data);
  }
  const tasks = [...visits.values()];
  return { advanced: callsWithBooking(tasks, origins, sales), rebooked: rebookedAppointments(tasks, origins, sales) };
}
