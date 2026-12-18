import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { CalendarState } from "./calendarOutcomes";
import { romeDay } from "./dates";
import { compareAgendaTimes, layoutIntervals, nextTimedEvent, romeMinutes } from "./calendarLayout";

export type DisplayEvent = {
  id: string;
  at: string;
  endAt: string;
  title: string;
  subtitle: string;
  kind: "crm" | "google" | "owner";
  state?: CalendarState;
  badge?: string;
  movedTo?: string;
  observerType?: string;
  recorded?: boolean;
  call?: ReturnType<typeof import("./fathomCalendar").callInfo>;
  allDay?: boolean;
  skipAsNext?: boolean;
  onOpen: () => void;
};

const hourHeight = 100;
const labelWidth = 64;
const timeFormat = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" });

function untilNext(minutes: number) {
  if (minutes === 0) return "adesso";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `tra ${hours ? `${hours} h${rest ? ` ${rest} min` : ""}` : `${rest} min`}`;
}

const signs: Record<CalendarState, string> = { won: "✓", held: "✓", negative: "×", absent: "×", cancelled: "⊘", moved: "↻" };

export function EventButton({ event, compact = false }: { event: DisplayEvent; compact?: boolean }) {
  const time = event.allDay ? "Tutto il giorno" : timeFormat.format(new Date(event.at));
  return <button type="button" className={`schedule-event ${event.kind}${compact ? " compact" : ""}`}
    data-state={event.state} data-rebooked={event.movedTo ? true : undefined} onClick={event.onOpen} title={[event.title, event.subtitle, event.recorded && "Fathom"].filter(Boolean).join(" · ")} aria-label={`${time} · ${event.title} · ${event.subtitle}${event.recorded ? " · Fathom" : ""}`}>
    <span className="calendar-time-row">
      <time dateTime={event.at}>{time}</time>
      {event.observerType ? <span className="observer-result">{event.observerType} · {event.badge}</span>
        : event.state && event.badge && <span className="calendar-result">
        <span aria-hidden="true">{signs[event.state]}</span>
        <span>{compact ? event.badge.split(" · ")[0] : event.badge}</span>
      </span>}
    </span>
    <b>{event.recorded && <svg className="fathom-play" aria-hidden="true" width="13" height="13" viewBox="0 0 16 16">
      <circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M6 4.5v7L12 8Z" fill="white"/>
    </svg>}{event.title}</b>
    {event.movedTo && <span className="calendar-moved-time">{event.movedTo}</span>}
    {!compact && event.observerType && event.subtitle.split(" · ")[2] && <small>{event.subtitle.split(" · ")[2]}</small>}
    {!compact && !event.observerType && <small>{event.badge ? event.subtitle.split(" · ")[0] : event.subtitle}</small>}
  </button>;
}

