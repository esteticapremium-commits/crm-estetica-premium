import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../supabaseClient";
import { withTimeout } from "../async";
import type { Lead, SalesTask } from "../types";
import { bookedLeads, updateDraft, eligibleForSetting, inSettingView, settingLabel, toggleGroup,
  type SettingAction, type SettingRoster, type SettingView } from "../settingSelection";
import SetterRegistrationAdmin from "./SetterRegistrationAdmin";
import "./SettingSelection.css";

type Config = { clientId: string; pipelineId: string; adminId: string; dedicated: boolean; open: () => void };
const empty: SettingRoster = { entries: [], operators: [] };

export function useSettingSelection(config: Config | undefined, leads: Lead[], stages: Record<string,string>, tasks: SalesTask[]) {
  const [roster, setRoster] = useState<SettingRoster>();
  const [monitorId, setMonitorId] = useState<string | null>(null);
  const [view, setView] = useState<SettingView>("draft");
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [toImport, setToImport] = useState<string[]>([]);
  const [local, setLocal] = useState(false);
  const lock = useRef(false);
  const client = config?.clientId, pipeline = config?.pipelineId, admin = config?.adminId;
  const active = Boolean(config && (config.dedicated || picking));
  const mode = config?.dedicated ? view : "pick";
  const storageKey = ["ep-setting-draft",admin,client,pipeline].join(":");

  const run = useCallback(async (action: SettingAction, ids: string[] = [], operator?: string) => {
    if (!admin || !client || !pipeline || lock.current) return false;
    lock.current = true;
    setBusy(true); setError(""); setMessage("");
    try {
      const fromMonitor = action === "withdraw" && !!operator;
      if (fromMonitor) {
        // The general "Assegnati" action can span multiple operators. A card belongs to just one.
        const current = await withTimeout(supabase.rpc("manage_setting_pipeline", {
          p_client: client, p_pipeline: pipeline, p_action: "read", p_ids: [], p_operator: null,
        }));
        const latest = current.data as SettingRoster | null;
        if (current.error || ids.length !== 1 || !latest?.entries.some(entry =>
          entry.lead_id === ids[0] && entry.setter_id === operator && entry.state !== "booked")) {
          if (latest?.entries && latest.operators) setRoster(latest);
          throw new Error("Incarico non disponibile. Aggiorna la pipeline e verifica l’assegnazione.");
        }
      }
      const { data, error } = await withTimeout(supabase.rpc("manage_setting_pipeline", {
        p_client: client, p_pipeline: pipeline, p_action: action, p_ids: ids, p_operator: operator || null,
      }));
      if (error?.code === "PGRST202" && ["read", "add", "remove"].includes(action)) {
        // Drafts can be prepared before the database upgrade. Never grant access locally.
        const draft = updateDraft(localStorage.getItem(storageKey),action,ids);
        if (action !== "read") localStorage.setItem(storageKey,JSON.stringify(draft));
        setLocal(true);
        setRoster({ ...empty, entries: [...draft].map(lead_id => ({lead_id, setter_id:null})) });
      } else {
        if (error || !data?.entries || !data?.operators) throw new Error(error?.message || "Selezione non disponibile.");
        setLocal(false);
        setRoster(data as SettingRoster);
        if (action === "read" && config?.dedicated) {
          const first = (data as SettingRoster).entries.find(entry => entry.setter_id);
          setMonitorId(current => current ?? (data.entries.every((e: {setter_id:string|null}) => e.setter_id)
            ? first?.setter_id || "" : ""));
        }
        try {
          const known = new Set(data.entries.map((item: {lead_id:string})=>item.lead_id));
          const pending = updateDraft(localStorage.getItem(storageKey),"read",[]).filter(id=>!known.has(id));
          setToImport(pending);
          if (!pending.length) localStorage.removeItem(storageKey);
          else localStorage.setItem(storageKey,JSON.stringify(pending));
        } catch { setError("Non riesco a verificare eventuali bozze locali."); }
      }
      if (action !== "read") {
        if (!fromMonitor) setMonitorId(action === "assign" ? operator || "" : "");
        setChosen(new Set());
        const labels = {add:"aggiunti alla lista privata",remove:"rimossi dalla lista",assign:"assegnati",withdraw:"riportati nella lista privata"};
        setMessage(fromMonitor ? "Lead rimosso dalla pipeline dell’operatore. Lo trovi in «Da assegnare»."
          : "Lead " + labels[action] + " · " + ids.length);
        if (action === "add" && !config?.dedicated) config?.open();
        else if (!fromMonitor) setView(action === "assign" ? "assigned" : "draft");
      }
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Impossibile aggiornare la selezione. Riprova.");
      return false;
    } finally { lock.current = false; setBusy(false); }
  }, [admin, client, pipeline, storageKey, config?.dedicated, config?.open]);
  useEffect(() => {
    if (active) void run("read");
  }, [active, run]);

  const entries = useMemo(() => new Map(roster?.entries.map(item => [item.lead_id,item])), [roster]);
  const monitor = config?.dedicated ? roster?.operators.find(person => person.id === monitorId) : undefined;
  const booked = useMemo(()=>bookedLeads(tasks),[tasks]);
  const callable = useMemo(()=>new Set(leads.filter(lead=>!booked.has(lead.id)
    && eligibleForSetting(lead,stages[lead.stage_id] || "")).map(lead=>lead.id)),[booked, leads, stages]);
  const available = useMemo(() => leads.filter(lead => {
    const entry = entries.get(lead.id);
    return inSettingView(mode,entry) && (mode !== "pick" || callable.has(lead.id));
  }), [leads, entries, callable, mode]);
  const ids = available.filter(l => chosen.has(l.id)).map(l=>l.id);
  const restricted = mode === "assigned" && ids.some(id => entries.get(id)?.state === "booked");
  const selected = new Set(ids);
  function toggle(rows: Lead[]) {
    if (!busy) setChosen(current => toggleGroup(current,rows.map(row=>row.id)));
  }
  function change(next: SettingView) {
    if (monitor) void run("read");
    setMonitorId(""); setView(next); setChosen(new Set()); setError(""); setMessage("");
  }
  return {
    monitor, showMonitor: (id: string) => {
      setMonitorId(id); setChosen(new Set()); setError(""); setMessage("");
      void run("read");
    },
    importIds:toImport.filter(id=>callable.has(id)), invalid: ids.some(id=>!callable.has(id)),
    active, config, selected, mode, available, entries, roster, local, busy, error, message, restricted, run, toggle, change,
    start: () => { setPicking(true); change("pick"); },
    cancel: () => { setPicking(false); change("draft"); },
  };
}

