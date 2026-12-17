import { useState } from "react";
import CalendarSchedule, { type CalendarView, type DisplayEvent } from "../CalendarSchedule";
import { romeDay, romeStamp, romeToday } from "../dates";
import { canCopyMeet, type bookedDiscoveries } from "../settingDiscovery";
import "../calendar-appointments.css";

const day = 86_400_000;
function monday(date: string) {
  const noon = new Date(date + "T12:00:00Z");
  return noon.getTime() - (noon.getUTCDay() + 6) % 7 * day;
}

export default function SetterAgenda({ bookings, onOpen }: {
  bookings: ReturnType<typeof bookedDiscoveries>;
  onOpen: (leadId: string) => void;
}) {
  const [view, setView] = useState<CalendarView>(() => window.matchMedia("(max-width: 760px)").matches ? "agenda" : "week");
  const [week, setWeek] = useState(() => monday(romeToday()));
  const days = Array.from({ length: 7 }, (_, i) => new Date(week + i * day));
  const label = (date: Date) => date.toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" });
  const upcoming = bookings.find(lead => canCopyMeet(lead));
  const events: DisplayEvent[] = bookings.filter(lead => monday(romeDay(lead.discovery_at)) === week).map(lead => {
    const status = lead.discovery_status;
    const state = status === "held" ? "held" : status === "no_show" ? "absent" : status === "rescheduled" ? "moved" : undefined;
    const badge = state === "held" ? "Svolta" : state === "absent" ? "Non svolta" : state === "moved" ? "Riprogrammata" : undefined;
    return {
      id: lead.lead_id, at: lead.discovery_at, endAt: new Date(Date.parse(lead.discovery_at) + 30 * 60_000).toISOString(),
      title: lead.name || "Lead senza nome", subtitle: badge ? "Discovery · " + badge : "Discovery",
      kind: "crm", state, badge, skipAsNext: state === "absent" || state === "held",
      onOpen: () => onOpen(lead.lead_id),
    };
  });

  return <section className="calendar-page setter-agenda" aria-label="Calendario delle mie discovery">
    {upcoming && <button type="button" className="setter-upcoming" onClick={() => onOpen(upcoming.lead_id)}>
      <span>Prossima discovery · {romeStamp(upcoming.discovery_at)}</span>
      <strong>{upcoming.name || "Lead senza nome"} →</strong>
    </button>}
    <header className="calendar-compact-bar">
      <div aria-live="polite"><b>{label(days[0])} – {label(days[6])} {days[6].getUTCFullYear()}</b>
        <span> · {events.length} discovery</span></div>
      <div className="calendar-navigation" role="group" aria-label="Navigazione calendario">
        <button type="button" aria-label="Settimana precedente" onClick={() => setWeek(week - 7 * day)}>‹</button>
        <button type="button" onClick={() => setWeek(monday(romeToday()))}>Oggi</button>
        <button type="button" aria-label="Settimana successiva" onClick={() => setWeek(week + 7 * day)}>›</button>
      </div>
      <div className="calendar-views" role="group" aria-label="Vista calendario">
        <button type="button" aria-pressed={view === "week"} onClick={() => setView("week")}>Settimana</button>
        <button type="button" aria-pressed={view === "agenda"} onClick={() => setView("agenda")}>Agenda</button>
      </div>
    </header>
    {events.length ? <CalendarSchedule days={days} events={events} view={view} onViewChange={setView} />
      : <p className="notice">Non hai discovery in programma questa settimana.</p>}
  </section>;
}