export type CalendarView = "week" | "agenda";
export default function CalendarSchedule({ days, events, onCreate, view, onViewChange }: {
  days: Date[];
  events: DisplayEvent[];
  onCreate?: (date: Date) => void;
  view: CalendarView;
  onViewChange: (view: CalendarView) => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      window.clearTimeout(timer);
      const instant = new Date();
      setNow(instant);
      timer = window.setTimeout(tick, 60_000 - instant.getTime() % 60_000);
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const today = romeDay(now);
  const nowIso = now.toISOString();
  const nowLabel = timeFormat.format(now);
  const forDay = (day: string) => events.filter(event => {
    const start = event.allDay ? event.at.slice(0, 10) : romeDay(event.at);
    // Google all-day end dates are exclusive, as are timed midnight endings.
    const end = event.allDay ? event.endAt.slice(0, 10) : romeDay(new Date(Date.parse(event.endAt) - 1));
    return start <= day && (event.allDay ? day < end : day <= end);
  });
  const week = days.map(date => {
    const day = romeDay(date);
    const dailyEvents = forDay(day).sort(compareAgendaTimes);
    const placed = layoutIntervals(dailyEvents.filter(event => !event.allDay).map(event => {
      const start = romeDay(event.at) < day ? 0 : romeMinutes(event.at);
      const end = romeDay(event.endAt) > day ? 1440 : romeMinutes(event.endAt);
      return { ...event, start, end: Math.min(1440, Math.max(start + 30, end)) };
    }));
    const lanes = Math.max(1, ...placed.map(event => event.columns));
    const badgeWidth = placed.map(event => event.observerType ? 206 * event.columns : event.movedTo ? 184 * event.columns : (event.badge?.split(" · ")[0].length || 0) > 16 ? 174 * event.columns : 0);
    return { day, date, dailyEvents, placed, lanes, minWidth: Math.max(152, lanes * 112, ...badgeWidth) };
  });
  const todaySchedule = week.find(day => day.day === today);
  const nowMinute = todaySchedule ? romeMinutes(nowIso) : null;
  const nowHour = nowMinute === null ? null : Math.floor(nowMinute / 60);
  const next = todaySchedule ? nextTimedEvent(todaySchedule.dailyEvents, now) : null;
  const timedEvents = week.flatMap(({ placed }) => placed);
  const startHour = Math.min(8, nowHour ?? 8, ...timedEvents.map(event => Math.floor(event.start / 60)));
  const viewport = useRef<HTMLDivElement>(null);
  const lastGrid = useRef<{ week: string; startHour: number }>();
  const weekKey = week[0]?.day;
  useLayoutEffect(() => {
    // Se arriva un evento più mattiniero, mantieni in vista la stessa ora.
    const grid = viewport.current, previous = lastGrid.current;
    if (grid && grid.scrollTop > 0 && previous && previous.week === weekKey) {
      grid.scrollTop += (previous.startHour - startHour) * hourHeight;
    }
    lastGrid.current = grid ? { week: weekKey, startHour } : undefined;
  }, [weekKey, startHour, view]);
  const endHour = Math.max(20, nowHour === null ? 20 : nowHour + 1, ...timedEvents.map(event => Math.ceil(event.end / 60)));
  const hours = Array.from({ length: endHour - startHour + 1 }, (_, index) => startHour + index);
  const positionAt = (minute: number) => (minute / 60 - startHour) * hourHeight;
  const weekStyle = {
    minWidth: week.reduce((sum, day) => sum + day.minWidth, labelWidth),
    "--schedule-columns": `${labelWidth}px ${week.map(({ minWidth }) => `minmax(${minWidth}px, 1fr)`).join(" ")}`,
    "--schedule-hour": `${hourHeight}px`,
  } as CSSProperties;

  return <>
    {todaySchedule && <div className="schedule-now-summary">
      <span className="schedule-now-clock">Ora <time dateTime={nowIso}>{nowLabel}</time></span>
      {next && <span>Prossimo impegno alle <time dateTime={next.at}>{timeFormat.format(new Date(next.at))}</time> · {untilNext(next.minutes)}</span>}
    </div>}
    {view === "agenda" ? <div className="schedule-agenda">
      {week.map(({ day, date, dailyEvents }) => <section key={day} className={day === today ? "today" : undefined}>
        <header>
          <b>{date.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}</b>
          {onCreate && <button className="btn" type="button" onClick={() => onCreate(date)} aria-label={"+ Appuntamento " + date.toLocaleDateString("it-IT")}>+<span> Appuntamento</span></button>}
        </header>
        {dailyEvents.map(event => <div key={event.id}><EventButton event={event} /></div>)}
        {!dailyEvents.length && <p className="muted">Nessun appuntamento</p>}
      </section>)}
    </div> : <div ref={viewport} className="schedule-scroll" style={{ overflowAnchor: "none" }}>
      <div className="schedule-week" style={weekStyle}>
        <div className="schedule-head">
          <div className="schedule-zone">Roma</div>
          {week.map(({ day, date, lanes, dailyEvents }) => <header key={day} className={day === today ? "today" : ""}>
            <span>{date.toLocaleDateString("it-IT", { weekday: "short" })}</span>
            <b>{date.getDate()}</b>
            {onCreate && <button type="button" onClick={() => onCreate(date)} aria-label={`Aggiungi il ${date.toLocaleDateString("it-IT")}`}>+</button>}
            {lanes > 2 && <button type="button" className="schedule-dense-link" onClick={() => onViewChange("agenda")}>Vedi {dailyEvents.length} eventi in agenda</button>}
            {dailyEvents.filter(event => event.allDay).map(event => <div key={event.id}><EventButton event={event} /></div>)}
          </header>)}
        </div>
        <div className="schedule-grid" style={{ height: (endHour - startHour) * hourHeight }}>
          <div className="schedule-hours">
            {hours.map(hour => <span key={hour} style={{ top: positionAt(hour * 60) }}>{String(hour).padStart(2, "0")}:00</span>)}
          </div>
          {week.map(({ day, placed }) => <div className="schedule-day" key={day}>
            {placed.map(event => <div className="schedule-position" key={event.id} style={{
              top: positionAt(event.start),
              height: positionAt(event.end) - positionAt(event.start),
              left: `${event.column * 100 / event.columns}%`,
              width: `${100 / event.columns}%`,
            }}>
              <EventButton event={event} compact={event.end - event.start <= 30} />
            </div>)}
            {day === today && nowMinute !== null && <div className="schedule-now-line" style={{ top: positionAt(nowMinute) }} aria-hidden="true">
              <span>{nowLabel}</span>
            </div>}
          </div>)}
        </div>
      </div>
    </div>}
  </>;
}
