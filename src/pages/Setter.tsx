import { canWithdrawSetting, matchesOperatorAssignment, type SettingEntry } from "../settingSelection";
import SetterAgenda from "./SetterAgenda";
import { canCopyMeet, bookedDiscoveries, canRebookDiscovery, canScheduleDiscovery, canConfirmDiscovery, romeAppointmentTime, quickDays } from "../settingDiscovery";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, pointerWithin, rectIntersection, useDraggable, useDroppable,
  useSensor, useSensors, type CollisionDetection } from "@dnd-kit/core";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { PipelineContact, stopDrag } from "../PipelineContact";
import { LeadBookingForm } from "../AppointmentFields";
import LeadDateTimePicker from "../LeadDateTimePicker";
import { withTimeout } from "../async";
import { leadSearchMatcher } from "../leadSearch";
import { romeStamp, romeToday } from "../dates";
import { reportRange } from "../dailySales";
import { matchesSetterQueue, setterWorkQueue, settingBoardColumns as columns, settingColumn, settingMove, missedAttempts, type SettingColumn, type SettingCall, type SetterQueueFilter, type SetterStage } from "../setterQueue";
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
  database_contact?: boolean; created_at?: string; calls?: SettingCall[];
  lead_id: string; name: string | null; phone: string | null; email: string | null; source: string | null;
  setter_id: string; setter_name: string; seller_name: string; state: SetterStage;
  last_outcome: Outcome | null; callback_at: string | null; note: string | null;
  discovery_at: string | null; discovery_status: string | null; can_rebook?: boolean;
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
  return data as { booked?: boolean; day?: string; slots?: string[]; meetUrl?: string | null; pending?: boolean };
}

function SetterMeet({ id, start }: { id: string; start: number }) {
  const [link, setLink] = useState("");
  const [message, setMessage] = useState("");
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    setMessage(""); setLink(""); setCopy("ready");
    async function read(attempt: number) {
      try {
        const result = await setterCalendarRequest({ action: "meet", contactId: id, start: new Date(start).toISOString() });
        if (!active) return;
        if (result.meetUrl) {
          setLink(result.meetUrl);
          // A drawer left open is not a permanent authorization to copy a stale link.
          timer = window.setTimeout(() => {
            setLink(""); setMessage("Verifica di nuovo il link Meet prima di copiarlo.");
          }, 120_000);
        }
        else if (result.pending && attempt < 2) timer = window.setTimeout(() => void read(attempt + 1), 1500 * (attempt + 1));
        else setMessage(result.pending ? "Google sta preparando il link Meet." : "Link Meet non disponibile per questa discovery.");
      } catch (reason) {
        if (active) setMessage(errorMessage(reason));
      }
    }
    void read(0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [id, start, reload]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopy("copied");
    } catch { setCopy("manual"); }
  }

  return <div className="setter-meet" aria-live="polite">
    {link ? <>
      <button type="button" className="btn primary" onClick={() => void copyLink()}>Copia link Meet</button>
      {copy === "copied" && <span>Link copiato ✓</span>}
      {copy === "manual" && <label>Seleziona e copia il link
        <input readOnly value={link} onFocus={event => event.currentTarget.select()} />
      </label>}
    </> : message ? <>
      <span>{message}</span>
      <button type="button" className="btn" onClick={() => setReload(value => value + 1)}>Riprova</button>
    </> : <span>Recupero link Meet…</span>}
  </div>;
}

async function readSetterWorkspace(clientId: string, from: string, to: string, setterId: string | null = null) {
  const { data, error } = await withTimeout(supabase.rpc("setting_board_workspace", {
    p_client_id: clientId, p_setter_id: setterId, p_from: from, p_to: to,
  }));
  if (error) throw error;
  return data as Workspace;
}

type SetterProps = { clientId: string } & (
  | { admin: false; monitorId?: never; entries?: never; withdrawing?: never; onWithdraw?: never }
  | { admin: true; monitorId: string; entries: SettingEntry[]; withdrawing: boolean;
      onWithdraw: (id: string, operator: string) => Promise<boolean> }
);

// Prefer the actual finger or cursor over the card area, which may span two columns.
const settingCollision: CollisionDetection = args => {
  if (!args.pointerCoordinates) return rectIntersection(args);
  const hits = pointerWithin(args);
  const shortcut = hits.find(hit => hit.data?.droppableContainer.data.current?.shortcut);
  if (shortcut) return [shortcut];
  // Gaps between shortcuts must never send a card to the column behind them.
  const panel = document.querySelector(".setter-drop-targets")?.getBoundingClientRect();
  const { x, y } = args.pointerCoordinates;
  if (panel?.width && x >= panel.left && x <= panel.right && y >= panel.top && y <= panel.bottom) return [];
  return hits;
};

