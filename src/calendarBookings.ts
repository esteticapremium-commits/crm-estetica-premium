import { withTimeout } from "./async";
import { settingsWithDiscovery } from "./calendarOutcomes";
import type { GoogleSale } from "./googleSales";
import { supabase } from "./supabaseClient";
import type { SalesTask } from "./types";

// The discovery can be outside the displayed week. Fetch only the leads
// whose answered setting is visible, in batches rather than per event.
export async function calendarBookings(clientId: string, weekStart: Date, week: SalesTask[], sales: GoogleSale[]) {
  const ids = [...new Set(week.flatMap(task => task.appointment_type === "setting" &&
    task.appointment_outcome === "answered" && task.lead_id ? [task.lead_id] : []))];
  const result = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    const [tasks, sources] = await withTimeout(Promise.all([
      supabase.from("sales_tasks")
        .select("id,lead_id,appointment_type,appointment_status,appointment_outcome,due_at,created_at,confirmation_for,google_event_id")
        .eq("client_id", clientId).in("lead_id", batch).in("appointment_type", ["setting", "discovery"])
        .gte("due_at", weekStart.toISOString()),
      supabase.from("lead_activities").select("details")
        .eq("client_id", clientId).in("lead_id", batch).eq("event_type", "discovery_booked")
        .gte("scheduled_at", weekStart.toISOString()),
    ]));
    if (tasks.error || sources.error) throw tasks.error || sources.error;
    for (const id of settingsWithDiscovery(tasks.data, sources.data, sales)) result.add(id);
  }
  return result;
}
