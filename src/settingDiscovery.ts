import type { SetterStage } from "./setterQueue";

export function canScheduleDiscovery(state: SetterStage) {
  return state === "new" || state === "follow_up";
}

export function quickDays(today: string) {
  const start = Date.parse(today + "T12:00:00Z");
  return ["Oggi", "Domani", "Dopodomani"].map((label, index) => ({
    label, date: new Date(start + index * 86400000).toISOString().slice(0, 10),
  }));
}

const romeClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit",
});

export function romeAppointmentTime(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return NaN;
  // For modern dates Rome uses UTC+2 in summer and UTC+1 in winter.
  // Round-trip the wall time so the skipped hour in spring is rejected.
  return ["+02:00", "+01:00"].map(offset => Date.parse(value + offset))
    .find(instant => Number.isFinite(instant) && romeClock.format(instant).replace(" ", "T") === value) ?? NaN;
}

export type SlotStatus = "checking" | "free" | "occupied" | "error";

export function canRebookDiscovery(lead: DiscoveryLead) {
  return lead.state === "booked" && lead.discovery_status === "no_show"
    && lead.can_rebook === true && !!lead.discovery_at;
}

export function canConfirmDiscovery(lead: SetterStage | DiscoveryLead, value: string,
  slot: { time: string; status: SlotStatus } | undefined, now = Date.now()) {
  const allowed = typeof lead === "string" ? canScheduleDiscovery(lead)
    : canScheduleDiscovery(lead.state) || canRebookDiscovery(lead);
  return allowed && slot?.time === value && slot.status === "free"
    && romeAppointmentTime(value) > now;
}

type DiscoveryLead = {
  lead_id: string; name: string | null; state: SetterStage;
  discovery_at: string | null; discovery_status: string | null; can_rebook?: boolean;
};

export function bookedDiscoveries<T extends DiscoveryLead>(queue: T[]) {
  return queue.filter((lead): lead is T & { discovery_at: string } =>
    lead.state === "booked" && !!lead.discovery_at && Number.isFinite(Date.parse(lead.discovery_at))
    && lead.discovery_status !== "cancelled")
    .sort((a,b) => Date.parse(a.discovery_at) - Date.parse(b.discovery_at));
}

export function canCopyMeet(lead: DiscoveryLead, now = Date.now()) {
  return lead.state === "booked" && ["scheduled","rescheduled"].includes(lead.discovery_status || "")
    && !!lead.discovery_at && Date.parse(lead.discovery_at) + 30 * 60_000 > now;
}
