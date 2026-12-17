import { useEffect, useRef, useState } from "react";
import CalendarSchedule, { type CalendarView, type DisplayEvent } from "../CalendarSchedule";
import { romeStamp, romeToday } from "../dates";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "../supabaseClient";
import "../calendar-appointments.css";
import "./Observer.css";

type Credentials = { email: string; password: string };
type Board = {
  stages: { id: string; name: string; color: string | null }[];
  leads: {
    leadRef?: string;
    stage_id: string;
    name: string | null;
    source: string | null;
    next_action_date: string | null;
    created_at: string;
  }[];
};
type Slot = Pick<DisplayEvent, "at" | "endAt" | "title" | "allDay" | "state" | "badge"> & { type?: string; detail?: string; noteRef?: string };
type Schedule = { events: Slot[]; googleAvailable: boolean };
type View = "pipeline" | "calendar";

async function read(credentials: Credentials, view: View | "appointment_notes" | "lead_history", day?: string, noteRef?: string, leadRef?: string) {
  const response = await fetch(SUPABASE_URL + "/functions/v1/owner-observer", {
    method: "POST",
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      apikey: SUPABASE_ANON_KEY,
      Authorization: "Bearer " + SUPABASE_ANON_KEY,
    },
    body: JSON.stringify({ ...credentials, view, day, noteRef, leadRef }),
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 403) return null;
  if (!response.ok) throw Error("Servizio non disponibile");
  return response.json();
}

function addDays(day: string, count: number) {
  return new Date(Date.parse(day) + count * 86400000).toISOString().slice(0, 10);
}
function monday() {
  const today = romeToday();
  return addDays(today, -((new Date(today).getUTCDay() + 6) % 7));
}
function titleDate(day: string) {
  return new Date(day).toLocaleDateString("it-IT", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Europe/Rome",
  });
}

