import { HiddenPipeline, excludeArchived } from "./pipelineVisibility";
import { Component, lazy, useCallback, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { isSupabaseConfigured, supabase } from "./supabaseClient";
import { useAuth } from "./useAuth";
import { useTeamPresence } from "./useTeamPresence";
import type { Client, Lead, Pipeline, Stage } from "./types";
import { withTimeout } from "./async";
import { leadSearchFilter, leadSearchText } from "./leadSearch";
function lazyPage<T extends ComponentType<any>>(loader: () => Promise<{ default: T }>) {
  return lazy(() => Promise.race([
    loader(),
    new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("ChunkLoadError: caricamento modulo scaduto")), 15_000)),
  ]));
}

const Campaigns = lazyPage(() => import("./pages/Campaigns"));
const Automazioni = lazyPage(() => import("./pages/Automazioni"));
const Observer = lazyPage(() => import("./pages/Observer"));
const Login = lazyPage(() => import("./pages/Login"));
const LeadModal = lazyPage(() => import("./pages/LeadModal"));
const Setter = lazyPage(() => import("./pages/Setter"));
const SetterRegistration = lazyPage(() => import("./pages/SetterRegistration"));
const Board = lazyPage(() => import("./pages/Board"));
const Admin = lazyPage(() => import("./pages/Admin"));
const Vendite = lazyPage(() => import("./pages/Vendite"));
const FirmaPage = lazyPage(() => import("./pages/FirmaPage"));
const Control = lazyPage(() => import("./pages/Control"));
const EditorialPlan = lazyPage(() => import("./pages/EditorialPlan"));
const TeamContracts = lazyPage(() => import("./pages/TeamContracts"));
const Contracts = lazyPage(() => import("./pages/Contracts"));
const Tasks = lazyPage(() => import("./pages/Tasks"));
const DatabaseLeads = lazyPage(() => import("./pages/DatabaseLeads"));
const Calendar = lazyPage(() => import("./pages/Calendar"));
const PersonalTasks = lazyPage(() => import("./pages/PersonalTasks"));
const Kpi = lazyPage(() => import("./pages/Kpi"));
const TeamActivity = lazyPage(() => import("./pages/TeamActivity"));

const DailySalesReport = lazyPage(() => import("./pages/DailySalesReport"));

