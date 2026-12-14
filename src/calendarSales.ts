import type { GoogleEvent } from "./calendarGoogle";
import { googleSaleKey, saleHeld, saleStatus, undatedReason, saleDetails, type GoogleSale } from "./googleSales";
import type { Lead } from "./types";

export function indexCalendarSales(sales: GoogleSale[]) {
  const keys = new Map(sales.map(sale => [sale.google_key, sale]));
  const ids = new Map(sales.map(sale => [sale.google_event_id, sale]));
  // The key covers calendar copies, including the original occurrence of a moved series.
  // Legacy records can instead use the unique Google instance ID.
  return (event: GoogleEvent) => keys.get(googleSaleKey(event)) ?? ids.get(event.id);
}

export function googleAppointment(event: GoogleEvent, record?: GoogleSale) {
  const reason = record && undatedReason(record);
  const sale = record?.outcome === "excluded" && !reason ? undefined : record;
  const at = event.start?.dateTime || event.start?.date || "";
  const endAt = event.end?.dateTime || event.end?.date || event.start?.date || "";
  const duration = (Date.parse(endAt) - Date.parse(at)) / 60000;
  const label = sale && ({ discovery: "Discovery", demo: "Closing video", follow_up: "Follow-up" } as const)[sale.appointment_type];
  const status = sale && (sale.outcome === "pending"
    ? Date.parse(at) > Date.now() ? "Da svolgere" : "Da completare"
    : saleStatus(sale));
  return {
    at, endAt, label, status, sale, note: sale && saleDetails(sale),
    minutes: event.start?.dateTime && duration > 0 ? Math.round(duration) : null,
    changed: Boolean(sale && event.start?.dateTime && Date.parse(at) !== Date.parse(sale.starts_at)),
    title: sale?.contact_name || event.summary || "Impegno Google",
    subtitle: sale ? `${label} · ${status}` : "Google personale",
    kind: sale ? "crm" as const : "google" as const,
    state: reason === "postponed" || sale?.outcome === "rescheduled" ? "moved" as const
      : reason === "cancelled" || (sale?.outcome === "no_show" && sale.early_no_show) ? "cancelled" as const
      : sale?.outcome === "lost" ? "negative" as const
      : sale?.outcome === "won" ? "won" as const : sale?.outcome === "no_show" ? "absent" as const
      : sale && saleHeld(sale) ? "held" as const : undefined,
    skipAsNext: Boolean(sale && sale.outcome !== "pending"),
  };
}

// Read the booking form locally. The raw invitation and management URLs stay on Google.
export function bookingFields(event?: GoogleEvent) {
  const text = (event?.description || "").replace(/<br\s*\/?>|<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&");
  const calendly = /\bcalendly\.com\b/i.test(text);
  const center = calendly ? text.match(/^[ \t]*(?:nome del centro|nome centro|company name)[ \t]*:[ \t]*([^\r\n]+)/im)?.[1].trim() : undefined;
  const phone = calendly ? text.match(/^[ \t]*(?:numero di telefono|telefono|phone number)[ \t]*:[ \t]*([+\d ().-]+)/im)?.[1].trim() : undefined;
  const guests = event?.attendees?.filter(a => !a.self && !a.organizer && !a.resource && a.email) || [];
  const email = guests.length === 1 ? guests[0].email : undefined;
  const meet = [event?.hangoutLink, event?.location, text.match(/https:\/\/meet\.google\.com\/[a-z-]+/i)?.[0]]
    .find(url => url && /^https:\/\/meet\.google\.com\/[a-z0-9-]+(?:\?[^\s]*)?$/i.test(url));
  return { center, phone, email, meet, discovery: calendly && /\bdiscovery\b/i.test(text) };
}

export function nationalPhone(raw?: string | null) {
  const digits = (raw || "").replace(/\D/g, "").replace(/^00/, "");
  return digits.length > 10 ? digits.replace(/^39(?=[03])/, "") : digits;
}
const normalize = (raw?: string | null) => (raw || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// A match only suggests a link. The user must confirm before a pipeline can move.
export function suggestedBookingLead(leads: Lead[], fields: ReturnType<typeof bookingFields>) {
  const phone = nationalPhone(fields.phone);
  const name = normalize(fields.center);
  const matches = leads.filter(lead =>
    (phone.length >= 9 && nationalPhone(lead.phone) === phone) ||
    (fields.email && lead.email?.toLowerCase() === fields.email.toLowerCase()) ||
    (name.length >= 5 && normalize(lead.name) === name));
  return matches.length === 1 ? matches[0] : undefined;
}


export function suggestedType(event?: GoogleEvent): GoogleSale["appointment_type"] | "" {
  const title = event?.summary || "";
  const infer = (text: string) => /\bfollow[ -]?up\b/i.test(text) ? "follow_up" as const
    : /\bdiscovery\b/i.test(text) ? "discovery" as const
    : /\b(?:demo|closing)\b/i.test(text) ? "demo" as const : "";
  return infer(title) || (bookingFields(event).discovery ? "discovery" : infer((event?.description || "").split(/<br|\n/i)[0]));
}