export default function Setter({ clientId, admin, monitorId, entries, withdrawing, onWithdraw }: SetterProps) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [withdrawId, setWithdrawId] = useState<string>();
  const assignments = useMemo(() => new Map(entries?.map(entry => [entry.lead_id, entry])), [entries]);
  const [agenda, setAgenda] = useState(false);
  const bookings = useMemo(() => bookedDiscoveries(workspace?.queue || []), [workspace]);
  const [lastUpdated, setLastUpdated] = useState(0);
  const [period, setPeriod] = useState<"today" | "week" | "month">("today");
  const [metricsOpen, setMetricsOpen] = useState(false);
  const metricsId = useId();
  const [filter, setFilter] = useState<SetterQueueFilter>("all");
  const viewDialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState("");
  const [stage, setStage] = useState<SettingColumn | "">("");
  const [list, setList] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [activeLeadId, setActiveLeadId] = useState<string>();
  const [dragLead, setDragLead] = useState<SetterLead>();
  const [targetsAtTop, setTargetsAtTop] = useState(false);
  const [pickId, setPickId] = useState<string>();
  const [moving, setMoving] = useState(false);
  const [initialAction, setInitialAction] = useState<SetterAction | "">("");
  const movingRef = useRef(false);
  const dragSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const [workFeedback, setWorkFeedback] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const version = useRef(0);
  const [sequence, setSequence] = useState<string[]>([]);

  const today = romeToday();
  const dates = period === "today" ? { from: today, to: today } : reportRange(today, period);
  const { from, to } = dates;
  const now = lastUpdated || Date.now();
  const totals = loading ? undefined : workspace?.totals;
  const pickedLead = pickId ? workspace?.queue.find(lead => lead.lead_id === pickId) : undefined;
  const activeLead = workspace?.queue.find(lead => lead.lead_id === activeLeadId);
  const withdrawLead = withdrawId ? workspace?.queue.find(lead => lead.lead_id === withdrawId) : undefined;
  function withdrawAction(lead: SetterLead) {
    return admin && canWithdrawSetting(monitorId, lead, assignments.get(lead.lead_id))
      ? () => setWithdrawId(lead.lead_id) : undefined;
  }

  const load = useCallback(async (quiet = false) => {
    const request = ++version.current;
    if (!quiet) setLoading(true);
    setError("");
    try {
      const workspace = await readSetterWorkspace(clientId, from, to, monitorId);
      if (admin) {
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
  }, [clientId, from, to, admin, monitorId, assignments]);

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
      if (!matchesSearch(lead) || (source && lead.source !== source) || (stage && settingColumn(lead) !== stage)) return false;
      return matchesSetterQueue(lead, filter, today, now);
    });
  }, [workspace, search, source, stage, filter, today, now]);
  const grouped = columns.filter(([id]) => !stage || stage === id).map(([id, title, color]) =>
    ({ id, title, color, leads: shown.filter(lead => settingColumn(lead) === id) }));
  const priority = filter === "priority";
  const ordered = priority ? setterWorkQueue(shown, today, now).flatMap(group => group.leads)
    : grouped.flatMap(group => group.leads);
  const filters = [search.trim(), source, stage, filter !== "all"].filter(Boolean).length;
  const firstMatch = grouped.find(group => group.leads.length)?.id;
  useEffect(() => {
    if (!board.current) return;
    const column = board.current.querySelector<HTMLElement>("#setter-column-" + firstMatch);
    if (!column) board.current.scrollLeft = 0;
    else if (filters || board.current.scrollLeft === 0) {
      board.current.scrollLeft += column.getBoundingClientRect().left - board.current.getBoundingClientRect().left;
    }
  }, [firstMatch, list, priority, filters, agenda]);
  const assignedIds = new Set(workspace?.queue.map(lead => lead.lead_id));
  const navigation = agenda ? bookings.map(lead => lead.lead_id) : sequence.filter(id => assignedIds.has(id));
  const index = activeLeadId ? navigation.indexOf(activeLeadId) : -1;

  function openLead(id: string, action: SetterAction | "" = "") {
    setSequence(ordered.map(lead => lead.lead_id));
    setWorkFeedback("");
    setInitialAction(action);
    setActiveLeadId(id);
  }

  async function moveLead(id: string, target: SettingColumn) {
    if (admin || movingRef.current) return;
    const lead = workspace?.queue.find(item => item.lead_id === id);
    if (!lead || settingColumn(lead) === target) return;
    setError("");
    setWorkFeedback("");
    const move = settingMove(lead, target);
    if (move.kind === "blocked") return setError(move.reason);
    if (move.kind === "confirm") return openLead(id, move.action);
    movingRef.current = true;
    setMoving(true);
    const originalStage = lead.state;
    const queueBefore = workspace?.queue ?? [];
    ++version.current;
    setWorkspace(current => current && { ...current, queue: [
      { ...lead, state: move.state, callback_at: move.state === "follow_up" ? lead.callback_at : null },
      ...current.queue.filter(item => item.lead_id !== lead.lead_id),
    ] });

    try {
      const { error } = await withTimeout(supabase.rpc("move_setter_contact", {
        p_client_id: clientId, p_contact_id: lead.lead_id,
        p_database_contact: Boolean(lead.database_contact), p_from: originalStage, p_to: move.state,
      }));
      if (error) throw error;
      setWorkFeedback(`${lead.name || "Lead"} · ${columns.find(([id]) => id === target)?.[1]}`);
    } catch (reason) {
      setWorkspace(current => current && { ...current, queue: queueBefore });

      await load(true);
      setError(`Spostamento da verificare. ${errorMessage(reason)}`);
    } finally {
      movingRef.current = false;
      setMoving(false);
      setLoading(false);
    }
  }

  function renderLeadCard(lead: SetterLead, draggable = false) {
    return <SetterCard key={lead.lead_id} lead={lead} admin={admin} now={now} onWithdraw={withdrawAction(lead)}
      onMove={!admin && lead.state !== "booked" && !moving ? () => setPickId(lead.lead_id) : undefined}
      draggable={draggable && lead.state !== "booked" && !moving} onOpen={() => openLead(lead.lead_id)}
      onBook={!admin && (canScheduleDiscovery(lead.state) || canRebookDiscovery(lead)) ? () => openLead(lead.lead_id, "book") : undefined} />;
  }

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
    {!admin && <nav className="setter-tabs" aria-label="Viste setting">
      <button type="button" aria-pressed={!agenda} onClick={() => setAgenda(false)}>Pipeline</button>
      <button type="button" aria-pressed={agenda} onClick={() => setAgenda(true)}>Le mie discovery</button>
    </nav>}
    {!admin && agenda ? (workspace ? <SetterAgenda bookings={bookings} onOpen={id => openLead(id)} />
      : loading && <p role="status">Caricamento discovery…</p>) : <>
    <div className="board-wrap premium">
      <div className="pipeline-view-toolbar pipeline-unified-toolbar" aria-label="Strumenti pipeline">
        <span className="board-lead-total" role="status">{ordered.length} lead {filters ? "visibili" : "assegnati"}</span>
        <div className="section-global-tools"><div className="search-wrap"><div className="search"><span>⌕</span>
          <input aria-label="Cerca lead" placeholder="Filtra per nome, telefono o email…" value={search} onChange={e => setSearch(e.target.value)}/>
        </div></div></div>
        <button className="btn pipeline-view-toggle" type="button" aria-haspopup="dialog" onClick={() => viewDialog.current?.showModal()}>
          Viste e filtri{filters > 0 && <span className="pipeline-filter-count">{filters}</span>}
        </button>
        {!admin && <button className="btn primary" disabled={!ordered.length} onClick={() => openLead(ordered[0].lead_id)}>Lavora la lista</button>}
      </div>
      <dialog ref={viewDialog} className="pipeline-view-dialog" aria-label="Viste e filtri">
        <header><h2>Viste e filtri</h2><button className="btn" onClick={() => viewDialog.current?.close()}>Chiudi</button></header>
        <div className="pipeline-view-content"><div className="pipeline-view-fields">
          <label>Vista<select value={list ? "list" : "board"} onChange={e => setList(e.target.value === "list")}>
            <option value="board">Pipeline</option><option value="list">Lista</option>
          </select></label>
          <label>Lavoro sui lead<select value={filter} onChange={e => setFilter(e.target.value as SetterQueueFilter)}>
            <option value="all">Tutti</option><option value="priority">Da fare adesso</option>
            <option value="today">Richiami di oggi</option><option value="overdue">Richiami scaduti</option>
          </select></label>
          <label>Fase<select value={stage} onChange={e => setStage(e.target.value as SettingColumn | "")}>
            <option value="">Tutte</option>{columns.map(([id,title]) => <option key={id} value={id}>{title}</option>)}
          </select></label>
          <label>Fonte<select value={source} onChange={e => setSource(e.target.value)}>
            <option value="">Tutte</option>{Array.from(new Set(workspace?.queue.map(lead => lead.source))).filter(Boolean).map(value => <option key={value}>{value}</option>)}
          </select></label>
        </div>
        <div className="setter-tools">
          <button className="btn" onClick={() => {setStage(""); setFilter("all"); setSource(""); setSearch(""); setList(false);}}>Azzera filtri</button>
          <button className="btn primary" onClick={() => viewDialog.current?.close()}>Mostra {ordered.length} lead</button>
        </div></div>
      </dialog>
      {!activeLead && workFeedback && <p className="setter-work-feedback" role="status">{workFeedback}</p>}
      {loading && !workspace && <p role="status">Caricamento postazione…</p>}
      {workspace && (list || priority ? <div className="setter-list">
        {!ordered.length && <p className="muted">Nessun lead in questa vista.</p>}
        {ordered.map(lead => renderLeadCard(lead))}
      </div> : <DndContext sensors={dragSensors} collisionDetection={settingCollision} onDragStart={event => {
        const input = event.activatorEvent;
        const y = "clientY" in input ? Number(input.clientY) : (input as TouchEvent).touches?.[0]?.clientY;
        setTargetsAtTop(y > window.innerHeight / 2);
        setDragLead(workspace.queue.find(lead => lead.lead_id === event.active.id));
      }} onDragEnd={event => {
        setDragLead(undefined);
        const target = event.over?.data.current?.stage;
        if (target) void moveLead(String(event.active.id), target);
      }} onDragCancel={() => setDragLead(undefined)}>
        <div className="board" ref={board} data-dragging={!!dragLead}>
          {grouped.map(({ id, title, color, leads }) => <SetterDropColumn key={id} stage={id} title={title}
            color={color} count={leads.length} disabled={admin || moving}>
            {leads.map(lead => renderLeadCard(lead, !admin))}
          </SetterDropColumn>)}
        </div>
        {dragLead && <div className="setter-drop-targets" data-top={targetsAtTop} aria-hidden="true">
          {columns.map(([stage, title]) => <SetterDropTarget key={stage} stage={stage} title={title}
            blocked={settingMove(dragLead, stage).kind === "blocked"} />)}
        </div>}
        <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
          {dragLead && <div className="setter-drag-preview">{dragLead.name || "Lead senza nome"}</div>}
        </DragOverlay>
      </DndContext>)}
    </div>
    {metrics}
    </>}
    {admin && withdrawLead && <WithdrawDialog lead={withdrawLead} busy={withdrawing}
      allowed={!!withdrawAction(withdrawLead)} onClose={() => setWithdrawId(undefined)}
      onConfirm={async () => {
        if (!withdrawAction(withdrawLead) || !await onWithdraw(withdrawLead.lead_id, monitorId)) return false;
        setWithdrawId(undefined);
        setActiveLeadId(undefined);
        setWorkspace(current => current && { ...current, queue: current.queue.filter(item => item.lead_id !== withdrawLead.lead_id) });
        return true;
      }} />}
    {!admin && pickedLead && <SetterMoveDialog lead={pickedLead} onClose={() => setPickId(undefined)}
      onChoose={target => { setPickId(undefined); void moveLead(pickedLead.lead_id, target); }} />}
    {activeLead && <SetterLeadDialog key={activeLead.lead_id} clientId={clientId} lead={activeLead} admin={admin} onWithdraw={withdrawAction(activeLead)} feedback={workFeedback} initialAction={initialAction}
      index={index} total={navigation.length} onNavigate={pos => {
        setWorkFeedback(""); setInitialAction(""); setActiveLeadId(navigation[pos]);
      }}
      onClose={() => { setActiveLeadId(undefined); setWorkFeedback(""); }}
      onSaved={bookedAt => {
        setWorkFeedback(`${bookedAt ? "Discovery prenotata con Ettore · " + romeStamp(bookedAt) : "Esito salvato"} · ${activeLead.name || "Lead"}`);
        setInitialAction("");
        if (bookedAt) {
          setWorkspace(current => current && { ...current, queue: current.queue.map(item => item.lead_id !== activeLead.lead_id
            ? item : { ...item, state: "booked", discovery_at: bookedAt, callback_at: null, discovery_status: "scheduled", can_rebook: false }) });
        } else {
          const next = navigation.slice(index + 1).find(id => {
            const item = workspace?.queue.find(row => row.lead_id === id);
            return item && canScheduleDiscovery(item.state);
          });
          setActiveLeadId(next);
        }
        void load(true);
      }} />}
  </div>;
}

