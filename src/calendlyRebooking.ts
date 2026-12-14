import { undatedReason, type GoogleSale } from "./googleSales";
import type { Lead, LeadActivity, SalesTask } from "./types";

type Invite = {
  invitee_uuid: string;
  old_invitee?: string | null;
  new_invitee?: string | null;
};
function invite(row: LeadActivity) {
  const b = row.details?.prenotazione as Partial<Invite> | undefined;
  if (!b || typeof b.invitee_uuid !== "string" || !b.invitee_uuid || !row.scheduled_at) return;
  if (row.event_type !== "discovery_booked" && row.event_type !== "discovery_cancelled") return;
  return b as Invite;
}
const inviteId = (uri?: string | null) => typeof uri === "string" ? uri.split("/").pop() : undefined;
const contact = (row: GoogleSale | LeadActivity) => row.client_id + "|" + row.lead_id;
const time = (at?: string | null) => Date.parse(at || "");
const bookedAt = (row: LeadActivity) => time(row.occurred_at || row.created_at);

export function isPostponedDiscovery(sale: GoogleSale) {
  return sale.appointment_type === "discovery" && sale.revenue_type === "new" && !!sale.lead_id &&
    ((sale.outcome === "rescheduled" && !!sale.next_action_at) || undatedReason(sale) === "postponed");
}

// Il risultato si applica ai conteggi e alle azioni aperte, mai allo storico.
// Leggere anche gli inviti disattivati: sono la prova del legame con la vecchia call.
export function replacedDiscoveries(activities: LeadActivity[], sales: GoogleSale[]) {
  const replacements = new Set<string>();
  const saleIds = new Set<string>();
  const activityIds = new Set<string>();
  const byLead = new Map<string, GoogleSale[]>();
  for (const sale of sales) {
    if (!isPostponedDiscovery(sale)) continue;
    const key = contact(sale);
    const group = byLead.get(key) || [];
    group.push(sale);
    byLead.set(key, group);
  }
  const invites = new Map<string, LeadActivity[]>();
  for (const row of activities) {
    const key = contact(row);
    if (!byLead.has(key) || !invite(row)) continue;
    const group = invites.get(key) || [];
    group.push(row);
    invites.set(key, group);
  }

  for (const [key, rows] of invites) {
    const postponed = byLead.get(key)!;
    const originals = new Map<GoogleSale, LeadActivity[]>();
    for (const sale of postponed) {
      originals.set(sale, rows.filter(row => row.details?.google_sale_id
        ? row.details.google_sale_id === sale.id
        : time(row.scheduled_at) === time(sale.starts_at)));
    }
    // Il recupero può presentare gli inviti in ordine inverso. Risolvi prima i
    // riferimenti certi, poi assegna ogni richiamo a una sola riprenotazione.
    const remaining: LeadActivity[] = [];
    const matches = new Map<GoogleSale, LeadActivity>();
    for (const row of rows) {
      if (row.event_type !== "discovery_booked") continue;
      const next = invite(row)!;
      const oldId = inviteId(next.old_invitee);
      const direct = postponed.filter(sale => originals.get(sale)!.some(previous => {
        const old = invite(previous)!;
        const newId = previous.details?.replaced_by || inviteId(old.new_invitee);
        if ((oldId && oldId !== old.invitee_uuid) || (newId && newId !== next.invitee_uuid)) return false;
        return old.invitee_uuid !== next.invitee_uuid && !!(oldId || newId);
      }));
      if (direct.length === 1) matches.set(direct[0], row);
      else if (!direct.length && row.details?.calendly_inactive !== true &&
        !(oldId && rows.some(a => invite(a)!.invitee_uuid === oldId))) remaining.push(row);
    }
    for (const row of remaining.sort((a,b) => bookedAt(a) - bookedAt(b))) {
      const next = invite(row)!;
      const candidates = postponed.filter(sale => {
        if (matches.has(sale) || row.details?.google_sale_id === sale.id ||
            !(time(row.scheduled_at) > time(sale.starts_at) && bookedAt(row) >= time(sale.starts_at))) return false;
        const previous = originals.get(sale)!;
        if (next.old_invitee && previous.length) return false;
        return !previous.some(a => invite(a)!.invitee_uuid === next.invitee_uuid ||
          a.details?.replaced_by || invite(a)!.new_invitee);
      });
      if (candidates.length === 1) matches.set(candidates[0], row);
    }
    for (const [previous, row] of matches) {
      replacements.add(row.id);
      saleIds.add(previous.id);
      for (const a of originals.get(previous)!) {
        if (a.event_type === "discovery_booked") activityIds.add(a.id);
      }
    }
  }
  return {saleIds, activityIds, replacements};
}

// Applica il filtro di origine dopo il confronto tra Google e Calendly.
export function currentBookings(rows: LeadActivity[], sales: GoogleSale[], origin: "all" | "pipeline" | "google" = "all") {
  const {saleIds, activityIds, replacements} = replacedDiscoveries(rows, sales);
  const activities = origin === "google" ? [] : rows.filter(row =>
    row.details?.calendly_inactive !== true && !activityIds.has(row.id));
  const externalSales = origin === "pipeline" ? [] : sales.filter(sale =>
    (sale.outcome !== "excluded" || undatedReason(sale)) && !saleIds.has(sale.id));
  return {activities, externalSales, replacements};
}

export type ForecastAppointment = Omit<SalesTask, "appointment_type"> & {
  appointment_type?: GoogleSale["appointment_type"] | "setting" | null;
};

export function appointmentForecast(tasks: SalesTask[], sources: ReturnType<typeof currentBookings>, leads: Lead[]) {
  const {activities, externalSales, replacements} = sources;
  const forecast: ForecastAppointment[] = [...tasks];
  for (const s of externalSales) {
    const due = s.outcome === "pending" ? s.starts_at : s.outcome === "rescheduled" ? s.next_action_at : null;
    if (!due) continue;
    forecast.push({
      id: "google-" + s.id, client_id:s.client_id, lead_id:s.lead_id, title:s.contact_name,
      due_at:due, assigned_to:s.assigned_to, appointment_type:s.appointment_type,
      audience:s.revenue_type === "new" ? "lead" : "client",
      appointment_status:"scheduled", description:s.note, is_priority:false,
      created_by:s.assigned_to, completed_at:null, completed_by:null, created_at:s.booked_at || s.starts_at, updated_at:s.starts_at,
    });
  }
  // Tra webhook e prima apertura del calendario il nuovo evento Google può
  // non essere ancora classificato. Mostra intanto il nuovo orario Calendly.
  for (const row of activities) {
    if (!replacements.has(row.id) || !row.scheduled_at) continue;
    const at = time(row.scheduled_at);
    if (externalSales.some(s => s.appointment_type === "discovery" && contact(s) === contact(row) &&
          (s.id === row.details?.google_sale_id || time(s.starts_at) === at)) ||
        tasks.some(t => t.lead_id === row.lead_id && t.appointment_type === "discovery" && time(t.due_at) === at)) continue;
    const lead = leads.find(l => l.id === row.lead_id);
    const owner = lead?.assigned_to || "";
    forecast.push({
      id:"calendly-" + row.id, client_id:row.client_id, lead_id:row.lead_id, title:lead?.name || "Discovery Calendly",
      due_at:row.scheduled_at, assigned_to:owner, appointment_type:"discovery", audience:"lead",
      appointment_status:"scheduled", description:null, is_priority:false, created_by:owner,
      completed_at:null, completed_by:null, created_at:row.created_at, updated_at:row.created_at,
    });
  }
  return forecast;
}