export default function Observer() {
  // Remain isolated from any existing sales session in this browser.
  const [session, setSession] = useState<{ credentials: Credentials; board: Board }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (session) {
    return (
      <Workspace
        credentials={session.credentials}
        initial={session.board}
        onExit={(message) => {
          setSession(undefined);
          setError(message);
        }}
      />
    );
  }
  return (
    <div className="login-wrap">
      <form
        className="login-box"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const data = new FormData(event.currentTarget);
          const credentials = {
            email: String(data.get("email")).trim(),
            password: String(data.get("password")).trim(),
          };
          setBusy(true);
          setError("");
          try {
            const board = await read(credentials, "pipeline");
            if (board) setSession({ credentials, board });
            else setError("Credenziali non valide o accesso revocato.");
          } catch {
            setError("Accesso temporaneamente non disponibile. Riprova.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="login-monogram" aria-hidden="true">EP</div>
        <h1>Estetica Premium</h1>
        <p>Accesso in sola lettura · Pipeline e calendario di Ettore</p>
        {error && <div role="alert" className="notice err">{error}</div>}
        <div className="field">
          <label htmlFor="observer-email">Email</label>
          <input id="observer-email" type="email" name="email" autoComplete="username" required />
        </div>
        <div className="field">
          <label htmlFor="observer-password">Password</label>
          <input id="observer-password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <button className="btn primary" style={{ width: "100%" }} disabled={busy}>{busy ? "Accesso…" : "Entra"}</button>
      </form>
    </div>
  );
}

function ObserverNotes({ credentials, day, slot, onRevoked }: {
  credentials: Credentials; day: string; slot: Slot; onRevoked: () => void;
}) {
  const [notes, setNotes] = useState<string[]>();
  const [failed, setFailed] = useState(false);
  const [revision, retry] = useState(0);
  const revoke = useRef(onRevoked);
  revoke.current = onRevoked;
  useEffect(() => {
    let current = true;
    setFailed(false);
    read(credentials, "appointment_notes", day, slot.noteRef).then(result => {
      if (!current) return;
      if (!result) return revoke.current();
      if (!Array.isArray(result.notes)) throw new Error();
      setNotes(result.notes);
    }).catch(() => { if (current) { setFailed(true); setNotes(undefined); } });
    return () => { current = false; };
  }, [credentials, day, slot, revision]);

  const previous = slot.type === "Discovery" ? "Setting" : slot.type === "Demo" ? "Discovery" : "";
  const featured = previous && notes?.find(note => note.includes(" — [" + previous + " · "));
  const first = featured || notes?.[0];
  const rest = notes?.filter((_, i) => i !== notes.indexOf(first || ""));
  return <section className="call-notes" aria-label="Note del lead">
    <div className="call-notes-bar"><strong>Note del lead</strong><small>Sola lettura</small></div>
    {failed ? <div role="alert">Note non disponibili. <button type="button" className="btn small"
      onClick={() => retry(n => n + 1)}>Riprova</button></div>
      : !notes ? <small role="status">Caricamento note…</small>
      : !first ? <small>Nessuna nota per questo lead.</small>
      : <div className="call-note-list" tabIndex={0}>
          <p>{first}</p>
          {!!rest?.length && <details><summary>Altre note ({rest.length})</summary>
            {rest.map((note, i) => <p key={i}>{note}</p>)}</details>}
        </div>}
  </section>;
}

type LeadDetails = {
  notes: string[];
  history: { at: string; title: string; detail?: string; actor?: string; before?: string; scheduled?: string }[];
};

function ObserverLead({ credentials, lead, stage, close, onRevoked }: {
  credentials: Credentials; lead: Board["leads"][number]; stage?: string;
  close: () => void; onRevoked: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<LeadDetails>();
  const [failed, setFailed] = useState(false);
  const [revision, retry] = useState(0);
  const [limit, setLimit] = useState(30);
  const revoke = useRef(onRevoked);
  revoke.current = onRevoked;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    let current = true;
    setFailed(false);
    read(credentials, "lead_history", undefined, undefined, lead.leadRef).then(result => {
      if (!current) return;
      if (!result) return revoke.current();
      setData(result);
    }).catch(() => {
      if (current) { setFailed(true); setData(undefined); }
    });
    return () => { current = false; };
  }, [credentials, lead, revision]);

  return <dialog className="observer-lead" ref={dialog} aria-labelledby="observer-lead-title"
    onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="observer-lead-inner">
      <header>
        <div><small>{stage} · Sola lettura</small><h2 id="observer-lead-title">{lead.name || "Senza nome"}</h2></div>
        <button type="button" className="btn small" onClick={close}>Chiudi</button>
      </header>
      {failed ? <div role="alert" className="notice err">Scheda non disponibile.
        <button type="button" className="btn small" onClick={() => retry(n => n + 1)}>Riprova</button></div>
        : !data ? <p role="status">Caricamento scheda…</p> : <>
          <section aria-label="Note del lead" className="call-notes">
            <strong>Note del lead</strong>
            {!data.notes.length ? <small>Nessuna nota per questo lead.</small> : <>
              <p>{data.notes[0]}</p>
              {data.notes.length > 1 && <details>
                <summary>Altre note ({data.notes.length - 1})</summary>
                {data.notes.slice(1).map((note, i) => <p key={i}>{note}</p>)}
              </details>}
            </>}
          </section>
          <section className="lead-timeline" aria-label="Storico del lead">
            <h3>Storico</h3>
            <ol>{data.history.slice(0, limit).map((item, i) => <li key={i}>
              <b>{item.title}</b>
              <small>{romeStamp(item.at)}{item.actor && " · " + item.actor}</small>
              {item.detail && <p>{item.detail}</p>}
              {item.scheduled && <p>{item.before ? "Spostato dal " + romeStamp(item.before) + " al " : "Fissato per il "}
                {romeStamp(item.scheduled)}</p>}
            </li>)}</ol>
            {data.history.length > limit && <button className="btn" type="button" onClick={() => setLimit(n => n + 30)}>
              Mostra altri ({data.history.length - limit})</button>}
          </section>
        </>}
    </div>
  </dialog>;
}

function Workspace(
  { credentials, initial, onExit }: { credentials: Credentials; initial: Board; onExit: (message: string) => void },
) {
  const [tab, setTab] = useState<View>("pipeline");
  const [board, setBoard] = useState(initial);
  const [leadRef, openLead] = useState<string>();
  const activeLead = leadRef ? board.leads.find(l => l.leadRef === leadRef) : undefined;
  const [search, setSearch] = useState("");
  const [start, setStart] = useState(monday);
  const [view, setView] = useState<CalendarView>(() => window.innerWidth < 760 ? "agenda" : "week");
  const [schedule, setSchedule] = useState<Schedule>();
  const [selected, setSelected] = useState<Slot>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const first = useRef(true);
  const exit = useRef(onExit);
  exit.current = onExit;
  useEffect(() => {
    let active = true;
    let pending = false;
    async function update() {
      if (pending) return;
      pending = true;
      setBusy(true);
      try {
        const result = await read(credentials, tab, start);
        if (!active) return;
        if (!result) return exit.current("Accesso revocato o non più valido.");
        if (tab === "calendar") {
          setSchedule(result);
          setSelected(prev => prev && (result as Schedule).events.find(
            slot => prev.noteRef ? slot.noteRef === prev.noteRef : !slot.noteRef &&
              slot.at === prev.at && slot.title === prev.title && slot.endAt === prev.endAt
          ));
        }
        else {
          setBoard(result);
          openLead(ref => ref && (result as Board).leads.some(l => l.leadRef === ref) ? ref : undefined);
        }
        setError("");
      } catch {
        if (active) setError("Aggiornamento non riuscito. Riprova.");
      } finally {
        pending = false;
        if (active) setBusy(false);
      }
    }
    setSelected(undefined);
    setSchedule(undefined);
    setBusy(false);
    setError("");
    if (!first.current) void update();
    first.current = false;
    const timer = window.setInterval(update, 60000);
    window.addEventListener("focus", update);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [tab, start, refresh, credentials]);
  const filtered = board.leads.filter((l) =>
    l.name?.toLowerCase().includes(search.trim().toLowerCase()) || !search.trim()
  );
  const days = Array.from({ length: 7 }, (_, i) => new Date(addDays(start, i) + "T12:00:00Z"));
  const events: DisplayEvent[] = (schedule?.events || []).map((slot, i) => ({
    ...slot,
    id: String(i),
    kind: slot.type ? "crm" : "owner",
    observerType: slot.badge ? slot.type : undefined,
    subtitle: [slot.type || "Calendario di Ettore", slot.badge, slot.detail].filter(Boolean).join(" · "),
    skipAsNext: Boolean(slot.state && slot.state !== "moved"),
    onOpen: () => setSelected(slot),
  }));
  return (
    <main className="theme-premium platform-shell observer-shell">
      <div className="observer-bar">
        <div>
          <b>Estetica Premium</b>
          <small>Ettore · Sola lettura</small>
        </div>
        <nav aria-label="Viste">
          <button className={"btn" + (tab === "pipeline" ? " primary" : "")} onClick={() => setTab("pipeline")}>
            Pipeline
          </button>
          <button className={"btn" + (tab === "calendar" ? " primary" : "")} onClick={() => setTab("calendar")}>
            Calendario
          </button>
        </nav>
        <button className="btn" onClick={() => onExit("")}>Esci</button>
      </div>
      {error && (
        <p role="alert" className="notice err">
          {error} <button className="btn" onClick={() => setRefresh((r) => r + 1)}>Riprova</button>
        </p>
      )}
      {tab === "pipeline"
        ? (
          <section className="board-wrap premium">
            <div className="observer-tools">
              <h1>Pipeline di Ettore</h1>
              <span>{filtered.length} lead</span>
              <input
                type="search"
                placeholder="Cerca per nome"
                aria-label="Cerca per nome"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="board">
              {board.stages.map((stage) => {
                const leads = filtered.filter((l) => l.stage_id === stage.id);
                return (
                  <section className="column" key={stage.id}>
                    <div className="col-head">
                      <span className="col-dot" style={{ background: stage.color || "var(--ep-brand)" }} />
                      {stage.name}
                      <span className="col-count">{leads.length}</span>
                    </div>
                    <div className="col-body">
                      {leads.map((lead, i) => (
                        <article className="card" key={lead.leadRef || i}>
                          {lead.leadRef && <button type="button" className="observer-open"
                            aria-label={"Apri note e storico di " + (lead.name || "lead senza nome")}
                            aria-haspopup="dialog" onClick={() => openLead(lead.leadRef)}>›</button>}
                          <div className="name">{lead.name || "Senza nome"}</div>
                          <small>{lead.source && lead.source + " · "}{titleDate(lead.created_at)}</small>
                          {lead.next_action_date && (
                            <div className="tags">
                              <span className="chip">Promemoria · {titleDate(lead.next_action_date)}</span>
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
            {activeLead && <ObserverLead key={activeLead.leadRef} credentials={credentials} lead={activeLead}
              stage={board.stages.find(stage => stage.id === activeLead.stage_id)?.name}
              close={() => openLead(undefined)} onRevoked={() => exit.current("Accesso revocato o non più valido.")} />}
          </section>
        )
        : (
          <section className="calendar-page">
            <header className="calendar-compact-bar">
              <div>
                <h1>Calendario di Ettore</h1>
                <span>{titleDate(start)} – {titleDate(addDays(start, 6))}</span>
              </div>
              <div className="calendar-navigation">
                <button aria-label="Settimana precedente" onClick={() => setStart(addDays(start, -7))}>‹</button>
                <button onClick={() => setStart(monday())}>Oggi</button>
                <button aria-label="Settimana successiva" onClick={() => setStart(addDays(start, 7))}>›</button>
              </div>
              <div className="calendar-views">
                <button aria-pressed={view === "week"} onClick={() => setView("week")}>Settimana</button>
                <button aria-pressed={view === "agenda"} onClick={() => setView("agenda")}>Agenda</button>
              </div>
            </header>
            {busy && !schedule && <p role="status">Caricamento calendario…</p>}
            {schedule && !schedule.googleAvailable && (
              <p className="notice warn">Google non disponibile. Sono visibili solo gli appuntamenti del CRM.</p>
            )}
            {schedule && <CalendarSchedule days={days} events={events} view={view} onViewChange={setView} />}
            {selected && (
              <div className="calendar-modal-overlay" onClick={() => setSelected(undefined)}>
                <section
                  role="dialog"
                  className="calendar-modal"
                  aria-label="Dettagli appuntamento"
                  onClick={(e) => e.stopPropagation()}
                >
                  <h2>{selected.title}</h2>
                  <p><strong>{selected.type || "Calendario di Ettore"}</strong>
                    {selected.badge && " · " + selected.badge}
                    {selected.detail && " · " + selected.detail}
                  </p>
                  <p>
                    {selected.allDay
                      ? titleDate(selected.at) + " · Tutto il giorno"
                      : romeStamp(selected.at) + " – " + romeStamp(selected.endAt).slice(-5)}
                  </p>
                  {selected.noteRef && <ObserverNotes key={selected.noteRef} slot={selected} credentials={credentials}
                    day={start} onRevoked={() => exit.current("Accesso revocato o non più valido.")} />}
                  <button className="btn" onClick={() => setSelected(undefined)}>Chiudi</button>
                </section>
              </div>
            )}
          </section>
        )}
    </main>
  );
}