function stageLabel(lead: SetterLead) {
  return columns.find(([id]) => id === settingColumn(lead))?.[1];
}

function CalendarIcon() {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-9 3v5m-2.5-2.5h5"/>
  </svg>;
}

function SetterMoveDialog({ lead, onChoose, onClose }: {
  lead: SetterLead; onChoose: (stage: SettingColumn) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="pipeline-view-dialog setter-move-dialog" onClose={onClose} aria-label="Sposta lead">
    <header><h2>Sposta lead</h2><button className="btn small" type="button" onClick={onClose}>Annulla</button></header>
    <div className="pipeline-view-content">
      <strong>{lead.name || "Lead senza nome"}</strong>
      {columns.map(([id, title, color]) => {
        const move = settingMove(lead, id);
        return <button key={id} type="button" className="btn" disabled={move.kind === "blocked"} onClick={() => onChoose(id)}>
          <span className="col-dot" style={{ background: color }} />{title}
          {move.kind === "blocked" && <small>{move.reason}</small>}
          {move.kind === "confirm" && <small>{{ book: "Scegli data e ora", no_answer: "Conferma il tentativo", answered: "Fissa un richiamo" }[move.action]}</small>}
        </button>;
      })}
    </div>
  </dialog>;
}

function SetterDropTarget({ stage, title, blocked }: { stage: SettingColumn; title: string; blocked: boolean }) {
  // Register even a blocked shortcut to prevent drops reaching a column underneath.
  const { setNodeRef, isOver } = useDroppable({ id: "quick-" + stage, data: { stage, shortcut: true } });
  return <div ref={setNodeRef} data-over={isOver} data-blocked={blocked}>{title}</div>;
}

function WithdrawDialog({ lead, busy, allowed, onClose, onConfirm }: {
  lead: SetterLead; busy: boolean; allowed: boolean; onClose: () => void; onConfirm: () => Promise<boolean>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="setting-dialog setter-withdraw-dialog" aria-label="Rimuovi dalla pipeline"
    onCancel={event => { if (busy) event.preventDefault(); }} onClose={onClose}>
    <h2>Rimuovi dalla pipeline di {lead.setter_name}?</h2>
    <p><strong>{lead.name || "Lead senza nome"}</strong>{lead.phone && " · " + lead.phone}</p>
    <p>Il lead tornerà in «Da assegnare». {lead.setter_name} non vedrà più la scheda né eventuali richiami.
      La tua pipeline e lo storico delle chiamate resteranno invariati.</p>
    {(!allowed || failed) && <p className="notice err" role="alert">Rimozione non confermata. Chiudi e aggiorna la pipeline per verificare l’incarico.</p>}
    <div className="setting-actions">
      <button type="button" className="btn" disabled={busy} onClick={() => ref.current?.close()}>{failed || !allowed ? "Chiudi" : "Annulla"}</button>
      {allowed && !failed && <button type="button" className="btn primary" disabled={busy}
        onClick={async () => { if (!await onConfirm()) setFailed(true); }}>{busy ? "Rimozione…" : "Rimuovi dalla pipeline"}</button>}
    </div>
  </dialog>;
}

function WithdrawButton({ lead, onWithdraw }: { lead: SetterLead; onWithdraw: () => void }) {
  return <button type="button" className="btn small setter-withdraw" aria-haspopup="dialog"
    aria-label={"Rimuovi dalla pipeline di " + lead.setter_name + " · " + (lead.name || lead.phone || "lead")}
    {...stopDrag} onClick={event => { event.stopPropagation(); onWithdraw(); }}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M7.5 12h9" />
    </svg>Rimuovi dalla pipeline
  </button>;
}

function SetterCard({ lead, admin, now, draggable, onOpen, onMove, onBook, onWithdraw }: {
  lead: SetterLead; admin: boolean; now: number; draggable: boolean; onOpen: () => void; onMove?: () => void; onBook?: () => void; onWithdraw?: () => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: lead.lead_id, disabled: !draggable });
  return <div ref={setNodeRef} className={"card" + (isDragging ? " dragging" : "")}
    {...(draggable ? { ...listeners, ...attributes } : { role: "button", tabIndex: 0 })}
    onPointerDown={event => {
      // Scroll freely on the card. Only the handle captures a touch immediately.
      if (draggable && event.pointerType !== "touch") listeners?.onPointerDown?.(event);
    }}
    onClick={onOpen} onKeyDown={event => {
      if (event.key === "Enter") onOpen();
      else if (draggable) listeners?.onKeyDown?.(event);
      else if (event.key === " ") { event.preventDefault(); onOpen(); }
    }}>
    <PipelineContact lead={lead} readOnly={admin} onCall={onOpen}/>
    {(lead.discovery_at || lead.callback_at || lead.last_outcome) && <div className="card-next-step">
      {lead.discovery_at && <div className={"card-step-line " + (lead.discovery_status === "no_show" ? "missed" : "held")}><b>Discovery · {lead.discovery_status === "no_show" ? "Non svolta" : lead.discovery_status === "held" ? "Svolta" : "Prenotata"}</b><span>{romeStamp(lead.discovery_at)} · {lead.seller_name}</span></div>}
      {lead.callback_at && <div className={"card-step-line" + (Date.parse(lead.callback_at) < now ? " awaiting" : "")}>
        <b>Da richiamare</b><span>{romeStamp(lead.callback_at)}</span></div>}
      {!lead.discovery_at && lead.last_outcome && <div className={"card-step-line " + (lead.last_outcome === "answered" ? "held" : "missed")}>
        <b>{outcomes[lead.last_outcome]}{lead.last_outcome === "no_answer" && !!lead.calls?.length && " · " + missedAttempts(lead.calls) + "° tentativo"}</b>
      </div>}
    </div>}
    <div className="tags">
      <span className="chip"><span className="mini">{lead.setter_name.charAt(0)}</span>{lead.setter_name}</span>
      {lead.source && <span className="chip src">{lead.source}</span>}
      {lead.note && <span className="chip note">Nota</span>}
      <span className="chip setter-list-stage">{stageLabel(lead)}</span>
    </div>
    {(onMove || onBook || onWithdraw) && <div className="setter-card-actions">
      {onWithdraw && <WithdrawButton lead={lead} onWithdraw={onWithdraw} />}
      {onMove && <button className="btn small setter-card-move" type="button" aria-haspopup="dialog"
        aria-label={`Sposta ${lead.name || lead.phone || "lead"}`} title={draggable ? "Trascina o tocca per scegliere la fase" : "Scegli la fase"}
        {...stopDrag} onPointerDown={event => { event.stopPropagation(); if (draggable) listeners?.onPointerDown?.(event); }}
        onClick={event => { event.stopPropagation(); onMove(); }}>
        {draggable && <svg viewBox="0 0 16 24" width="14" height="20" aria-hidden="true" fill="currentColor">
          {[5,12,19].map(y => <g key={y}><circle cx="4" cy={y} r="1.8"/><circle cx="11" cy={y} r="1.8"/></g>)}
        </svg>}Sposta
      </button>}
      {onBook && <button {...stopDrag} className="btn small setter-card-book" type="button" aria-haspopup="dialog"
        aria-label={`${canRebookDiscovery(lead) ? "Riprenota" : "Prenota"} discovery con ${lead.name || lead.phone || "questo lead"}`}
        onClick={e => {e.stopPropagation(); onBook();}}><CalendarIcon/> {canRebookDiscovery(lead) ? "Riprenota discovery" : "Prenota discovery"}</button>}
    </div>}
  </div>;
}

function SetterDropColumn({ stage, title, color, count, disabled, children }: {
  stage: SettingColumn; title: string; color: string; count: number;
  disabled: boolean; children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage, data: { stage }, disabled });
  return <div ref={setNodeRef} className={"column" + (isOver ? " drop-hint" : "")} id={`setter-column-${stage}`} aria-label={title}>
    <div className="col-head"><span className="col-dot" style={{ background: color }}/>{title}<span className="col-count">{count}</span></div>
    <div className="col-body">{children}</div>
  </div>;
}

