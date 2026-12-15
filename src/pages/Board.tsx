import { SettingContext, PickLead, SelectGroup, SettingTools, useSelection, useSettingSelection } from "./SettingSelection";
import { settingStages } from "../settingSelection";
import { normalizedLeadSource } from "../salesKpi";
import { nextSteps, matchesWork, type WorkFilter } from "../leadWork";
import { leadCallEventTypes, leadCallProgress, type LeadCallActivity, type LeadCallProgress, type LeadGoogleCall } from "../leadCallProgress";
import { googleSaleHistoryOutcomes } from "../googleSales";
import { APPOINTMENT_SHORT_LABELS } from "../appointments";
import { lazy, Suspense, createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { supabase } from "../supabaseClient";
import { withTimeout } from "../async";
import { leadSearchMatcher } from "../leadSearch";
import type { Client, Lead, Pipeline, SalesTask, Stage } from "../types";
import LeadModal from "./LeadModal";
import { romeDay, romeToday } from "../dates";
import { daysSinceLeadWork, latestActivityByLead } from "../leadRecency";

const OperatorBoard = lazy(() => import("./Setter"));
const LeadCallContext = createContext(new Map<string, LeadCallProgress>());
const CALL_REFRESH_MS = 10_000;
const cardAppointmentDate = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const cardArrivalDate = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "numeric", month: "short", year: "numeric" });

const WORK_FILTERS = [
  ["all", "Tutti"],
  ["today", "Da richiamare oggi"],
  ["overdue", "Richiami scaduti"],
  ["missing", "Senza prossimo passo"],
] as const satisfies readonly (readonly [WorkFilter, string])[];

type ActivityStamp = { lead_id: string; created_at: string; occurred_at?: string | null };
type CallHistory = { activities: LeadCallActivity[]; google: LeadGoogleCall[] };
const emptyCallHistory: CallHistory = { activities: [], google: [] };

async function readCallPages<T>(page: (offset: number, end: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await withTimeout(page(offset, offset + 499));
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < 500) return rows;
  }
}

async function readCallHistory(clientId: string): Promise<CallHistory> {
  const [activities, google] = await Promise.all([
    readCallPages<LeadCallActivity>((offset, end) => supabase.from("lead_activities")
      .select("lead_id,event_type,outcome,occurred_at,scheduled_at,created_at,details,event_key")
      .eq("client_id", clientId).in("event_type", leadCallEventTypes).order("id").range(offset, end)),
    readCallPages<LeadGoogleCall>((offset, end) => supabase.from("google_sales_appointments")
      .select("lead_id,appointment_type,outcome,qualified,starts_at,note,early_no_show")
      .eq("client_id", clientId).not("lead_id", "is", null).in("appointment_type", ["discovery", "demo"])
      .in("outcome", [...googleSaleHistoryOutcomes, "pending", "excluded"]).order("id").range(offset, end)),
  ]);
  return { activities: activities.filter(a => a.event_type !== "setting_call" || !a.details?.setter_id), google };
}

// Probabilità di chiusura per fase (impostazione da CRM vendita: il valore
// della pipeline si pondera per la probabilità della fase in cui si trova).
export const STAGE_PROBABILITY: Record<string, number> = {
  "NO ANSWER": 5,
  "NO ANSWER 1-3": 5,
  "NO ANSWER 4-5": 5,
  "RECALL": 15,
  "DISCOVERY": 30,
  "SETTING": 50,
  "NO SHOW": 10,
  "CLOSING": 75,
  "LOST": 0,
  "CLOSED": 100,
};

