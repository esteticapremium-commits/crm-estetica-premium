import { matchesOperatorAssignment, type SettingEntry } from "../settingSelection";
import { canScheduleDiscovery, canConfirmDiscovery, quickDays, romeAppointmentTime, type SlotStatus } from "../settingDiscovery";
import { DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useDraggable, useDroppable,
  useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { AppointmentTime } from "../AppointmentFields";
import LeadDateTimePicker from "../LeadDateTimePicker";
import { withTimeout } from "../async";
import { leadSearchMatcher } from "../leadSearch";
import { romeStamp, romeToday } from "../dates";
import { reportRange } from "../dailySales";
import { matchesSetterQueue, setterWorkQueue, setterColumns as columns, type SetterQueueFilter, type SetterStage } from "../setterQueue";
import { supabase } from "../supabaseClient";
import SetterInstructions from "./SetterInstructions";
import SetterLeadNotes from "./SetterLeadNotes";
import "./Setter.css";
import "./SettingSelection.css";

const outcomes = {
  answered: "Ha risposto",
  no_answer: "Non risponde",
  not_interested: "Non interessato",
} as const;
type Outcome = keyof typeof outcomes;
type SetterAction = Outcome | "book";
type SetterLead = {
  database_contact?: boolean;
  lead_id: string; name: string | null; phone: string | null; email: string | null; source: string | null;
  setter_id: string; setter_name: string; seller_name: string; state: SetterStage;
  last_outcome: Outcome | null; callback_at: string | null; note: string | null;
  discovery_at: string | null; discovery_status: string | null;
};
type SetterTotals = { contacts: number; answered: number; booked: number; held: number };
type Workspace = { queue: SetterLead[]; totals: SetterTotals };

const errorMessage = (reason: unknown) => typeof reason === "object" && reason && "message" in reason
  ? String(reason.message) : "Operazione non riuscita. Riprova.";

async function setterCalendarRequest(body: Record<string, unknown>) {
  const { data, error } = await withTimeout(supabase.functions.invoke("setter-calendar-booking", { body }), 25_000);
  if (error) {
    const response = error.context as Response | undefined;
    const details = await response?.json?.().catch(() => undefined);
    throw Object.assign(new Error(details?.error || "Google Calendar non è raggiungibile. Riprova."), {
      occupied: details?.available === false,
    });
  }
  return data as { booked?: boolean; available?: boolean };
}

async function readSetterWorkspace(clientId: string, from: string, to: string, setterId: string | null = null) {
  const { data, error } = await withTimeout(supabase.rpc(setterId ? "get_setter_workspace" : "setting_operator_workspace", {
    p_client_id: clientId, p_setter_id: setterId, p_from: from, p_to: to,
  }));
  if (error) throw error;
  return data as Workspace;
}

type SetterProps = { clientId: string } & (
  | { admin: false; monitorId?: never; entries?: never }
  | { admin: true; monitorId: string; entries: SettingEntry[] }
);

export default function Setter({ clientId, admin, monitorId, entries }: SetterProps) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [lastUpdated, setLastUpdated] = useState(0);
  const [period, setPeriod] = useState<"today" | "week" | "month">("today");
  const [metricsOpen, setMetricsOpen] = useState(false);
  const metricsId = useId();
  const [filter, setFilter] = useState<SetterQueueFilter>("all");
  const [mobileColumn, setMobileColumn] = useState<SetterStage>("new");
  const [search, setSearch] = useState("");
  const [activeLeadId, setActiveLeadId] = useState<string>();
  const [dragLead, setDragLead] = useState<SetterLead>();
  const [moving, setMoving] = useState(false);
  const [startWithBooking, setStartWithBooking] = useState(false);
  const movingRef = useRef(false);
  const dragSensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const [workFeedback, setWorkFeedback] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const version = useRef(0);
  const workedInSequence = useRef(new Set<string>());

  const today = romeToday();
  const dates = period === "today" ? { from: today, to: today } : reportRange(today, period);
  const { from, to } = dates;
  const now = lastUpdated || Date.now();
  const totals = loading ? undefined : workspace?.totals;
  const activeLead = workspace?.queue.find(lead => lead.lead_id === activeLeadId);

  const load = useCallback(async (quiet = false) => {
    const request = ++version.current;
    if (!quiet) setLoading(true);
    setError("");
    try {
      const workspace = await readSetterWorkspace(clientId, from, to, monitorId);
      if (admin) {
        const assignments = new Map(entries.map(entry => [entry.lead_id, entry]));
        workspace.queue = workspace.queue.filter(item =>
          matchesOperatorAssignment(monitorId, item, assignments.get(item.lead_id)));
      }
      if (version.current === request) {
        setWorkspace(workspace);
        setLastUpdated(Date.now());
      }
    } catch (reason) {
      if (version.current === request) setError(`Aggiornamento non riuscito. ${errorMessage(reason)}`);
    } finally {
      if (version.current === request) setLoading(false);
    }
  }, [clientId, from, to, admin, monitorId, entries]);

  useEffect(() => { void load(); return () => { version.current += 1; }; }, [load]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible" && !movingRef.current) void load(true); };
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [admin, load]);
  const shown = useMemo(() => {
    const matchesSearch = leadSearchMatcher(search);
    return (workspace?.queue || []).filter(lead => {
      if (!matchesSearch(lead)) return false;
      return matchesSetterQueue(lead, filter, today, now);
    });
  }, [workspace, search, filter, today, now]);
  const grouped = columns.map(([id, title]) => ({ id, title, leads: shown.filter(lead => lead.state === id) }));

  const searching = Boolean(search.trim());
  const showWorkQueue = filter === "priority" && !searching;
  const priorityGroups = setterWorkQueue(workspace?.queue || [], today, now);

  function openLead(id: string, booking = false) {
    workedInSequence.current.clear();
    setWorkFeedback("");
    setStartWithBooking(booking);
    setActiveLeadId(id);
  }

  async function moveLead(event: DragEndEvent) {
    setDragLead(undefined);
    if (admin || movingRef.current || !event.over) return;
    const lead = workspace?.queue.find(item => item.lead_id === event.active.id);
    const target = event.over.data.current?.stage as SetterStage | undefined;
    if (!lead || !target || lead.state === target || lead.state === "booked") return;
    if (target === "booked") {
      if (lead.state === "not_interested") {
        setError("Sposta prima il contatto tra quelli da lavorare per fissare una Discovery.");
        return;
      }
      setError("");
      openLead(lead.lead_id, true);
      return;
    }
    movingRef.current = true;
    setMoving(true);
    setError("");
    const originalStage = lead.state;
    const queueBefore = workspace?.queue ?? [];
    ++version.current;
    setWorkspace(current => current && { ...current, queue: [
      { ...lead, state: target, callback_at: target === "follow_up" ? lead.callback_at : null },
      ...current.queue.filter(item => item.lead_id !== lead.lead_id),
    ] });
    setMobileColumn(target);
    try {
      const { error } = await withTimeout(supabase.rpc("move_setter_contact", {
        p_client_id: clientId, p_contact_id: lead.lead_id,
        p_database_contact: Boolean(lead.database_contact), p_from: originalStage, p_to: target,
      }));
      if (error) throw error;
      setWorkFeedback(`${lead.name || "Lead"} · ${columns.find(([id]) => id === target)?.[1]}`);
    } catch (reason) {
      setWorkspace(current => current && { ...current, queue: queueBefore });
      setMobileColumn(originalStage);
      await load(true);
      setError(`Spostamento da verificare. ${errorMessage(reason)}`);
    } finally {
      movingRef.current = false;
      setMoving(false);
      setLoading(false);
    }
  }

  function renderLeadCard(lead: SetterLead, draggable = false) {
    return <SetterCard key={lead.lead_id} lead={lead} admin={admin} now={now}
      draggable={draggable && lead.state !== "booked" && !moving} onOpen={() => openLead(lead.lead_id)}
      onBook={!admin && canScheduleDiscovery(lead.state) ? () => openLead(lead.lead_id, true) : undefined} />;
  }

  const firstMatchingColumn = searching && !grouped.some(column => column.id === mobileColumn && column.leads.length)
    ? grouped.find(column => column.leads.length)?.id
    : undefined;
  const visibleColumn = firstMatchingColumn ?? mobileColumn;

  const metrics = (
    <section className="panel setter-metrics" aria-label="KPI setter" data-mobile-expanded={metricsOpen}>
      <button className="btn setter-metrics-toggle" type="button" aria-expanded={metricsOpen} aria-controls={metricsId}
        onClick={() => setMetricsOpen(open => !open)}>
        <b>KPI setter</b><span aria-hidden="true">{metricsOpen ? "−" : "+"}</span>
      </button>
      <div className="setter-metrics-body" id={metricsId}>
        <div className="setter-tools">
          <h2>KPI setter</h2>
          <button className="btn" type="button" disabled={loading} onClick={() => void load()}>Aggiorna</button>
          <label>Periodo <select value={period} onChange={event => setPeriod(event.target.value as typeof period)}><option value="today">Oggi</option><option value="week">Settimana</option><option value="month">Mese</option></select></label>
        </div>
        <div className="setter-metric-grid">
          {([["contacts", "Tentativi telefonici"], ["answered", "Risposte"], ["booked", "Discovery prenotate"], ["held", "Discovery svolte"]] as const).map(([id, label]) =>
            <article key={id}><span>{label}</span><strong>{totals?.[id] ?? "—"}</strong></article>)}
        </div>
      </div>
    </section>
  );

  return <div className="page setter-page setter-operator">
    {!admin && <header className="setter-heading">
      <div><h1>Pipeline Setting</h1></div>
      <div className="setter-tools"><SetterInstructions /></div>
    </header>}
    {error && <p className="notice err" role="alert">{error}</p>}
    {admin && metrics}
    <div className="setter-pipeline-toolbar" aria-label="Strumenti pipeline setter">
      <span className="setter-lead-total" role="status">{workspace ? `${workspace.queue.length} lead ${workspace.queue.length === 1 ? "assegnato" : "assegnati"}` : "Lead assegnati"}</span>
      <input type="search" aria-label="Cerca lead" placeholder="Cerca lead…" value={search} onChange={event => setSearch(event.target.value)} />
      <label>Vista<select value={filter} onChange={event => {
        setFilter(event.target.value === "priority" ? "priority" : "all");
        setMobileColumn("new");
      }}>
        <option value="all">Pipeline</option><option value="priority">Da fare adesso</option>
      </select></label>
    </div>
    {!activeLead && workFeedback && <p className="setter-work-feedback" role="status">{workFeedback}</p>}
    {loading && !workspace && <p role="status">Caricamento postazione…</p>}
    {workspace && (showWorkQueue ? <div className="setter-work-queue">
      {priorityGroups.every(group => !group.leads.length) && <p className="muted">Nessun richiamo in scadenza e nessun nuovo lead.</p>}
      {priorityGroups.filter(group => group.leads.length).map(group =>
        <section className="panel setter-column" key={group.id} aria-label={group.title}>
          <h3>{group.title} <span>{group.leads.length}</span></h3>
          {group.leads.map(lead => renderLeadCard(lead))}
        </section>
      )}
    </div> : <DndContext sensors={dragSensors} onDragStart={event => {
      setDragLead(workspace.queue.find(lead => lead.lead_id === event.active.id));
    }} onDragEnd={event => void moveLead(event)} onDragCancel={() => setDragLead(undefined)}>
      <div className="setter-mobile-stages" role="group" aria-label="Colonne della postazione">
        {grouped.map(({ id, title, leads }) => <SetterStageTab key={id} stage={id} title={title}
          count={leads.length} active={visibleColumn === id} droppable={!admin && !moving}
          disabled={searching && !leads.length && visibleColumn !== id} onSelect={() => setMobileColumn(id)} />)}
      </div>
      <div className="setter-board">
        {grouped.map(({ id, title, leads }) => <SetterDropColumn key={id} stage={id} title={title}
          active={id === visibleColumn} count={leads.length} disabled={admin || moving}>
          {leads.length ? leads.map(lead => renderLeadCard(lead, !admin)) : <p className="muted">Nessun lead in questa colonna.</p>}
        </SetterDropColumn>)}
      </div>
      <DragOverlay>{dragLead && <div className="setter-card setter-drag-preview">{dragLead.name || "Lead senza nome"}</div>}</DragOverlay>
    </DndContext>)}
    {!admin && metrics}
    {activeLead && <SetterLeadDialog key={activeLead.lead_id} clientId={clientId} lead={activeLead} admin={admin} feedback={workFeedback} startBooking={startWithBooking}
      onClose={() => { setActiveLeadId(undefined); setWorkFeedback(""); }}
      onSaved={bookedAt => {
        workedInSequence.current.add(activeLead.lead_id);
        const next = priorityGroups.flatMap(group => group.leads).find(lead => !workedInSequence.current.has(lead.lead_id));
        setWorkFeedback(`${bookedAt ? "Discovery prenotata con Ettore · " + romeStamp(bookedAt) : "Esito salvato"} · ${activeLead.name || "Lead"}`);
        setStartWithBooking(false);
        setActiveLeadId(next?.lead_id);
        void load(true);
      }} />}
  </div>;
}