function SetterLeadDialog({ clientId, lead, admin, onWithdraw, feedback, initialAction, index, total, onNavigate, onClose, onSaved }: {
  clientId: string; lead: SetterLead; admin: boolean; onWithdraw?: () => void; feedback: string; initialAction: SetterAction | "";
  index: number; total: number; onNavigate: (index: number) => void; onClose: () => void; onSaved: (bookedAt: string | null) => void;
}) {
  const workAllowed = !admin && lead.state !== "booked";
  const [action, setAction] = useState<SetterAction | "">(initialAction);
  const [time, setTime] = useState("");
  const [skipCall, setSkipCall] = useState(false);
  const [unsavedNote, setUnsavedNote] = useState(false);
  const [showCallback, setShowCallback] = useState(initialAction === "answered");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [availability, setAvailability] = useState<{ day: string; slots: string[]; message?: string }>();
  const [check, setCheck] = useState(0);
  const [section, setSection] = useState("work");
  const [bookingNote, setBookingNote] = useState("");
  const schedule = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const request = useRef<string>();
  const rebooking = !admin && canRebookDiscovery(lead);
  const canBook = rebooking || (workAllowed && canScheduleDiscovery(lead.state));
  const isBooking = canBook && action === "book";
  const needsCallbackTime = showCallback && (action === "answered" || action === "no_answer");
  const timeRequired = isBooking || needsCallbackTime;
  const [day, clock] = time.split("T");
  const currentDay = availability?.day === day ? availability : undefined;
  const slot = currentDay?.slots.includes(clock) ? { time, status: "free" as const } : undefined;
  const timeMs = romeAppointmentTime(time);
  const validFutureTime = timeMs > Date.now();
  const readyToSave = action === "book" ? canBook && canConfirmDiscovery(lead, time, slot)
    : Boolean(action) && (!timeRequired || validFutureTime);

  function changeBookingTime(value: string) {
    if (busy || value === time) return;
    if (value.split("T")[0] !== day) setAvailability(undefined);
    setTime(value); setError(""); request.current = undefined;
  }

  function refreshSlots() {
    setAvailability(undefined);
    setCheck(value => value + 1);
  }

  useEffect(() => {
    if (!isBooking || !day) return;
    let active = true;
    setterCalendarRequest({
      action: "slots", day, contactId: lead.lead_id, databaseContact: Boolean(lead.database_contact),
    }).then(result => {
      if (!active) return;
      if (result.day !== day || !Array.isArray(result.slots)) throw new Error("Orari non disponibili. Riprova.");
      setAvailability({ day, slots: result.slots });
    }).catch(reason => {
      if (active) setAvailability({ day, slots: [], message: errorMessage(reason) });
    });
    return () => { active = false; };
  }, [isBooking, day, lead.lead_id, lead.database_contact, check]);

  useEffect(() => {
    if (timeRequired && window.matchMedia("(max-width: 760px), (pointer: coarse) and (max-height: 520px)").matches) {
      schedule.current?.scrollIntoView({ block: "start" });
    }
  }, [action, timeRequired]);

  function choose(next: SetterAction | "") {
    if (next === action) return;
    setAction(next); setTime(""); setAvailability(undefined); setShowCallback(next === "answered"); setBookingNote(""); setSkipCall(false); setError("");
    request.current = undefined;
  }

  async function submit() {
    if ((!workAllowed && !isBooking) || !action || savingNote || unsavedNote || pending.current) return;
    if (action === "book" && (!canBook || !canConfirmDiscovery(lead, time, slot))) {
      return setError("Scegli un orario futuro e attendi la conferma della disponibilità.");
    }
    if (isBooking && !time) return setError("Scegli data e ora della Discovery.");
    if (needsCallbackTime && !time) return setError("Scegli data e ora del richiamo.");
    if (time && !(timeMs > Date.now())) return setError("Scegli data e ora future.");
    pending.current = true; setBusy(true); setError("");
    request.current ??= crypto.randomUUID();
    try {
      const identity = lead.database_contact ? {p_contact_id: lead.lead_id} : {p_lead_id: lead.lead_id};
      const args = {...identity, p_request_id: request.current, p_note: null};
      const scheduledAt = (isBooking || needsCallbackTime) && time ? new Date(timeMs).toISOString() : null;
      if (isBooking) {
        const result = await setterCalendarRequest({
          action: "book", day, contactId: lead.lead_id, databaseContact: Boolean(lead.database_contact),
          requestId: request.current, start: scheduledAt, note: bookingNote.trim(), recordCall: !rebooking && !skipCall,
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
        setTime(day + "T"); request.current = undefined; refreshSlots();
      }
      setError(errorMessage(reason));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const locked = busy || savingNote || unsavedNote;
  function leave(next: () => void) {
    if (locked) return;
    if ((workAllowed || isBooking) && (time || bookingNote.trim()) && !window.confirm("Scartare i dati non salvati?")) return;
    next();
  }

  return <div className="overlay lead-drawer-overlay" onClick={() => leave(onClose)}>
    <div className="modal lead-drawer" role="dialog" aria-modal="true" aria-label={lead.name || "Scheda lead"}
      style={{width:"min(680px, 96vw)"}} onClick={e => e.stopPropagation()}>
      <header><h3>{lead.name || "Lead senza nome"}</h3>
        <button className="x" aria-label="Chiudi" onClick={() => leave(onClose)} disabled={locked}>×</button>
      </header>
      <div className="lead-queue-navigation">
        <button className="btn" disabled={locked || index <= 0} onClick={() => leave(() => onNavigate(index - 1))}>← Precedente</button>
        <span>{index + 1} di {total}</span>
        <button className="btn" disabled={locked || index >= total - 1} onClick={() => leave(() => onNavigate(index + 1))}>Successivo →</button>
      </div>
      <div className="lead-context"><span>{stageLabel(lead)} · {lead.state === "booked" ? lead.seller_name : lead.setter_name}</span>
        {onWithdraw && <WithdrawButton lead={lead} onWithdraw={onWithdraw} />}
        {!admin && lead.phone && <a className="btn primary" href={`tel:${lead.phone.replace(/[^\d+*#,;]/g, "")}`}>Chiama</a>}
      </div>
      <nav className="lead-sections" aria-label="Sezioni del lead">
        {[[ "work", "Lavora lead" ],["data","Dati"],["history","Storico"]].map(([id,label]) =>
          <button type="button" key={id} aria-pressed={section === id} onClick={() => setSection(id)}>{label}</button>)}
      </nav>
      <div className="content">
        {feedback && <p className="commercial-saved" role="status">{feedback}</p>}
        {unsavedNote && <p className="muted">Salva la nota per continuare.</p>}
        <section hidden={section !== "work"}>
          <div className="lead-appointment-overview" aria-label="Appuntamenti del lead">
            <b>Appuntamenti del lead</b>
            {!lead.discovery_at && !lead.callback_at && !isBooking && <p>Nessun appuntamento da svolgere.</p>}
            {lead.discovery_at && <div className="lead-appointment-overview-row">
              <span><strong>Discovery{lead.discovery_status === "no_show" && " · Non svolta"}</strong><small>{romeStamp(lead.discovery_at)} · {lead.seller_name}</small></span>
            </div>}
            {!admin && lead.discovery_at && canCopyMeet(lead) &&
              <SetterMeet key={Date.parse(lead.discovery_at)} id={lead.lead_id} start={Date.parse(lead.discovery_at)} />}
            {lead.callback_at && <div className="lead-appointment-overview-row">
              <span><strong>Da richiamare</strong><small>{romeStamp(lead.callback_at)} · {lead.setter_name}</small></span>
            </div>}
            {canBook && !isBooking && <div className="lead-appointment-actions lead-appointment-new">
              <button type="button" className="btn small" disabled={busy} onClick={() => choose("book")}>{rebooking ? "Riprenota discovery" : "Prenota discovery"}</button>
            </div>}
            {isBooking && <div ref={schedule}>
              {rebooking && <p className="muted">Scegli un nuovo orario con Ettore. L’esito precedente resta nello storico.</p>}
              <LeadBookingForm type="discovery" due={time} note={bookingNote} busy={busy} revealPanel
                onDue={changeBookingTime} onNote={setBookingNote} noteLimit={3000}
                canConfirm={readyToSave && !locked} onCancel={() => choose("")} onConfirm={() => void submit()}
                timeChoices={<DiscoveryTimes day={day} clock={clock} availability={currentDay} busy={busy}
                  onTime={changeBookingTime} onRefresh={() => {setError(""); refreshSlots();}} />}
                status={error && <p className="notice err" role="alert">{error}</p>}>
                {!rebooking && <label className="setter-callback-option"><input type="checkbox" checked={skipCall} disabled={busy}
                  onChange={event => setSkipCall(event.target.checked)} /> Chiamata già registrata o appuntamento via messaggio</label>}
              </LeadBookingForm>
            </div>}
          </div>
          {workAllowed && !isBooking && <div className="activity-box commercial-tracker quick-commercial-tracker">
            <div className="tracker-heading"><div><b>Com’è andata?</b><p>Registra l’esito del contatto.</p></div></div>
            <div className="commercial-quick-actions action-group-contact">
              {(["no_answer","answered","not_interested"] as const).map(key =>
                <button key={key} type="button" data-action-group="contact" className={action === key ? "active" : ""}
                  aria-pressed={action === key} disabled={busy} onClick={() => choose(key)}>
                  <b>{outcomes[key]}</b>
                  <small>{key === "no_answer" ? "Registra un tentativo" : key === "answered" ? "Fissa un richiamo" : "Sposta in LOST"}</small>
                </button>)}
              {canBook && <button className="accent" type="button" data-action-group="contact" disabled={busy} onClick={() => choose("book")}>
                <b>Prenota discovery</b><small>Vai a data e ora</small>
              </button>}
            </div>
            {(action === "answered" || action === "no_answer") && <label className="setter-callback-option">
              <input type="checkbox" checked={showCallback} disabled={busy} onChange={e => {setShowCallback(e.target.checked);setTime("");}} /> Fissa un richiamo
            </label>}
            {needsCallbackTime && <div ref={schedule}><LeadDateTimePicker value={time} disabled={busy} onChange={setTime} revealPanel /></div>}
            {error && <p className="notice err" role="alert">{error}</p>}
            {action && <div className="lead-appointment-actions">
              <button className="btn small" disabled={busy} onClick={() => choose("")}>Annulla</button>
              <button className="btn small primary" disabled={locked || !readyToSave} onClick={() => void submit()}>
                {busy ? "Salvataggio…" : index < total - 1 ? "Salva e vai al prossimo" : "Salva esito"}
              </button>
            </div>}
          </div>}
        </section>
        {section === "data" && <section className="activity-box setter-data">
          <p>Telefono · {lead.phone || "—"}</p><p>Email · {lead.email || "—"}</p><p>Fonte · {lead.source || "—"}</p>
          <p>Assegnato a {lead.setter_name}</p>
        </section>}
        {section === "history" && <section className="activity-box">
          <b>Storico setting</b>
          {lead.discovery_at && <p>Discovery · {romeStamp(lead.discovery_at)} · {lead.seller_name}</p>}
          {lead.calls?.map((call, i) => <p key={i}>{outcomes[call.outcome]} · {romeStamp(call.at)}</p>)}
          {!lead.calls?.length && !lead.discovery_at && <p>Nessuna chiamata registrata.</p>}
        </section>}
        <SetterLeadNotes clientId={clientId} contactId={lead.lead_id} databaseContact={Boolean(lead.database_contact)}
          editable={!admin} disabled={busy} onSavingChange={setSavingNote} onDraftChange={setUnsavedNote} previousNote={lead.note} />
        {!admin && <div className="setter-tools"><SetterInstructions small /></div>}
      </div>
    </div>
  </div>;
}

function DiscoveryTimes({ day, clock, availability, busy, onTime, onRefresh }: {
  day: string; clock?: string; availability?: { slots: string[]; message?: string }; busy: boolean;
  onTime: (value: string) => void; onRefresh: () => void;
}) {
  const starts = availability?.slots.filter(label => romeAppointmentTime(day + "T" + label) > Date.now());
  const selected = clock && starts?.includes(clock);
  return <div className="discovery-times">
    <div className="discovery-days">
      {quickDays(romeToday()).map(item => <button key={item.date} type="button" disabled={busy}
        aria-pressed={day === item.date} onClick={() => onTime(item.date + "T")}>{item.label}</button>)}
    </div>
    {!day ? <p>Scegli il giorno per vedere gli orari liberi di Ettore.</p>
      : !availability ? <p role="status">Cerco gli orari liberi nel calendario di Ettore…</p>
      : selected ? <div className="discovery-selection" role="status">
          <div><strong>{clock} – {romeStamp(new Date(romeAppointmentTime(day + "T" + clock) + 1800000)).slice(-5)}</strong>
            <small>Ora di Roma · con Ettore</small></div>
          <button type="button" disabled={busy} onClick={() => onTime(day + "T")}>Cambia ora</button>
        </div>
      : <>
        <div className="discovery-times-header"><b>Orari liberi · Roma</b>
          <button type="button" disabled={busy} onClick={onRefresh}>Aggiorna</button>
        </div>
        {availability.message ? <p role="alert">{availability.message}</p>
          : !starts?.length ? <p role="status">Nessun orario libero dalle 08:00 alle 20:00. Scegli un altro giorno.</p>
          : [["Mattina", "08:00", "12:00"], ["Pomeriggio", "12:00", "18:00"], ["Sera", "18:00", "20:00"]].map(([label, from, to]) => {
              const times = starts.filter(t => t >= from && t < to);
              return times.length > 0 && <div key={from} role="group" aria-label={label}>
                <small>{label}</small>
                <div className="discovery-grid">
                  {times.map(t => <button type="button" key={t} disabled={busy} onClick={() => onTime(day + "T" + t)}>{t}</button>)}
                </div>
              </div>;
            })}
      </>}
  </div>;
}
