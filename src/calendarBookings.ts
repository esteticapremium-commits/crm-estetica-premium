import { withTimeout } from "./async";
import { canHaveBooking, callsWithBooking } from "./calendarOutcomes";
import type { GoogleSale } from "./googleSales";
import { supabase } from "./supabaseClient";
import type { SalesTask } from "./types";

// A discovery or demo can fall outside this week. Batch only the leads
// whose answered setting or qualified discovery is on screen.
export async function calendarBookings(clientId: string, weekStart: Date, week: SalesTask[], sales: GoogleSale[]) {
  const ids = [...new Set(week.flatMap(task => canHaveBooking(task) && task.lead_id ? [task.lead_id] : []))];
  const result = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    const [tasks, sources] = await withTimeout(Promise.all([
      supabase.from("sales_tasks")
        .select("id,lead_id,appointment_type,appointment_status,appointment_outcome,audience,due_at,created_at,confirmation_for,google_event_id")
        .eq("client_id", clientId).in("lead_id", batch).in("appointment_type", ["setting", "discovery", "demo"])
        .gte("due_at", weekStart.toISOString()),
      supabase.from("lead_activities").select("details")
        .eq("client_id", clientId).in("lead_id", batch).in("event_type", ["discovery_booked", "demo_booked"])
        .gte("scheduled_at", weekStart.toISOString()),
    ]));
    if (tasks.error || sources.error) throw tasks.error || sources.error;
    for (const id of callsWithBooking(tasks.data, sources.data, sales)) result.add(id);
  }
  return result;
}
