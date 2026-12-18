import type { Lead } from "./types";
import { bookingFields, googleAppointment, nationalPhone } from "./calendarSales";
import type { GoogleEvent } from "./calendarGoogle";
import type { GoogleSale } from "./googleSales";
import { instantlyHistoryNote, splitNoteHistory } from "./leadNotes";

export const formatDateTime = (iso: string) => new Intl.DateTimeFormat("it-IT", {
  weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome",
}).format(new Date(iso));

type Props = {
  at: string; minutes: number | null; status: string; assigned?: string | null; host?: string | null;
  lead?: Lead | null; note?: string | null; showNotes?: boolean;
};

export function AppointmentFacts({ at, minutes, status, assigned, host, lead, note, showNotes = true }: Props) {
  const notes = !showNotes ? [] : splitNoteHistory(lead?.notes || "").filter(entry => !instantlyHistoryNote(entry));
  return <>
    <div><dt>Quando</dt><dd>{formatDateTime(at)}</dd></div>
    <div><dt>Durata</dt><dd>{minutes ? `${minutes} minuti` : "Non indicata"}</dd></div>
    <div><dt>Esito</dt><dd>{status}</dd></div>
    <div><dt>Assegnato a</dt><dd>{assigned || "Non assegnato"}</dd></div>
    {host && <div><dt>Conduce</dt><dd>{host}</dd></div>}
    {lead && <div className="calendar-fact-full"><dt>Lead</dt><dd>
      <b>{lead.name || "Senza nome"}</b>
      {lead.phone && <small>{lead.phone}</small>}
      {lead.email && <small>{lead.email}</small>}
    </dd></div>}
    {note && <div className="calendar-fact-full"><dt>Dettagli</dt><dd>{note}</dd></div>}
    {!!notes.length && <div className="calendar-fact-full"><dt>Note del lead</dt>
      <dd><details><summary>{notes.length === 1 ? "Mostra nota" : `Mostra ${notes.length} note`}</summary>
        {notes.map((text, i) => <p key={i}>{text}</p>)}
      </details></dd></div>}
  </>;
}

export function GoogleAppointmentFacts({ event, sale, lead, loading, showNotes, status }: {
  event: GoogleEvent; sale: GoogleSale; status?: string; lead?: Lead; loading: boolean; showNotes?: boolean;
}) {
  const info = googleAppointment(event, sale);
  const { center, phone, email, meet } = bookingFields(event);
  const differentPhone = phone && nationalPhone(phone) !== nationalPhone(lead?.phone);
  const booking = [event.summary !== info.title && event.summary, center !== info.title && center !== lead?.name && center,
    differentPhone && phone, email !== lead?.email && email].filter(Boolean);
  return <>
    <AppointmentFacts at={info.at} minutes={info.minutes} status={status || info.status || "Da verificare"} assigned={sale.assigned_to}
      host={event.organizer?.displayName || event.organizer?.email}
      lead={lead} note={info.note} showNotes={showNotes} />
    {!lead && <div className="calendar-fact-full"><dt>Lead</dt><dd>{!sale.lead_id ? "Nessun lead collegato"
      : loading ? "Caricamento…" : "Lead collegato non disponibile"}</dd></div>}
    {!!booking.length && <div className="calendar-fact-full"><dt>Prenotazione Google</dt>
      <dd>{booking.map((line, i) => <small key={i}>{line}</small>)}</dd></div>}
    {sale.next_action_at && <div className="calendar-fact-full"><dt>{sale.outcome === "closing_booked" ? "Demo" : "Prossimo passo"}</dt><dd>{formatDateTime(sale.next_action_at)}</dd></div>}
    {info.changed && <div className="calendar-fact-full"><dt>Orario da allineare</dt>
      <dd>Nel registro vendite risulta {formatDateTime(sale.starts_at)}. Verifica il nuovo orario in «Modifica vendita».</dd></div>}
    {meet && <div className="calendar-fact-full"><dt>Videocall</dt><dd><a className="btn small" href={meet} target="_blank" rel="noopener noreferrer">Apri Google Meet</a></dd></div>}
    {event.location && event.location !== meet && <div className="calendar-fact-full"><dt>Luogo</dt><dd>{event.location}</dd></div>}
    {event.description && <div className="calendar-fact-full"><dt>Google Calendar</dt><dd>
      <details><summary>Descrizione originale</summary>{event.description}</details>
    </dd></div>}
  </>;
}