type Selection = ReturnType<typeof useSettingSelection>;
export const SettingContext = createContext<Selection | null>(null);
export function useSelection() { return useContext(SettingContext); }

export function SelectGroup({ leads, title }: {leads: Lead[]; title: string}) {
  const selection = useSelection();
  if (!selection || !leads.length) return null;
  const all = leads.every(l => selection.selected.has(l.id));
  return <button type="button" className="setting-select-group" aria-pressed={all} disabled={selection.busy}
    aria-label={(all ? "Deseleziona " : "Seleziona ") + title} onClick={() => selection.toggle(leads)}>
    {all ? "Deseleziona" : "Seleziona tutti"} · {leads.length}
  </button>;
}

export function PickLead({lead}: {lead: Lead}) {
  const selection = useSelection();
  if (!selection) return null;
  const entry = selection.entries.get(lead.id);
  return <label className="setting-pick" onClick={e=>e.stopPropagation()} onPointerDown={e=>e.stopPropagation()}>
    <input type="checkbox" checked={selection.selected.has(lead.id)} disabled={selection.busy}
      aria-label={"Seleziona " + (lead.name || lead.phone)} onChange={()=>selection.toggle([lead])} />
    {entry ? settingLabel(entry) : "Seleziona"}
  </label>;
}

export function SettingTools({selection: s, visible}: {selection: Selection; visible: Lead[]}) {
  const [portalOpen,setPortalOpen] = useState(false);
  const portal = useRef<HTMLDialogElement>(null);
  const review = useRef<HTMLDialogElement>(null);
  const [operator,setOperator] = useState("");
  const [action,setAction] = useState<"assign"|"withdraw"|"remove">("assign");
  const [dialogError, setDialogError] = useState("");
  if (!s.active || !s.config) return null;
  const n = s.selected.size;
  const entries = s.roster?.entries || [];
  const assigned = entries.filter(row=>row.setter_id).length;
  const operators = s.roster?.operators || [];
  const canAssign = operators.some(row=>row.id===operator);
  function confirm(next: typeof action) {
    setAction(next); setOperator(""); setDialogError(""); review.current?.showModal();
  }
  const actionText = action === "assign" ? "Assegna" : action === "remove" ? "Rimuovi dalla lista" : "Ritira incarico";
  return <section className="setting-manager" aria-label="Gestione Pipeline Setting">
    <div className="setting-head">
      <div><h1>{s.config.dedicated ? "Pipeline Setting" : "Seleziona per Setting"}</h1>
        <p>{s.monitor ? "Puoi rimuovere i lead da questa pipeline. Le discovery già prenotate restano in calendario."
          : s.mode === "assigned" ? "Controlla chi sta chiamando i centri e gli esiti delle chiamate."
          : s.mode === "pick" ? "Seleziona anche da più colonne. Le schede restano nella pipeline originale."
          : "Lista privata. Solo i lead che assegni saranno visibili a chi chiama."}</p>
      </div>
      {s.config.dedicated && <div className="setting-actions">
        <button className="btn" type="button" disabled={!s.roster || s.local || s.busy} onClick={()=>{setPortalOpen(true);portal.current?.showModal();}}>Accessi e link</button>
        {s.mode !== "pick" && <button className="btn primary" type="button" disabled={s.busy} onClick={()=>s.change("pick")}>+ Scegli lead</button>}
      </div>}
    </div>
    <div className="setting-actions">
      {s.config.dedicated && s.mode !== "pick" && <div className="setting-tabs">
        {operators.map(person => <button key={person.id} type="button" disabled={s.busy}
          aria-pressed={s.monitor?.id === person.id} onClick={()=>s.showMonitor(person.id)}>
          Pipeline di {person.name || person.email}</button>)}
        <button type="button" disabled={s.busy} aria-pressed={!s.monitor && s.mode==="draft"} onClick={()=>s.change("draft")}>Da assegnare · {entries.length-assigned}</button>
        <button type="button" disabled={s.busy} aria-pressed={!s.monitor && s.mode==="assigned"} onClick={()=>s.change("assigned")}>Assegnati · {assigned}</button>
      </div>}
      {s.monitor && <button className="btn small" disabled={s.busy} onClick={()=>void s.run("read")}>Aggiorna</button>}
      {!s.monitor && <>
      {s.mode === "pick" && <button type="button" className="btn" disabled={s.busy} onClick={s.cancel}>Annulla</button>}
      <SelectGroup leads={visible} title="tutti i lead visibili" />
      <span className="setting-count" role="status">{n} selezionati</span>
      {n>0 && <button className="btn small" disabled={s.busy} onClick={()=>s.change(s.mode)}>Azzera</button>}
      {s.mode === "pick" && <button type="button" className="btn primary" disabled={!n || s.busy || !s.roster}
        onClick={()=>void s.run("add",[...s.selected])}>Aggiungi alla lista · {n}</button>}
      {s.mode === "draft" && n>0 && <>
        <button className="btn" disabled={s.busy} onClick={()=>confirm("remove")}>Rimuovi</button>
        <button className="btn primary" disabled={s.busy || s.local || s.invalid} onClick={()=>confirm("assign")}>Assegna · {n}</button>
      </>}
      {s.mode === "assigned" && n>0 && <button className="btn" disabled={s.busy || s.restricted} onClick={()=>confirm("withdraw")}>Ritira incarico</button>}
      {s.mode !== "pick" && <button className="btn small" disabled={s.busy} onClick={()=>void s.run("read")}>Aggiorna</button>}
      </>}
    </div>
    {s.busy && <span role="status">Aggiornamento…</span>}
    {s.local && <p role="status">Bozza privata su questo browser. L’assegnazione richiede l’aggiornamento del database.</p>}
    {s.mode === "draft" && s.invalid && <p>Seleziona solo lead con telefono ancora da contattare o richiamare e senza discovery o demo in agenda.</p>}
    {!s.monitor && s.mode === "draft" && !s.local && s.importIds.length>0 && <button className="btn" disabled={s.busy}
      onClick={()=>void s.run("add",s.importIds)}>Importa dalla bozza di questo browser · {s.importIds.length}</button>}
    {s.restricted && <p>Le discovery già prenotate restano nello storico.</p>}
    {s.error && <p className="notice err" role="alert">{s.error}</p>}
    {s.message && <p role="status">{s.message}</p>}
    <dialog className="setting-dialog" ref={portal} aria-label="Accessi e link" onClose={()=>{setPortalOpen(false);void s.run("read");}}>
      <button type="button" className="btn small" onClick={()=>portal.current?.close()}>Chiudi</button>
      {portalOpen && <SetterRegistrationAdmin clientId={s.config.clientId}/>}
    </dialog>
    <dialog className="setting-dialog" ref={review} aria-label={actionText} onCancel={event=>{if(s.busy)event.preventDefault();}}>
      <h2>{actionText} · {n} lead</h2>
      {action === "assign" && (operators.length ? <label>Chi effettuerà le chiamate
        <select value={operator} disabled={s.busy} onChange={e=>setOperator(e.target.value)}>
          <option value="">Scegli una persona</option>
          {operators.map(o=><option key={o.id} value={o.id}>{o.name} · {o.email}</option>)}
        </select></label> : <p>Nessun operatore attivo. Quando vorrai, usa «Accessi e link» per invitare la persona e approvarne la richiesta.</p>)}
      <p>{action==="assign" ? "La persona selezionata vedrà i recapiti dei centri elencati e potrà fissare discovery con te." :
        action==="remove" ? "I contatti rimarranno nella pipeline commerciale." : "I lead torneranno nella lista privata. Lo storico delle chiamate resterà nel CRM."}</p>
      <ul>{s.available.filter(l=>s.selected.has(l.id)).map(l=><li key={l.id}>{l.name || l.phone}</li>)}</ul>
      {dialogError && <p role="alert">{dialogError}</p>}
      <div className="setting-actions">
        <button className="btn" type="button" disabled={s.busy} onClick={()=>review.current?.close()}>Annulla</button>
        <button className="btn primary" type="button" disabled={s.busy || !n || (action==="assign" && !canAssign)}
          onClick={async()=>{if(await s.run(action,[...s.selected],action==="assign"?operator:undefined))review.current?.close();
            else setDialogError("Operazione non confermata. Chiudi e aggiorna per verificare la lista.");}}>Conferma</button>
      </div>
    </dialog>
  </section>;
}