function CalendarIcon() {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-9 3v5m-2.5-2.5h5"/>
  </svg>;
}

function SetterCard({ lead, admin, now, draggable, onOpen, onBook }: {
  lead: SetterLead; admin: boolean; now: number; draggable: boolean; onOpen: () => void; onBook?: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: lead.lead_id, disabled: !draggable,
  });
  return <article ref={setNodeRef} className="setter-card" data-stage={lead.state}
    data-draggable={draggable} data-dragging={isDragging} {...(draggable ? listeners : undefined)}>
    <button ref={setActivatorNodeRef} type="button" className="setter-card-main"
      {...(draggable ? attributes : undefined)} onClick={onOpen}>
      <strong>{lead.name || "Lead senza nome"}</strong>
      {lead.phone && <small>{lead.phone}</small>}
      {lead.source && <small>{lead.source}</small>}
      {lead.discovery_at && <small>Discovery · {romeStamp(lead.discovery_at)}</small>}
      {lead.callback_at && <small className={Date.parse(lead.callback_at) < now ? "setter-overdue" : ""}>Richiamo · {romeStamp(lead.callback_at)}</small>}
      {lead.last_outcome && <small>{outcomes[lead.last_outcome]}</small>}
    </button>
    {!admin && <div className="setter-card-actions" onMouseDown={event=>event.stopPropagation()}
      onTouchStart={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()}>
    {lead.phone && <a className="btn small primary"
      onClick={onOpen}
      href={`tel:${lead.phone.replace(/[^\d+*#,;]/g, "")}`}>Chiama</a>}
    {onBook && <button className="btn small setter-card-book" type="button" aria-haspopup="dialog"
      aria-label={`Prenota discovery con ${lead.name || lead.phone || "questo lead"}`} onClick={onBook}>
      <CalendarIcon/> Prenota
    </button>}
    </div>}
  </article>;
}