type Tab = "setting" | "whatsapp" | "databaseLeads" | "risveglio" | "board" | "sales" | "kpi" | "tasks" | "calendar" | "admin" | "control" | "editorial" | "contracts" | "personal" | "team" | "teamContracts" | "dailyReport";
const sharedTabs: Tab[] = ["risveglio","board", "sales", "kpi", "tasks", "calendar", "control", "contracts"];
const adminTabs: Tab[] = ["setting", "databaseLeads", "dailyReport", "admin", "editorial", "personal", "team", "teamContracts"];
function readNavigation(key: string) {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
function saveNavigation(key: string, value: string) {
  try { window.sessionStorage.setItem(key, value); } catch { /* Lo storage non blocca la navigazione. */ }
}
type NavIconName = "home" | "pipeline" | "tasks" | "calendar" | "sales" | "kpi" | "contracts" | "company" | "editorial" | "revenue" | "comp" | "campaigns" | "settings";

function NavIcon({ name }: { name: NavIconName }) {
  const paths: Record<NavIconName, ReactNode> = {
    home: <><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V21h13V9.5"/><path d="M9.5 21v-7h5v7"/></>,
    pipeline: <><rect x="3" y="4" width="6" height="6" rx="1.5"/><rect x="15" y="4" width="6" height="6" rx="1.5"/><rect x="9" y="14" width="6" height="6" rx="1.5"/><path d="M6 10v2h6m6-2v2h-6v2"/></>,
    tasks: <><path d="m4 6 2 2 4-4"/><path d="M12 6h8"/><path d="m4 13 2 2 4-4"/><path d="M12 13h8"/><path d="m4 20 2 2 4-4"/><path d="M12 20h8"/></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/></>,
    sales: <><path d="M4 18 10 12l4 4 6-9"/><path d="M15 7h5v5"/></>,
    kpi: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/><path d="m3 7 6-4 6 6 6-5"/></>,
    contracts: <><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12h7M9 16h7"/></>,
    company: <><path d="M4 21V8l8-4v17M12 10l8-3v14M2 21h20"/><path d="M8 11h.01M8 15h.01M8 19h.01M16 11h.01M16 15h.01M16 19h.01"/></>,
    editorial: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 2v4M16 2v4M3 9h18M8 13h3M8 17h7"/></>,
    revenue: <><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5c-.8-.7-1.9-1-3.1-1-1.8 0-3 .8-3 2s1 1.8 3 2.2c2.1.4 3.2 1 3.2 2.4 0 1.3-1.2 2.4-3.3 2.4-1.4 0-2.7-.4-3.7-1.2M12 5.5v13"/></>,
    campaigns: <><path d="M4 16a9 9 0 1 1 4 4l-5 1z"/><path d="M8 10h8m-8 4h5"/></>,
    comp: <><circle cx="12" cy="8" r="4"/><path d="M4.5 21c.7-4.2 3.2-6.5 7.5-6.5s6.8 2.3 7.5 6.5"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6 1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/></>,
  };
  return <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg></i>;
}

/** Evita lo schermo bianco se una pagina aperta prova a caricare un file
 * JavaScript della versione precedente subito dopo una nuova pubblicazione. */
class ModuleBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    const isStaleModule = /dynamically imported module|module script|ChunkLoadError/i.test(error.message);
    const recoveryKey = "ep-module-recovery";
    if (isStaleModule && !window.sessionStorage.getItem(recoveryKey)) {
      window.sessionStorage.setItem(recoveryKey, "1");
      window.location.reload();
    }
  }

  componentDidUpdate(previous: Readonly<{ children: ReactNode; resetKey?: string }>) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <div className="center-msg module-error"><b>Aggiornamento disponibile</b><span>La pagina è stata aggiornata. Premi qui per continuare.</span><button className="btn primary" onClick={() => window.location.reload()}>Ricarica pagina</button></div>;
  }
}

export default function App() {
  if (["/osservatore", "/osservatore/"].includes(window.location.pathname)) {
    return <ModuleBoundary><Suspense fallback={<div className="center-msg">Caricamento…</div>}><Observer /></Suspense></ModuleBoundary>;
  }
  return <TeamApp />;
}

