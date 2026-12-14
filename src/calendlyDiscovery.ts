import type { GoogleEvent } from "./calendarGoogle";
import { bookingFields, nationalPhone, indexCalendarSales } from "./calendarSales";
import type { GoogleSale } from "./googleSales";
import type { Lead, LeadActivity, SalesTask } from "./types";

export type BookingRow = Pick<LeadActivity, "lead_id" | "scheduled_at" | "details">;
type Match = { event: GoogleEvent; lead: Lead; invitee: string; automatic: boolean };
const email = (value: unknown) => typeof value === "string" ? value.trim().toLowerCase() : "";
const name = (value: unknown) => email(value).replace(/[^\p{L}\p{N}]/gu, "");
const phone = (value: unknown) => typeof value === "string" ? nationalPhone(value) : "";

// Leggiamo solo gli ID dai link. Non inviamo descrizioni o URL di gestione al CRM.
function identifiers(description: string) {
  const invitees = new Set<string>(), events = new Set<string>();
  for (const match of description.matchAll(/https:\/\/(?:www\.)?calendly\.com\/(?:cancellations|reschedulings)\/([\w-]+)/gi)) {
    invitees.add(match[1]);
  }
  for (const match of description.matchAll(/https:\/\/api\.calendly\.com\/scheduled_events\/([\w-]+)(?:\/invitees\/([\w-]+))?/gi)) {
    events.add(match[1]);
    if (match[2]) invitees.add(match[2]);
  }
  return { invitees, events };
}

export function matchCalendly(events: GoogleEvent[], bookings: BookingRow[], leads: Lead[], sales: GoogleSale[], tasks: SalesTask[]) {
  const saleFor = indexCalendarSales(sales);
  const leadById = new Map(leads.map(l => [l.id, l]));
  const matches: Match[] = [];
  for (const event of events) {
    const start = event.start?.dateTime;
    const record = saleFor(event);
    if (!start || event.originalStartTime || !event.description || !/\bcalendly\.com\b/i.test(event.description) ||
        (record && (record.lead_id || record.outcome !== "pending" || record.appointment_type !== "discovery")) ||
        tasks.some(t => t.google_event_id === event.id)) continue;
    const ids = identifiers(event.description);
    const fields = bookingFields(event);
    const number = phone(fields.phone), guest = email(fields.email), center = name(fields.center);
    const sameContact = (tel: unknown, mail: unknown) =>
      (number.length >= 9 && number === phone(tel)) || Boolean(guest && guest === email(mail));
    const multipleGuests = (event.attendees?.filter(a => !a.self && !a.organizer && !a.resource).length || 0) > 1;
    const owners = new Set(leads.filter(l => sameContact(l.phone, l.email)).map(l => l.id));
    const candidates: Match[] = [];
    for (const row of bookings) {
      const lead = leadById.get(row.lead_id);
      const b = row.details?.prenotazione as Record<string, unknown> | undefined;
      if (!lead || !b || row.details?.calendly_inactive === true || typeof b.invitee_uuid !== "string" ||
          !row.scheduled_at || Date.parse(row.scheduled_at) !== Date.parse(start)) continue;
      const exact = ids.invitees.has(b.invitee_uuid) || ids.events.has(String(b.scheduled_event_uuid));
      const contact = sameContact(b.telefono_calendly, b.email) || sameContact(lead.phone, lead.email);
      const named = center.length >= 5 && [name(lead.name), name(b.centro_calendly)].includes(center);
      if (!exact && !contact && !named) continue;
      const conflict = multipleGuests || [...ids.invitees].some(id => id !== b.invitee_uuid) ||
        [...ids.events].some(id => id !== b.scheduled_event_uuid) || [...owners].some(id => id !== lead.id) ||
        (guest && email(b.email) && guest !== email(b.email)) ||
        (number.length >= 9 && phone(b.telefono_calendly).length >= 9 && number !== phone(b.telefono_calendly));
      const verified = exact || (contact && (fields.discovery || /\bdiscovery\b/i.test(event.summary || "")));
      candidates.push({event, lead, invitee: b.invitee_uuid,
        automatic: Boolean(verified && !conflict && !row.details?.calendly_historical && b.riconosciuto_da === "telefono" &&
          (!row.details?.google_sale_id || row.details.google_sale_id === record?.id))});
    }
    if (candidates.length === 1) {
      const match = candidates[0];
      if (tasks.some(t => t.lead_id === match.lead.id && t.appointment_type === "discovery" &&
          t.appointment_status !== "cancelled" && Date.parse(t.due_at) === Date.parse(start))) continue;
      matches.push(match);
    }
  }
  // Anche il verso opposto deve essere univoco. Due copie richiedono conferma.
  const seen = new Map<string, Match>();
  for (const match of matches) {
    const other = seen.get(match.invitee);
    if (other) other.automatic = match.automatic = false;
    seen.set(match.invitee, match);
  }
  return matches;
}