export default function Board({
  setting,
  client,
  pipeline,
  canEdit,
  meName,
  autoAssign,
  focusLeadId,
  onFocusConsumed,
  canDelete = false,
  canReassign = false,
  admin = false,
  headerTools,
}: {
  setting?: Parameters<typeof useSettingSelection>[0];
  client: Client;
  pipeline: Pipeline;
  canEdit: boolean;
  meName?: string;
  /** Se true, spostando un lead lo si assegna automaticamente a chi lo sposta
   *  (attivo per le segretarie, disattivo per l'admin). */
  autoAssign?: boolean;
  /** Apre in modale il lead arrivato dalla ricerca globale. */
  focusLeadId?: string | null;
  onFocusConsumed?: () => void;
  canDelete?: boolean;
  canReassign?: boolean;
  admin?: boolean;
  headerTools?: ReactNode;
}) {
  const [stages, setStages] = useState<Stage[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [totalLeads, setTotalLeads] = useState(0);
  const [activityStamps, setActivityStamps] = useState<ActivityStamp[]>([]);
  const [completedTaskStamps, setCompletedTaskStamps] = useState<Pick<SalesTask, "lead_id" | "completed_at">[]>([]);
  const [pendingTasks, setPendingTasks] = useState<SalesTask[]>([]);
  const [callHistory, setCallHistory] = useState<CallHistory>(emptyCallHistory);
  const [callHistoryWarning, setCallHistoryWarning] = useState("");
  const [workFilter, setWorkFilter] = useState<WorkFilter>("all");
  const viewDialog = useRef<HTMLDialogElement>(null);
  const [presetView, setPresetView] = useState("all");
  const [pendingContracts, setPendingContracts] = useState<{lead_id:string|null;expires_at:string|null}[]>([]);
  const [contractsWarning, setContractsWarning] = useState("");
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [layout, setLayout] = useState<"kanban" | "table">("kanban");
  const [queue, setQueue] = useState<string[]>([]);
  const [viewName, setViewName] = useState("");
  type SavedView = { name: string; preset?:string; work: WorkFilter; search: string; source: string; owner: string; layout: "kanban" | "table" };
  const viewKey = `ep-views:${client.id}:${meName || "user"}:${pipeline.id}`;
  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [viewMessage, setViewMessage] = useState("");
  useEffect(() => {
    try { const data = JSON.parse(localStorage.getItem(viewKey) || "[]"); setSavedViews(Array.isArray(data) ? data.filter(v => typeof v.name === "string" && ["all", "today", "overdue", "missing"].includes(v.work) && typeof v.search === "string" && typeof v.source === "string" && typeof v.owner === "string" && ["kanban", "table"].includes(v.layout)) : []); } catch { setSavedViews([]); }
    setSearch(""); setSourceFilter(""); setOwnerFilter(""); setWorkFilter("all"); setPresetView("all"); setQueue([]);
  }, [viewKey]);
  function persistViews(next: SavedView[]) {
    try { localStorage.setItem(viewKey, JSON.stringify(next)); setSavedViews(next); setViewMessage("Viste personali salvate su questo browser."); } catch { setViewMessage("Impossibile salvare le viste: lo spazio del browser non è disponibile."); }
  }
  function resetFilters() {
    setSearch("");
    setSourceFilter("");
    setOwnerFilter("");
    setWorkFilter("all");
    setPresetView("all");
  }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeLead, setActiveLead] = useState<Lead | null>(null);
  const [editing, setEditing] = useState<Lead | null>(null);
  const [creatingInStage, setCreatingInStage] = useState<Stage | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const [{ data: st, error: stagesError }, { data: ld, count: leadCount, error: leadsError }, { data: activityData, error: activitiesError }, { data: taskData, error: tasksError }, { data: pendingData, error: pendingError }, contractsResult] = await withTimeout(Promise.all([
        supabase.from("stages").select("*").eq("pipeline_id", pipeline.id).order("position"),
        supabase.from("leads").select("*", { count: "exact" }).eq("pipeline_id", pipeline.id).order("position").order("created_at", { ascending: false }),
        supabase.from("lead_activities").select("lead_id,created_at,occurred_at").eq("client_id", client.id).or("event_type.is.null,event_type.neq.setting_call,details->>setter_id.is.null").order("created_at", { ascending: false }).limit(5000),
        supabase.from("sales_tasks").select("lead_id,completed_at").eq("client_id", client.id).not("completed_at", "is", null).order("completed_at", { ascending: false }).limit(5000),
        supabase.from("sales_tasks").select("*").eq("client_id", client.id).is("completed_at", null).order("due_at").limit(5000),
        supabase.from("contracts").select("lead_id,expires_at").eq("client_id", client.id).is("team_department", null).neq("status", "signed").is("revoked_at", null),
      ]), 20_000, "La pipeline sta impiegando troppo tempo a rispondere.");
      if (stagesError || leadsError || activitiesError || tasksError || pendingError) setError((stagesError || leadsError || activitiesError || tasksError || pendingError)?.message ?? "Errore nel caricamento della pipeline.");
      setPendingContracts(contractsResult.data || []);
      setContractsWarning(contractsResult.error ? "Contratti non disponibili per questa vista." : "");
      setPendingTasks((pendingData || []) as SalesTask[]);
      setStages((st as Stage[]) ?? []);
      setLeads((ld as Lead[]) ?? []);
      setTotalLeads(leadCount ?? ld?.length ?? 0);
      setActivityStamps((activityData as ActivityStamp[]) ?? []);
      setCompletedTaskStamps((taskData as Pick<SalesTask, "lead_id" | "completed_at">[]) ?? []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Errore di connessione durante il caricamento della pipeline.");
    } finally {
      setLoading(false);
    }
  }, [client.id, pipeline.id]);

  useEffect(() => {
    setLoading(true);
    load();
    // Aggiornamento in tempo reale: se un altro venditore sposta un lead,
    // la bacheca si aggiorna da sola.
    const ch = supabase
      .channel(`leads-${pipeline.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "leads",
          // Receive transfers out as well as into the current pipeline.
          filter: `client_id=eq.${client.id}`,
        },
        () => load()
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "lead_activities",
          filter: `client_id=eq.${client.id}`,
        },
        () => load()
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "sales_tasks",
          filter: `client_id=eq.${client.id}`,
        },
        () => load()
      )
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [client.id, pipeline.id, load]);

  useEffect(() => {
    let active = true;
    let loadingCalls = false;
    let lastSnapshot = "";
    setCallHistory(emptyCallHistory);
    setCallHistoryWarning("");
    const refreshCallHistory = async () => {
      if (loadingCalls || document.visibilityState !== "visible") return;
      loadingCalls = true;
      try {
        const history = await readCallHistory(client.id);
        if (!active) return;
        const snapshot = Math.floor(Date.now() / 60_000) + JSON.stringify(history);
        if (snapshot !== lastSnapshot) setCallHistory(history);
        lastSnapshot = snapshot;
        setCallHistoryWarning("");
      } catch {
        if (active) setCallHistoryWarning("Esiti delle chiamate non aggiornati. Il CRM riproverà automaticamente.");
      } finally {
        loadingCalls = false;
      }
    };
    void refreshCallHistory();
    const timer = window.setInterval(refreshCallHistory, CALL_REFRESH_MS);
    document.addEventListener("visibilitychange", refreshCallHistory);
    window.addEventListener("focus", refreshCallHistory);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshCallHistory);
      window.removeEventListener("focus", refreshCallHistory);
    };
  }, [client.id]);

  const steps = useMemo(() => nextSteps(pendingTasks), [pendingTasks]);
  const cardProgress = useMemo(() => leadCallProgress(callHistory.activities, callHistory.google, pendingTasks), [callHistory, pendingTasks]);
  const latestActivity = useMemo(() => latestActivityByLead(activityStamps, completedTaskStamps), [activityStamps, completedTaskStamps]);

  // Nome della fase per ogni lead (per i badge sulle card)
  const leadStageNames = useMemo(() => {
    const m: Record<string, string> = {};
    for (const s of stages) m[s.id] = s.name;
    return m;
  }, [stages]);

  const selection = useSettingSelection(setting, leads, leadStageNames, pendingTasks);
  const scope = selection.active ? selection.available : leads;
  const matchesSearch = useMemo(() => leadSearchMatcher(search), [search]);
  const visibleLeads = useMemo(() => scope.filter(l => {
    const stage = stages.find(s => s.id === l.stage_id)?.name || "";
    const today = romeToday();
    const end = new Date(`${today}T12:00:00Z`); end.setUTCDate(end.getUTCDate() + (7 - end.getUTCDay()) % 7);
    const weekEnd = end.toISOString().slice(0,10);
    const matchesPreset = presetView === "all" || (presetView === "new_ads" && stage === "SETTING" && normalizedLeadSource(l.source) === "ads")
      || (presetView === "closing_week" && pendingTasks.some(t => t.lead_id === l.id && t.appointment_type === "demo" && !t.completed_at && !["held", "no_show", "cancelled"].includes(t.appointment_status || "") && t.due_at >= new Date().toISOString() && romeDay(t.due_at) <= weekEnd))
      || (presetView === "contracts" && pendingContracts.some(c => c.lead_id === l.id && (!c.expires_at || new Date(c.expires_at).getTime() > Date.now())));
    return matchesPreset && matchesWork(l, pendingTasks, workFilter, romeToday(), ["CLOSED", "LOST"].includes(stage))
      && (!sourceFilter || l.source === sourceFilter) && (!ownerFilter || l.assigned_to === ownerFilter)
      && matchesSearch(l);
  }).sort((a,b) => stages.findIndex(s => s.id === a.stage_id) - stages.findIndex(s => s.id === b.stage_id) || a.position-b.position || b.created_at.localeCompare(a.created_at)), [scope, stages, pendingTasks, pendingContracts, presetView, workFilter, sourceFilter, ownerFilter, matchesSearch]);
  const workableLeads = visibleLeads.filter(l => !["CLOSED", "LOST"].includes(stages.find(s => s.id === l.stage_id)?.name || ""));
  function openLead(lead: Lead) { if (selection.active) { selection.toggle([lead]); return; } setQueue(visibleLeads.map(l => l.id)); setEditing(lead); }
  function navigateLead(direction: number) {
    const index = queue.indexOf(editing?.id || "");
    const next = leads.find(l => l.id === queue[index + direction]);
    if (next) setEditing(next);
  }

  // Lead arrivato dalla ricerca globale: apri la sua scheda
  useEffect(() => {
    if (!focusLeadId) return;
    const lead = leads.find((l) => l.id === focusLeadId);
    if (lead) {
      setEditing(lead);
      onFocusConsumed?.();
    }
  }, [focusLeadId, leads, onFocusConsumed]);

  const today = romeToday();
  const workCounts = useMemo(() => WORK_FILTERS.map(([id]) => scope.filter(l =>
    matchesWork(l, pendingTasks, id, today, ["CLOSED", "LOST"].includes(leadStageNames[l.stage_id]))
  ).length), [scope, pendingTasks, today, leadStageNames]);

  const leadsByStage = useMemo(() => {
    const map: Record<string, Lead[]> = {};
    for (const s of stages) map[s.id] = [];
    for (const l of leads) {
      if (!map[l.stage_id]) map[l.stage_id] = [];
      map[l.stage_id].push(l);
    }
    // La posizione viene abbassata quando una card entra in una nuova fase:
    // ordinando ogni colonna qui, il lead spostato compare subito in cima
    // anche durante l'aggiornamento ottimistico, prima del refresh realtime.
    for (const stageLeads of Object.values(map)) {
      stageLeads.sort(
        (a, b) =>
          a.position - b.position ||
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
    }
    return map;
  }, [stages, leads]);

  async function onDragEnd(e: DragEndEvent) {
    setActiveLead(null);
    const leadId = String(e.active.id);
    const targetStageId = e.over ? String(e.over.id) : null;
    if (!targetStageId) return;
    const lead = leads.find((l) => l.id === leadId);
    if (!lead || lead.stage_id === targetStageId) return;

    // Posiziona in cima alla colonna di destinazione
    const minPos = Math.min(
      0,
      ...(leadsByStage[targetStageId] ?? []).map((l) => l.position)
    );
    const newPos = minPos - 1;

    // Chi lavora il lead se lo prende (regola: "ultimo che l'ha lavorato").
    // Attivo solo per le segretarie: gli spostamenti dell'admin non riassegnano.
    const patch: {
      stage_id: string;
      position: number;
      assigned_to?: string;
    } = { stage_id: targetStageId, position: newPos };
    if (autoAssign && meName && meName.trim()) {
      patch.assigned_to = meName.trim();
    }

    // Aggiornamento ottimistico (immediato a schermo)
    setLeads((prev) =>
      prev.map((l) => (l.id === leadId ? { ...l, ...patch } : l))
    );
    const { error } = await supabase
      .from("leads")
      .update(patch)
      .eq("id", leadId);
    if (error) {
      alert("Non è stato possibile spostare il lead: " + error.message);
      load();
    }
    // Chi ha spostato il lead lo registra il database stesso (trigger
    // record_stage_event, che legge il profilo dell'utente autenticato).
    // Nessun aggiornamento manuale qui: evita di "timbrare" eventi sbagliati.
  }

  function onDragStart(e: DragStartEvent) {
    const lead = leads.find((l) => l.id === String(e.active.id));
    setActiveLead(lead ?? null);
  }

  if (loading) return <div className="center-msg">Caricamento bacheca…</div>;
  if (error) return <div className="center-msg">Non è stato possibile caricare la pipeline.<br /><small>{error}</small></div>;
  if (stages.length === 0)
    return (
      <div className="center-msg">
        Questo cliente non ha ancora delle fasi. Aggiungile da
        “Amministrazione”.
      </div>
    );

  if (setting?.dedicated && admin && selection.monitor && selection.roster) {
    return <div className="board-wrap premium setting-supervisor">
      <SettingTools selection={selection} visible={[]} />
      <Suspense fallback={<p role="status">Caricamento pipeline…</p>}>
        <OperatorBoard key={selection.monitor.id} clientId={client.id} admin={true}
          monitorId={selection.monitor.id} entries={selection.roster.entries} />
      </Suspense>
    </div>;
  }
  const isPremium = client.name.startsWith("Estetica");
  const settingStage = stages.find((stage) => stage.name === "SETTING") ?? stages[0];
  const activeFilters = Number(workFilter !== "all") + Number(presetView !== "all")
    + Number(Boolean(search)) + Number(Boolean(sourceFilter)) + Number(Boolean(ownerFilter));
  return (
    <SettingContext.Provider value={selection.active ? selection : null}>
    <LeadCallContext.Provider value={cardProgress}>
      {callHistoryWarning && <div className="notice" role="status">{callHistoryWarning}</div>}
      <DndContext
        sensors={sensors}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        <div className={"board-wrap" + (isPremium ? " premium" : "")}>
          <SettingTools selection={selection} visible={visibleLeads}/>
          <div className="pipeline-view-toolbar pipeline-unified-toolbar" aria-label="Strumenti pipeline">
            <span className="board-lead-total" role="status">{selection.active ? visibleLeads.length + " lead visibili" : totalLeads.toLocaleString("it-IT") + " lead totali"}</span>
            {selection.active ? <div className="section-global-tools"><div className="search-wrap"><div className="search"><span>⌕</span>
              <input aria-label="Filtra lead Setting" placeholder="Filtra per nome, telefono o email…" value={search} onChange={e=>setSearch(e.target.value)}/>
            </div></div></div> : headerTools}
            {setting && !selection.active && <button type="button" className="btn" onClick={selection.start}>Seleziona per Setting</button>}
            <button className="btn pipeline-view-toggle" type="button" aria-haspopup="dialog" onClick={() => viewDialog.current?.showModal()}>
              Viste e filtri{activeFilters > 0 && <span className="pipeline-filter-count" aria-label={`${activeFilters} filtri attivi`}>{activeFilters}</span>}
            </button>
            {canEdit && !selection.active && <button className="btn primary" type="button" onClick={() => setCreatingInStage(settingStage)}>+ Nuovo lead</button>}
          </div>
          <dialog ref={viewDialog} className="pipeline-view-dialog" aria-labelledby="pipeline-view-title">
            <header>
              <h2 id="pipeline-view-title">Viste e filtri</h2>
              <button className="btn" type="button" onClick={() => viewDialog.current?.close()}>Chiudi</button>
            </header>
            <div className="pipeline-view-content">
              <div className="pipeline-view-fields">
                <label>Lavoro sui lead<select value={workFilter} onChange={e => setWorkFilter(e.target.value as WorkFilter)}>
                  {WORK_FILTERS.map(([id, label], index) => <option value={id} key={id}>{label} ({workCounts[index]})</option>)}
                </select></label>
                <label>Vista operativa<select value={presetView} onChange={e => setPresetView(e.target.value)}>
                  <option value="all">Tutti i lead</option><option value="new_ads">Nuovi da Ads · Setting</option><option value="closing_week">Closing da oggi a domenica</option><option value="contracts">Contratti da seguire</option>
                </select></label>
                <label className="pipeline-view-wide">Cerca nella pipeline<input placeholder="Nome, telefono o email…" value={search} onChange={e => setSearch(e.target.value)} /></label>
                <label>Provenienza<select value={sourceFilter} onChange={e => setSourceFilter(e.target.value)}>
                  <option value="">Tutte le provenienze</option>{[...new Set(leads.map(l => l.source).filter(Boolean))].sort().map(s => <option key={s!}>{s}</option>)}
                </select></label>
                <label>Assegnatario<select value={ownerFilter} onChange={e => setOwnerFilter(e.target.value)}>
                  <option value="">Tutti gli assegnatari</option>{[...new Set(leads.map(l => l.assigned_to).filter(Boolean))].sort().map(s => <option key={s!}>{s}</option>)}
                </select></label>
                <label>Visualizzazione<select value={layout} onChange={e => setLayout(e.target.value === "table" ? "table" : "kanban")}>
                  <option value="kanban">Kanban</option><option value="table">Tabella</option>
                </select></label>
              </div>
              <details className="pipeline-saved-views">
                <summary>Viste personali</summary>
                <small>Filtri salvati per te, su questo browser.</small>
                {savedViews.map(v => <div key={v.name}>
                  <button className="btn" type="button" onClick={() => { setWorkFilter(v.work); setPresetView(v.preset || "all"); setSearch(v.search); setSourceFilter(v.source); setOwnerFilter(v.owner); setLayout(v.layout); }}>{v.name}</button>
                  <button className="btn" type="button" aria-label={`Elimina vista ${v.name}`} onClick={() => persistViews(savedViews.filter(item => item.name !== v.name))}>×</button>
                </div>)}
                <form onSubmit={e => { e.preventDefault(); if (!viewName.trim()) return; persistViews([...savedViews.filter(v => v.name !== viewName.trim()), {name:viewName.trim(),preset:presetView,work:workFilter,search,source:sourceFilter,owner:ownerFilter,layout}]); setViewName(""); }}>
                  <input aria-label="Nome vista" placeholder="Nome della vista" maxLength={60} value={viewName} onChange={e => setViewName(e.target.value)} required />
                  <button className="btn" type="submit">Salva vista</button>
                </form>
                <small role="status">{viewMessage}</small>
              </details>
            </div>
            <footer>
              {activeFilters > 0 && <button className="btn" type="button" onClick={resetFilters}>Azzera filtri</button>}
              <button hidden={selection.active} className="btn" type="button" disabled={!workableLeads.length} onClick={() => { viewDialog.current?.close(); setQueue(workableLeads.map(l => l.id)); setEditing(workableLeads[0]); }}>
                Lavora la lista · {workableLeads.length}
              </button>
              <button className="btn primary" type="button" onClick={() => viewDialog.current?.close()}>Mostra lead · {visibleLeads.length}</button>
            </footer>
          </dialog>
          {presetView === "contracts" && contractsWarning && <div className="notice err">{contractsWarning}</div>}
          {selection.active && !scope.length && selection.roster && !selection.busy && <div className="setting-empty">
            <strong>{selection.mode === "draft" ? "Prepara la prima lista di chiamate" : selection.mode === "assigned" ? "Nessun incarico attivo" : "Nessun altro lead disponibile"}</strong>
            <span>{selection.mode === "draft" ? "Scegli i centri dalla tua pipeline, poi decidi quando assegnarli." : selection.mode === "assigned" ? "Gli incarichi confermati compariranno qui." : "Sono disponibili i lead con telefono nelle fasi di primo contatto e richiamo."}</span>
            {selection.mode === "draft" && <button type="button" className="btn primary" onClick={()=>selection.change("pick")}>Scegli lead dalla pipeline</button>}
          </div>}
          {!visibleLeads.length && (!selection.active || scope.length>0) && <div className="pipeline-empty">Nessun lead corrisponde ai filtri. <button className="btn" onClick={resetFilters}>Mostra tutti</button></div>}
          {(!selection.active || scope.length>0) && (layout === "table" ? <div className="pipeline-table-wrap"><table className="pipeline-table"><thead><tr><th>Lead</th><th>Fase</th><th>Provenienza</th><th>Assegnato a</th><th>Prossimo passo</th><th>Valore</th></tr></thead><tbody>{visibleLeads.map(l => { const step = steps.get(l.id); return <tr key={l.id}><td><PickLead lead={l}/><button onClick={() => openLead(l)}>{l.name || "Senza nome"}</button>{l.phone && <a href={`tel:${l.phone.replace(/[^\d+*#,;]/g, "")}`}>Chiama</a>}</td><td>{leadStageNames[l.stage_id]}</td><td>{l.source || "—"}</td><td>{l.assigned_to || "—"}</td><td>{step ? new Date(step.due_at).toLocaleString("it-IT", {timeZone:"Europe/Rome",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}) : l.next_action_date || "Non previsto"}</td><td>{Number(l.value || 0).toLocaleString("it-IT", {style:"currency",currency:"EUR"})}</td></tr>; })}</tbody></table></div> : <div className="board">
            {stages.filter(s=>!selection.active || settingStages.includes(s.name.trim().toUpperCase()) ||
              visibleLeads.some(l=>l.stage_id===s.id)).map((s) => (
              <Column
                key={s.id}
                stage={s}
                leads={(leadsByStage[s.id] ?? []).filter(l => visibleLeads.some(v => v.id === l.id))}
                onOpen={openLead}
                onAdd={canEdit && !selection.active && s.id === settingStage.id ? () => setCreatingInStage(settingStage) : undefined}
                leadStageNames={leadStageNames}
                latestActivity={latestActivity}
              />
            ))}
          </div>)}
        </div>
        <DragOverlay>
          {activeLead ? (
            <LeadCardView
              lead={activeLead}
              stageName={leadStageNames[activeLead.stage_id] ?? ""}
              latestActivity={latestActivity}
            />
          ) : null}
        </DragOverlay>
      </DndContext>

      {editing && (
        <LeadModal
          key={editing.id}
          lead={editing}
          navigation={queue.includes(editing.id) ? {index:queue.indexOf(editing.id), total:queue.length, onPrevious: () => navigateLead(-1), onNext: () => navigateLead(1)} : undefined}
          clientId={client.id}
          stages={stages}
          meName={meName}
          canDelete={canDelete}
          canReassign={canReassign}
          admin={admin}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
          onUpdated={load}
        />
      )}
      {creatingInStage && (
        <LeadModal
          newInStage={creatingInStage}
          clientId={client.id}
          pipelineId={pipeline.id}
          stages={stages}
          meName={meName}
          canReassign={canReassign}
          onClose={() => setCreatingInStage(null)}
          onSaved={() => {
            setCreatingInStage(null);
            load();
          }}
        />
      )}
    </LeadCallContext.Provider>
    </SettingContext.Provider>
  );
}

/* ---------------- Colonna ---------------- */
function Column({
  stage,
  leads,
  onOpen,
  onAdd,
  leadStageNames,
  latestActivity,
}: {
  stage: Stage;
  leads: Lead[];
  onOpen: (l: Lead) => void;
  onAdd?: () => void;
  leadStageNames: Record<string, string>;
  latestActivity: Map<string, string>;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  return (
    <div className={"column" + (isOver ? " drop-hint" : "")}>
      <div className="col-head">
        <span
          className="col-dot"
          style={{ background: stage.color || "#94a3b8" }}
        />
        {stage.name}
        <span className="col-count">{leads.length}</span>
      </div>
      <SelectGroup leads={leads} title={"colonna " + stage.name} />
      <div className="col-body" ref={setNodeRef}>
        {leads.map((l) => (
          <DraggableCard
            key={l.id}
            lead={l}
            onOpen={() => onOpen(l)}
            stageName={leadStageNames[l.stage_id] ?? ""}
            latestActivity={latestActivity}
          />
        ))}
      </div>
      {onAdd && (
        <button className="col-add" onClick={onAdd}>
          + Aggiungi lead
        </button>
      )}
    </div>
  );
}

/* ---------------- Card trascinabile ---------------- */
function DraggableCard({
  lead,
  onOpen,
  stageName,
  latestActivity,
}: {
  lead: Lead;
  onOpen: () => void;
  stageName: string;
  latestActivity: Map<string, string>;
}) {
  const selection = useSelection();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: lead.id, disabled: !!selection,
  });
  return (
    <div
      ref={setNodeRef}
      className={"card" + (isDragging ? " dragging" : "")}
      {...listeners}
      {...(selection ? {} : attributes)}
      onClick={onOpen}
    >
      <PickLead lead={lead} />
      <LeadCardInner lead={lead} stageName={stageName} latestActivity={latestActivity} />
    </div>
  );
}

/* Card usata anche nell'overlay di trascinamento */
function LeadCardView({ lead, stageName, latestActivity }: { lead: Lead; stageName: string; latestActivity: Map<string, string> }) {
  return (
    <div className="card" style={{ width: 264 }}>
      <LeadCardInner lead={lead} stageName={stageName} latestActivity={latestActivity} />
    </div>
  );
}

function LeadCardInner({
  lead,
  stageName,
  latestActivity,
}: {
  lead: Lead;
  stageName: string;
  latestActivity: Map<string, string>;
}) {
  const { step, outcome } = useContext(LeadCallContext).get(lead.id) ?? {};
  const awaiting = Boolean(step?.type && Date.parse(step.at) <= Date.now());
  const reminder = !step && lead.next_action_date;
  const idle = daysSinceLeadWork(lead, latestActivity);
  const isDead = ["LOST", "CLOSED"].includes(stageName);
  const callablePhone = (lead.phone ?? "").trim().replace(/[^\d+*#,;]/g, "");
  return (
    <>
      <div className="card-name-row">
        <div className="card-identity">
          <div className="name">{lead.name || "(senza nome)"}</div>
          <time className="card-arrival" dateTime={lead.created_at}>Arrivato il {cardArrivalDate.format(new Date(lead.created_at))}</time>
        </div>
        {callablePhone && (
          <a
            className="card-call-button"
            href={`tel:${callablePhone}`}
            aria-label={`Chiama ${lead.name || callablePhone}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            Chiama
          </a>
        )}
      </div>
      {lead.value ? (
        <div className="deal-value">
          € {Number(lead.value).toLocaleString("it-IT")}
        </div>
      ) : null}
      {lead.phone && (
        <div className="row">
          <span aria-hidden="true">Tel</span>
          <a href={`tel:${callablePhone}`} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            {lead.phone}
          </a>
        </div>
      )}
      {lead.email && (
        <div className="row">
          <span aria-hidden="true">Email</span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
            {lead.email}
          </span>
        </div>
      )}
      {(step || outcome || reminder) && <div className="card-next-step">
        {step && <div className={awaiting ? "card-step-line awaiting" : "card-step-line"}>
          <b>{step.type ? APPOINTMENT_SHORT_LABELS[step.type] + (awaiting ? " · Esito da registrare" : " · Prenotata") : "Da richiamare"}{step.priority ? " · Priorità" : ""}</b>
          <span><time dateTime={step.at}>{cardAppointmentDate.format(new Date(step.at))}</time>{step.host && <small> · {step.host}</small>}</span>
        </div>}
        {reminder && <div className="card-step-line">
          <b>Promemoria</b>
          <time dateTime={reminder} className={reminder <= romeToday() ? "overdue" : undefined}>
            {new Date(reminder).toLocaleDateString("it-IT", { timeZone: "Europe/Rome", day: "numeric", month: "short" })}
          </time>
        </div>}
        {outcome && <div className={outcome.missed ? "card-step-line missed" : "card-step-line held"}>
          <b>{outcome.type === "contact" ? "Contatto" : APPOINTMENT_SHORT_LABELS[outcome.type]} · {outcome.label}</b>
          <time dateTime={outcome.at}>{cardAppointmentDate.format(new Date(outcome.at))}</time>
        </div>}
      </div>}
      {stageName === "LOST" && lead.lost_reason && (
        <div className="row lost-reason">✗ {lead.lost_reason}</div>
      )}
      <div className="tags">
        {lead.assigned_to && (
          <span className="chip">
            <span className="mini">{lead.assigned_to.trim().charAt(0).toUpperCase()}</span>
            {lead.assigned_to}
          </span>
        )}
        {lead.source && <span className="chip src">{lead.source}</span>}
        {lead.notes && <span className="chip note">Nota</span>}
        {!isDead && idle >= 3 && (
          <span className="chip idle">Nessuna lavorazione da {idle} gg</span>
        )}
      </div>
    </>
  );
}