function SetterDropColumn({ stage, title, active, count, disabled, children }: {
  stage: SetterStage; title: string; active: boolean; count: number;
  disabled: boolean; children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage, data: { stage }, disabled });
  return <section ref={setNodeRef} className="panel setter-column" id={`setter-column-${stage}`}
    aria-label={title} data-stage={stage} data-mobile-active={active} data-drop-target={isOver}>
    <h3><i aria-hidden="true" />{title} <span>{count}</span></h3>
    <div className="setter-column-cards">{children}</div>
  </section>;
}

function SetterStageTab({ stage, title, count, active, droppable, disabled, onSelect }: {
  stage: SetterStage; title: string; count: number; active: boolean;
  droppable: boolean; disabled: boolean; onSelect: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `mobile-${stage}`, data: { stage }, disabled: !droppable });
  return <button ref={setNodeRef} className="btn" type="button" aria-label={`${title}, ${count} lead`}
    aria-pressed={active} disabled={disabled} data-drop-target={isOver}
    aria-controls={`setter-column-${stage}`} onClick={onSelect}>
    <span>{title}</span><b>{count}</b>
  </button>;
}

function SetterLeadDialog({ clientId, lead, admin, feedback, startBooking, onClose, onSaved }: {
  clientId: string; lead: SetterLead; admin: boolean; feedback: string; startBooking: boolean; onClose: () => void; onSaved: (bookedAt: string | null) => void;
}) {
  const workAllowed = !admin && lead.state !== "booked";
  const [action, setAction] = useState<SetterAction | "">(startBooking ? "book" : "");
  const [time, setTime] = useState("");
  const [skipCall, setSkipCall] = useState(false);
  const [unsavedNote, setUnsavedNote] = useState(false);
  const [showCallback, setShowCallback] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [slot, setSlot] = useState<{ time: string; status: SlotStatus; message?: string }>();
  const [check, setCheck] = useState(0);
  const formId = useId();
  const schedule = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const request = useRef<string>();
  const canBook = workAllowed && canScheduleDiscovery(lead.state);
  const isBooking = canBook && action === "book";
  const needsCallbackTime = showCallback && (action === "answered" || action === "no_answer");
  const timeRequired = isBooking || needsCallbackTime;
  const slotStatus = slot?.time === time ? slot.status : "checking";
  const timeMs = isBooking ? romeAppointmentTime(time) : Date.parse(time);
  const validFutureTime = timeMs > Date.now();
  const readyToSave = action === "book" ? canBook && canConfirmDiscovery(lead.state, time, slot)
    : Boolean(action) && (!timeRequired || validFutureTime);

  function changeBookingTime(value: string) {
    if (busy || value === time) return;
    setTime(value); setSlot(undefined); setError(""); request.current = undefined;
  }

  useEffect(() => {
    if (!isBooking || !validFutureTime) return;
    let active = true;
    setSlot({ time, status: "checking" });
    setterCalendarRequest({
      action: "availability", contactId: lead.lead_id, databaseContact: Boolean(lead.database_contact),
      start: new Date(timeMs).toISOString(),
    }).then(result => {
      if (active) setSlot({ time, status: result.available === true ? "free" : result.available === false ? "occupied" : "error" });
    }).catch(reason => {
      if (active) setSlot({ time, status: "error", message: errorMessage(reason) });
    });
    return () => { active = false; };
  }, [isBooking, validFutureTime, timeMs, time, lead.lead_id, lead.database_contact, check]);

  useEffect(() => {
    if (timeRequired && window.matchMedia("(max-width: 760px), (pointer: coarse) and (max-height: 520px)").matches) {
      schedule.current?.scrollIntoView({ block: "start" });
    }
  }, [action, timeRequired]);

  function choose(next: SetterAction | "") {
    if (next === action) return;
    setAction(next); setTime(""); setSlot(undefined); setShowCallback(false); setSkipCall(false); setError("");
    request.current = undefined;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!workAllowed || !action || savingNote || unsavedNote || pending.current) return;
    if (action === "book" && (!canBook || !canConfirmDiscovery(lead.state, time, slot))) {
      return setError("Scegli un orario futuro e attendi la conferma della disponibilità.");
    }
    if (isBooking && !time) return setError("Scegli data e ora della Discovery.");
    if (needsCallbackTime && !time) return setError("Scegli data e ora del richiamo.");
    if (time && !validFutureTime) return setError("Scegli data e ora future.");
    pending.current = true; setBusy(true); setError("");
    request.current ??= crypto.randomUUID();
    try {
      const identity = lead.database_contact ? {p_contact_id: lead.lead_id} : {p_lead_id: lead.lead_id};
      const args = {...identity, p_request_id: request.current, p_note: null};
      const scheduledAt = (isBooking || needsCallbackTime) && time ? new Date(timeMs).toISOString() : null;
      if (isBooking) {
        const result = await setterCalendarRequest({
          action: "book", contactId: lead.lead_id, databaseContact: Boolean(lead.database_contact),
          requestId: request.current, start: scheduledAt, note: "", recordCall: !skipCall,
        });
        if (!result.booked) throw new Error("Prenotazione da verificare. Riprova sullo stesso orario.");
      } else {
        const { error } = await withTimeout(supabase.rpc(lead.database_contact ? "record_database_setter_contact" : "record_setter_contact",
          {...args, p_outcome: action, p_callback_at: scheduledAt}));
        if (error) throw error;
      }
      onSaved(isBooking ? scheduledAt : null);
    } catch (reason) {
      if (isBooking && typeof reason === "object" && reason && "occupied" in reason && reason.occupied) {
        setSlot({ time, status: "occupied" });
      }
      setError(errorMessage(reason));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <div className="overlay setter-dialog-overlay">
    <section className="modal setter-dialog setter-lead-dialog" role="dialog" aria-modal="true" aria-label="Scheda setter">
      <header><div><h2>{lead.name || "Lead senza nome"}</h2><p>{lead.state === "booked" ? `In carico a ${lead.seller_name}` : `In carico a ${lead.setter_name} · Setter`}</p></div><div className="setter-tools"><SetterInstructions small /><button className="btn small" onClick={onClose} disabled={busy || savingNote || unsavedNote}>Chiudi</button></div></header>
      <form className="content" id={formId} onSubmit={event => void submit(event)}>
        {feedback && <p className="setter-work-feedback" role="status">{feedback}</p>}
        {(lead.phone || lead.email) && <div className="setter-tools setter-contact-tools">
          {admin ? <span>{lead.phone}</span> : lead.phone && <a className="btn primary" href={`tel:${lead.phone.replace(/[^\d+*#,;]/g, "")}`}>Chiama {lead.phone}</a>}
          {lead.email && <span>{lead.email}</span>}
        </div>}
        {lead.discovery_at && <p>Discovery · {romeStamp(lead.discovery_at)}</p>}
        {workAllowed && <>
          {canBook && !isBooking && <button className="btn primary setter-discovery-action" type="button"
            disabled={busy} onClick={() => choose("book")}><CalendarIcon/> Prenota discovery con Ettore</button>}
          {!isBooking && <div className="setter-tools setter-outcome-tools" role="group" aria-label="Esito chiamata">
            {Object.entries(outcomes).map(([key,label]) => <button key={key} type="button" className={action === key ? "btn primary" : "btn"} aria-pressed={action === key} disabled={busy} onClick={() => choose(key as Outcome)}>{label}</button>)}
          </div>}
          {(action === "answered" || action === "no_answer") && <label className="setter-callback-option"><input type="checkbox" checked={showCallback} disabled={busy} onChange={e => {setShowCallback(e.target.checked);setTime("");}} /> Fissa un richiamo</label>}
          {timeRequired && <div className="setter-schedule" ref={schedule}>
            {isBooking ? <>
              <div className="setter-booking-title">
                <strong><CalendarIcon/> Calendario di Ettore</strong>
                <button className="btn small" type="button" disabled={busy} onClick={() => choose("")}>Indietro</button>
              </div>
              <div className="setter-quick-days" role="group" aria-label="Scelta rapida del giorno">
                {quickDays(romeToday()).map(({label,date})=><button type="button" key={date} disabled={busy}
                  aria-pressed={time.startsWith(date + "T")}
                  onClick={() => changeBookingTime(date + "T" + (time.split("T")[1] || ""))}>
                  {label}<small>{date.slice(8)}/{date.slice(5,7)}</small>
                </button>)}
              </div>
              <AppointmentTime type="discovery" value={time} disabled={busy} onChange={changeBookingTime} revealPanel />
              <div className="setter-calendar-status">
                <p role="status" className={slotStatus === "free" && validFutureTime ? "setter-note-status" : "muted"}>
                  {!validFutureTime ? (time.length === 16 ? "Scegli una data e un’ora future valide per Roma." : "Scegli giorno e ora per verificare la disponibilità. Orario di Roma.")
                    : slotStatus === "checking" ? "Verifica disponibilità su Google Calendar…"
                    : slotStatus === "free" ? "Orario libero nel calendario di Ettore. Conferma per prenotare."
                    : slotStatus === "occupied" ? "Orario occupato. Scegli un altro orario."
                    : slot?.message || "Disponibilità non verificata. Riprova per continuare."}
                </p>
                {validFutureTime && (slotStatus === "error" || slotStatus === "occupied") &&
                  <button type="button" className="btn small" disabled={busy} onClick={() => {
                    setSlot({ time, status: "checking" }); setError(""); setCheck(value => value + 1);
                  }}>Verifica di nuovo</button>}
              </div>
              <label className="setter-callback-option"><input type="checkbox" checked={skipCall} disabled={busy}
                onChange={event => setSkipCall(event.target.checked)} /> Chiamata già registrata o appuntamento via messaggio</label>
            </> : <LeadDateTimePicker value={time} disabled={busy} onChange={setTime} revealPanel />}
          </div>}
        </>}
        <SetterLeadNotes clientId={clientId} contactId={lead.lead_id} databaseContact={Boolean(lead.database_contact)}
          editable={!admin} disabled={busy} onSavingChange={setSavingNote} onDraftChange={setUnsavedNote} previousNote={lead.note} />
      </form>
      {workAllowed && (action || unsavedNote) && <footer className="setter-dialog-footer">
        {error && <p className="notice err" role="alert">{error}</p>}
        {unsavedNote && <p className="muted">Salva la nota per continuare.</p>}
        {isBooking && validFutureTime && <strong className="setter-booking-review">
          {romeStamp(new Date(timeMs))} · Roma
        </strong>}
        {action && <button className="btn primary" type="submit" form={formId} disabled={busy || savingNote || unsavedNote || !readyToSave}>
          {busy ? "Salvataggio…" : isBooking ? "Conferma discovery e continua" : "Salva e vai al prossimo"}
        </button>}
      </footer>}
    </section>
  </div>;
}