function TeamApp() {
  const auth = useAuth();
  const [recoveryFlow] = useState(() =>
    new URLSearchParams(window.location.hash.slice(1)).get("type") === "recovery");
  const [tab, setTab] = useState<Tab>("control");
  const openSetting = useCallback(() => setTab("setting"), []);
  const canManageCampaigns = auth.profile?.role === "admin" && auth.userId === "cc9de596-9011-4d70-b3f5-4c5e49f6cec3";
  const [campaignsMounted, setCampaignsMounted] = useState(false);
  // Mantieni bozze e invii in corso passando alla pipeline nella stessa sessione.
  useEffect(() => {
    if (!canManageCampaigns) setCampaignsMounted(false);
    else if (tab === "whatsapp") setCampaignsMounted(true);
  }, [tab, canManageCampaigns]);
  const [navigationOwner, setNavigationOwner] = useState<string | null>(null);
  const navigationKey = auth.userId && auth.profile ? `ep-navigation:${auth.userId}:${auth.profile.role}` : null;
  const [clients, setClients] = useState<Client[]>([]);
  const [clientId, setClientId] = useState<string | null>(null);
  const hideCauzione = auth.email?.trim().toLowerCase() === "ettoreandrosoni@estetica-premium.it";
  const archivedPipelineId = hideCauzione ? "c5038ac8-5431-47a2-920b-9271dd06593e" : null;
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [pipelineId, setPipelineId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [qResults, setQResults] = useState<Lead[]>([]);
  const [archivedLead, setArchivedLead] = useState<{ lead: Lead; stages: Stage[] } | null>(null);
  const [archiveError, setArchiveError] = useState("");
  const archiveOpenRequest = useRef(0);
  const [focusLeadId, setFocusLeadId] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => window.localStorage.getItem("ep-sidebar-collapsed") === "true"
  );
  const presenceStatus = useTeamPresence(auth, clientId, !/^#\/firma\//.test(window.location.hash));

  useEffect(() => {
    window.localStorage.setItem("ep-sidebar-collapsed", String(sidebarCollapsed));
  }, [sidebarCollapsed]);

  // Dopo un avvio riuscito permettiamo di nuovo il recupero automatico in
  // caso di una pubblicazione futura con file JavaScript differenti.
  useEffect(() => {
    if (auth.loading) return;
    const timer = window.setTimeout(() => window.sessionStorage.removeItem("ep-module-recovery"), 2_000);
    return () => window.clearTimeout(timer);
  }, [auth.loading]);

  // Ogni modulo parte dalla propria intestazione. Senza questo reset la
  // posizione verticale del modulo precedente veniva mantenuta, facendo
  // sembrare troncati titoli e controlli dopo un cambio sezione.
  useLayoutEffect(() => {
    const resetScroll = () => {
      if (!contentRef.current) return;
      contentRef.current.scrollTop = 0;
      contentRef.current.scrollLeft = 0;
    };
    resetScroll();
    const frame = window.requestAnimationFrame(resetScroll);
    const afterModuleMount = window.setTimeout(resetScroll, 180);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(afterModuleMount);
    };
  }, [tab]);

  // Ripristina solo sezioni consentite dopo aver identificato l'utente.
  // Ogni scheda del browser mantiene la propria posizione.
  useEffect(() => {
    if (!navigationKey) { setNavigationOwner(null); return; }
    const saved = readNavigation(navigationKey) as Tab | null;
    const role = auth.profile?.role;
    const allowed = [...sharedTabs, ...(role === "admin" ? adminTabs : []), ...(canManageCampaigns ? ["whatsapp"] : [])];
    setTab(saved === "tasks" ? "board" : saved && allowed.includes(saved) ? saved : role === "venditore" ? "board" : "control");
    setNavigationOwner(navigationKey);
  }, [navigationKey]);

  useEffect(() => {
    if (navigationKey && navigationOwner === navigationKey && !/^#\/firma\//.test(window.location.hash)) {
      saveNavigation(navigationKey, tab);
    }
  }, [navigationKey, navigationOwner, tab]);

  useEffect(() => {
    if (navigationKey && navigationOwner === navigationKey && clientId && pipelineId && pipelines.some((p) => p.id === pipelineId && p.client_id === clientId)) {
      saveNavigation(`${navigationKey}:pipeline:${clientId}`, pipelineId);
    }
  }, [navigationKey, navigationOwner, clientId, pipelineId, pipelines]);

  // Ricerca globale: per nome o telefono, su tutti i lead visibili
  useEffect(() => {
    const term = leadSearchText(q);
    setQResults([]);
    if (auth.profile?.role === "setter" || term.length < 2) return;
    const controller = new AbortController();
    const t = setTimeout(() => {
      excludeArchived(supabase.from("leads")
        .select("id, name, phone, client_id, pipeline_id, stage_id"), archivedPipelineId)
        .or(leadSearchFilter(term, ["name", "phone"]))
        .limit(8)
        .abortSignal(controller.signal)
        .then(({ data }) => {
          if (!controller.signal.aborted) setQResults((data as Lead[]) ?? []);
        });
    }, 250);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [q, auth.profile?.role, archivedPipelineId]);

  function selectLead(l: Lead) {
    setQ("");
    setQResults([]);
    setArchiveError("");
    setArchivedLead(null);
    const request = ++archiveOpenRequest.current;
    if (hideCauzione && l.pipeline_id === archivedPipelineId) {
      void withTimeout(Promise.all([
        supabase.from("leads").select("*").eq("id", l.id).eq("client_id", l.client_id).single(),
        supabase.from("stages").select("*").eq("pipeline_id", l.pipeline_id).order("position"),
      ])).then(([lead, stages]) => {
        if (request !== archiveOpenRequest.current) return;
        if (lead.error || stages.error || !lead.data) throw new Error("Scheda storica non disponibile.");
        setArchivedLead({ lead: lead.data as Lead, stages: (stages.data || []) as Stage[] });
      }).catch(() => {
        if (request === archiveOpenRequest.current) setArchiveError("Non riesco ad aprire la scheda storica. Riprova.");
      });
      return;
    }
    setTab("board");
    setClientId(l.client_id);
    setPipelineId(l.pipeline_id);
    setFocusLeadId(l.id);
  }

  const isAdmin = auth.profile?.role === "admin";
  const isSetter = auth.profile?.role === "setter";
  const meName = auth.profile?.full_name || auth.email || "";

  // CRM singolo: carichiamo solo il cliente Estetica Premium.
  // I clienti di altri progetti non entrano in questa app.
  useEffect(() => {
    if (!auth.profile) return;
    if (auth.profile.role === "setter") { setClients([]); setClientId(null); setWorkspaceError(null); return; }
    setWorkspaceError(null);
    withTimeout(
      supabase
        .from("clients")
        .select("id, name, ingest_token, ghl_pipeline_id, meta_page_id, meta_form_id, meta_ad_account_id, created_at")
        .order("name"),
      15_000,
      "I dati aziendali non rispondono."
    )
      .then(({ data }) => {
        const list = ((data as Client[]) ?? []).filter((c) =>
          c.name.startsWith("Estetica")
        );
        setClients(list);
        // Il venditore vede solo il proprio cliente; l'admin vede comunque
        // solo i clienti Estetica.
        if (auth.profile?.role === "venditore") {
          setClientId(auth.profile.client_id);
        } else if (list.length > 0) {
          setClientId((prev) => prev ?? list[0].id);
        }
      })
      .catch((reason) => setWorkspaceError(reason instanceof Error ? reason.message : "Dati aziendali non disponibili."));
  }, [auth.profile]);

  // Carica le pipeline del cliente selezionato.
  // IMPORTANTE: questo hook deve stare PRIMA di ogni return condizionale,
  // altrimenti React cambia il numero di hook tra un render e l'altro (schermo bianco).
  useEffect(() => {
    if (!clientId) {
      setPipelines([]);
      setPipelineId(null);
      return;
    }
    setWorkspaceError(null);
    withTimeout(
      supabase
        .from("pipelines")
        .select("id, client_id, name, position, meta_form_id, meta_ad_account_id, created_at")
        .eq("client_id", clientId)
        .order("position"),
      15_000,
      "La pipeline non risponde."
    )
      .then(({ data }) => {
        const list = ((data as Pipeline[]) ?? []).filter(p => p.id !== archivedPipelineId);
        setPipelines(list);
        const saved = navigationKey ? readNavigation(`${navigationKey}:pipeline:${clientId}`) : null;
        setPipelineId((prev) => (list.find((p) => p.id === prev) ? prev : list.find((p) => p.id === saved)?.id ?? list[0]?.id ?? null));
      })
      .catch((reason) => setWorkspaceError(reason instanceof Error ? reason.message : "Pipeline non disponibile."));
  }, [clientId, navigationKey, archivedPipelineId]);

  if (!isSupabaseConfigured) {
    return <div className="center-msg">Configurazione mancante. Imposta <b>VITE_SUPABASE_URL</b> e <b>VITE_SUPABASE_ANON_KEY</b> nelle variabili d’ambiente di Vercel.</div>;
  }

  // Link pubblico di firma: #/firma/<token> — nessun login richiesto.
  // Le dichiarazioni degli hook restano tutte sopra questo return.
  const firmaMatch = window.location.hash.match(/^#\/firma\/([^/]+)/);
  if (firmaMatch) {
    return <ModuleBoundary><Suspense fallback={<div className="center-msg">Caricamento documento…</div>}><FirmaPage token={firmaMatch[1]} /></Suspense></ModuleBoundary>;
  }

  const registration = window.location.hash.match(/^#\/setting-(registrazione|attiva)\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i);
  if (registration) return <ModuleBoundary><Suspense fallback={<div className="center-msg">Caricamento…</div>}>
    <SetterRegistration token={registration[2]} activation={registration[1] === "attiva"} />
  </Suspense></ModuleBoundary>;

  if (/^#\/setter-(registrazione|attiva)\//i.test(window.location.hash)) {
    return <div className="center-msg">Questo link di registrazione non è più attivo.</div>;
  }

  if (recoveryFlow) {
    return <ModuleBoundary><Suspense fallback={<div className="center-msg">Caricamento…</div>}><Login recovery /></Suspense></ModuleBoundary>;
  }

  if (auth.loading || (navigationKey && navigationOwner !== navigationKey)) {
    return <div className="center-msg">Caricamento…</div>;
  }
  if (auth.error) {
    return <div className="center-msg module-error"><b>Connessione temporaneamente non disponibile</b><span>{auth.error}</span><button className="btn primary" onClick={() => window.location.reload()}>Riprova</button></div>;
  }
  if (!auth.userId) {
    return <ModuleBoundary><Suspense fallback={<div className="center-msg">Caricamento…</div>}><Login /></Suspense></ModuleBoundary>;
  }
  if (!auth.profile) {
    return (
      <div className="center-msg">
        Il tuo account non ha ancora un profilo. Chiedi all'amministratore di
        assegnarti un cliente.
        <br />
        <button
          className="btn"
          style={{ marginTop: 12 }}
          onClick={() => supabase.auth.signOut()}
        >
          Esci
        </button>
      </div>
    );
  }

  // The restricted operator never mounts the sales workspace or its global search.
  if (isSetter) {
    return <main className="app theme-premium platform-shell setting-login">
      <header><b>{meName}</b><button className="btn" onClick={()=>supabase.auth.signOut()}>Esci</button></header>
      <ModuleBoundary><Suspense fallback={<div className="center-msg">Caricamento…</div>}>
        {auth.profile.client_id ? <Setter key={auth.profile.id} clientId={auth.profile.client_id} admin={false} />
          : <p>Azienda non disponibile.</p>}
      </Suspense></ModuleBoundary>
    </main>;
  }

  const currentClient = clients.find((c) => c.id === clientId) ?? null;
  const currentPipeline = pipelines.find((p) => p.id === pipelineId) ?? null;
  const manageSetting = isAdmin && hideCauzione && currentClient?.name === "Estetica Premium";
  const boardPipeline = currentPipeline ?? pipelines[0] ?? null;
  const headerTools = !["editorial", "contracts", "personal", "team", "databaseLeads"].includes(tab) ? (
    <div className="section-global-tools">
      {pipelines.length > 1 && ["board", "setting", "sales", "tasks"].includes(tab) && (
        <select className="select" value={(tab === "board" ? boardPipeline?.id : pipelineId) ?? ""} onChange={(e) => setPipelineId(e.target.value)} title="Scegli la pipeline">
          {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
      <div className="search-wrap"><div className="search"><span>⌕</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca lead…" /></div>
        {qResults.length > 0 && <div className="search-results">{qResults.map((l) => <div className="sr" key={l.id} onClick={() => selectLead(l)}><span><b>{l.name || "(senza nome)"}</b>{l.phone}</span><span>{clients.find((c) => c.id === l.client_id)?.name ?? ""}</span></div>)}</div>}
      </div>
    </div>
  ) : null;

  return (
    <HiddenPipeline.Provider value={archivedPipelineId}>
    <div className={`app theme-premium platform-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
      <aside className="sidebar">
        <div className="brand" aria-label="Estetica Premium"><div className="brand-logo">EP</div></div>
        <button className="sidebar-toggle" type="button" onClick={() => setSidebarCollapsed((v) => !v)} aria-label={sidebarCollapsed ? "Espandi barra laterale" : "Riduci barra laterale"} title={sidebarCollapsed ? "Espandi menu" : "Riduci menu"}>{sidebarCollapsed ? "›" : "‹"}</button>
        <nav className="side-nav" aria-label="Navigazione principale">
          <span className="nav-label">{isAdmin ? "Azienda" : "Generale"}</span>
          <button title="Panoramica" className={tab === "control" ? "active" : ""} onClick={() => setTab("control")}><NavIcon name="home" /> Panoramica</button>
          <span className="nav-label">CRM</span>
          <button title="Pipeline" className={tab === "board" ? "active" : ""} onClick={() => setTab("board")}><NavIcon name="pipeline" /> Pipeline</button>
          {manageSetting && <button title="Pipeline Setting" className={tab === "setting" ? "active" : ""} onClick={openSetting}><NavIcon name="tasks" /> Pipeline Setting</button>}
          {isAdmin && <button title="Database Leads" className={tab === "databaseLeads" ? "active" : ""} onClick={() => setTab("databaseLeads")}><NavIcon name="company" /> Database Leads</button>}
          <button title="Calendario" className={tab === "calendar" ? "active" : ""} onClick={() => setTab("calendar")}><NavIcon name="calendar" /> Calendario</button>
          <button title="Vendite" className={tab === "sales" ? "active" : ""} onClick={() => setTab("sales")}><NavIcon name="sales" /> Vendite</button>
          <button title="Automazioni" className={tab === "risveglio" ? "active" : ""} onClick={() => setTab("risveglio")}><NavIcon name="pipeline" /> Automazioni</button>
          {canManageCampaigns && (
            <button type="button" title="Campagne WhatsApp" className={tab === "whatsapp" ? "active" : ""}
              onClick={() => setTab("whatsapp")}><NavIcon name="campaigns" /> Campagne WhatsApp</button>
          )}
          <button title="KPI vendite" className={tab === "kpi" ? "active" : ""} onClick={() => setTab("kpi")}><NavIcon name="kpi" /> KPI vendite</button>
          <button title="Contratti" className={tab === "contracts" ? "active" : ""} onClick={() => setTab("contracts")}><NavIcon name="contracts" /> Contratti</button>
          {isAdmin && <><span className="nav-label">Azienda</span><button title="Resoconto giornaliero" className={tab === "dailyReport" ? "active" : ""} onClick={() => setTab("dailyReport")}><NavIcon name="kpi" /> Resoconto giornaliero</button><button title="Contratti team" className={tab === "teamContracts" ? "active" : ""} onClick={() => setTab("teamContracts")}><NavIcon name="contracts" /> Contratti team</button><button title="Attività del team" className={tab === "team" ? "active" : ""} onClick={() => setTab("team")}><NavIcon name="comp" /> Attività del team</button><button title="Task Aziendali" className={tab === "personal" ? "active" : ""} onClick={() => setTab("personal")}><NavIcon name="company" /> Task Aziendali</button><button title="Piano editoriale" className={tab === "editorial" ? "active" : ""} onClick={() => setTab("editorial")}><NavIcon name="editorial" /> Piano editoriale</button><span className="nav-label">Sistema</span><button title="Impostazioni" className={tab === "admin" ? "active" : ""} onClick={() => setTab("admin")}><NavIcon name="settings" /> Impostazioni</button></>}
        </nav>
        <details className={`presence-disclosure ${presenceStatus}`}><summary title="Informazioni sulla registrazione della presenza CRM"><span aria-hidden="true">●</span><b>{presenceStatus === "recording" ? "Presenza CRM registrata" : presenceStatus === "connecting" ? "Registro presenza in connessione" : "Registro presenza non disponibile"}</b></summary><div><b>Registro di utilizzo del CRM</b><p>Registriamo apertura, ultima presenza e intervalli di utilizzo stimato, consultabili dall’amministratore per organizzare il lavoro del team. Nessun testo digitato o screenshot viene raccolto.</p><p>Il CRM in primo piano con interazioni recenti è considerato in uso. I tempi non rappresentano le ore lavorate. Conservazione: 30 giorni. Per informazioni e accesso ai tuoi dati, rivolgiti al titolare.</p></div></details>
        <div className="sidebar-user"><div className="avatar">{(auth.profile.full_name || auth.email || "?").charAt(0).toUpperCase()}</div><div><b>{auth.profile.full_name || auth.email}</b><span>{isAdmin ? "Amministratore" : "Venditore"}</span></div><button title="Esci" onClick={() => supabase.auth.signOut()}>↪</button></div>
      </aside>
      <main className="app-main">
        <div className="app-content" ref={contentRef}><ModuleBoundary resetKey={tab}><Suspense fallback={<div className="center-msg">Caricamento modulo…</div>}>
      {workspaceError && <div className="center-msg module-error"><b>Connessione temporaneamente non disponibile</b><span>{workspaceError}</span><button className="btn primary" onClick={() => window.location.reload()}>Riprova</button></div>}
      {!workspaceError && <>
      {canManageCampaigns && (tab === "whatsapp" || campaignsMounted) &&
        <Campaigns visible={tab === "whatsapp"} />}
      {tab === "databaseLeads" && isAdmin && currentClient && <DatabaseLeads key={currentClient.id} clientId={currentClient.id} />}
      {(tab === "board" || (tab === "setting" && manageSetting)) &&
        (currentClient && boardPipeline ? (
          <Board
            key={[tab,auth.userId,boardPipeline.id].join(":")}
            setting={manageSetting ? {clientId:currentClient.id,pipelineId:boardPipeline.id,adminId:auth.userId,dedicated:tab==="setting",open:openSetting} : undefined}
            client={currentClient}
            pipeline={boardPipeline}
            canEdit={true}
            meName={meName}
            autoAssign={!isAdmin}
            focusLeadId={focusLeadId}
            onFocusConsumed={() => setFocusLeadId(null)}
            canDelete={isAdmin}
            canReassign={isAdmin}
            admin={isAdmin}
            headerTools={tab === "setting" ? null : headerTools}
          />
        ) : (
          <div className="center-msg">Nessuna pipeline disponibile.</div>
        ))}

      {tab === "sales" && currentClient && currentPipeline && (
        <Vendite client={currentClient} pipeline={currentPipeline} headerTools={headerTools} />
      )}

      {tab === "risveglio" && currentClient && <Automazioni key={currentClient.id} clientId={currentClient.id} admin={isAdmin} />}

      {tab === "kpi" && currentClient && (
        <Kpi client={currentClient} meName={meName} admin={isAdmin} headerTools={headerTools} />
      )}

      {tab === "tasks" && currentClient && (
        <Tasks client={currentClient} pipeline={currentPipeline} meName={meName} admin={isAdmin} headerTools={headerTools} onOpenLead={selectLead} />
      )}

      {archiveError && <div className="notice err" role="alert">{archiveError}</div>}
      {hideCauzione && archivedLead && <LeadModal
        key={archivedLead.lead.id}
        lead={archivedLead.lead}
        stages={archivedLead.stages}
        clientId={archivedLead.lead.client_id}
        meName={meName}
        admin={isAdmin}
        canDelete={isAdmin}
        canReassign={isAdmin}
        onClose={() => setArchivedLead(null)}
        onSaved={() => setArchivedLead(null)}
      />}
      {tab === "calendar" && currentClient && (
        <Calendar client={currentClient} meName={meName} userId={auth.userId} admin={isAdmin} headerTools={headerTools} />
      )}

      {tab === "control" && currentClient && (
        <Control client={currentClient} pipelines={pipelines} meName={meName} admin={isAdmin} onOpenLead={selectLead} onOpenCalendar={() => setTab("calendar")} onOpenLegacyTasks={() => setTab("tasks")} />
      )}

      {tab === "editorial" && isAdmin && currentClient && (
        <EditorialPlan clientId={currentClient.id} meName={meName} />
      )}

      {tab === "dailyReport" && isAdmin && currentClient && <DailySalesReport key={currentClient.id} clientId={currentClient.id} />}
      {tab === "personal" && isAdmin && <PersonalTasks headerTools={headerTools} />}

      {tab === "team" && isAdmin && currentClient && <TeamActivity clientId={currentClient.id} headerTools={headerTools} />}

      {tab === "teamContracts" && isAdmin && currentClient && <TeamContracts clientId={currentClient.id} meName={meName} />}

      {tab === "contracts" && <Contracts canManageLinks={isAdmin} />}

      {tab === "admin" && isAdmin && <Admin clients={clients} headerTools={headerTools} showObservers={auth.userId === "cc9de596-9011-4d70-b3f5-4c5e49f6cec3"} />}
      </>}
        </Suspense></ModuleBoundary></div>
      </main>
    </div>
    </HiddenPipeline.Provider>
  );
}
