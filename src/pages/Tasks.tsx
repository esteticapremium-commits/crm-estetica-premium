import { useHiddenPipeline } from "../pipelineVisibility";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { supabase } from "../supabaseClient";
import type { Client, Lead, Pipeline, SalesTask, Stage } from "../types";
import { romeToday } from "../dates";
import { leadSearchMatcher, leadSearchText } from "../leadSearch";
import { appointmentSubject, deleteAppointment, updateAppointment } from "../appointments";

type View = "today" | "future" | "missing" | "done";
const localDateTime = (date = new Date()) => { const p = (n: number) => String(n).padStart(2, "0"); return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`; };
const dayOf = (iso: string) => { const parts = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso)); const value = (kind: string) => parts.find((part) => part.type === kind)?.value ?? ""; return `${value("year")}-${value("month")}-${value("day")}`; };
const timeOf = (iso: string) => new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" }).format(new Date(iso));
const priorityFirst = (a: SalesTask, b: SalesTask) => Number(Boolean(b.is_priority)) - Number(Boolean(a.is_priority)) || new Date(a.due_at).getTime() - new Date(b.due_at).getTime();

export default function Tasks({ client, pipeline, meName, admin, headerTools, onOpenLead }: { client: Client; pipeline: Pipeline | null; meName: string; admin: boolean; headerTools?: ReactNode; onOpenLead: (lead: Lead) => void }) {
  const [tasks, setTasks] = useState<SalesTask[]>([]); const [leads, setLeads] = useState<Lead[]>([]); const [stages, setStages] = useState<Stage[]>([]); const [view, setView] = useState<View>("today"); const [editing, setEditing] = useState<SalesTask | "new" | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const today = romeToday();
  const hidden = useHiddenPipeline();
  const load = useCallback(async () => { const [a, b, c] = await Promise.all([supabase.from("sales_tasks").select("*").eq("client_id", client.id).order("due_at"), supabase.from("leads").select("*").eq("client_id", client.id), supabase.from("stages").select("*").eq("client_id", client.id).order("position")]); setError(a.error?.message ?? null); setTasks((a.data as SalesTask[]) ?? []); setLeads(((b.data as Lead[]) ?? []).filter(l => !hidden || l.pipeline_id !== hidden)); setStages((c.data as Stage[]) ?? []); }, [client.id, hidden]);
  useEffect(() => { void load(); }, [load]);
  const leadById = useMemo(() => new Map(leads.map((l) => [l.id, l])), [leads]); const stageById = useMemo(() => new Map(stages.map((s) => [s.id, s])), [stages]);
  const scoped = tasks.filter((t) => !pipeline || !t.lead_id || leadById.get(t.lead_id)?.pipeline_id === pipeline.id); const open = scoped.filter((t) => !t.completed_at); const late = open.filter((t) => dayOf(t.due_at) < today); const todayTasks = open.filter((t) => dayOf(t.due_at) === today); const future = open.filter((t) => dayOf(t.due_at) > today); const done = scoped.filter((t) => t.completed_at && dayOf(t.completed_at) === today);
  const activeLeads = leads.filter((l) => (!pipeline || l.pipeline_id === pipeline.id) && !["CLOSED", "LOST"].includes(stageById.get(l.stage_id)?.name ?? "")); const taskLeadIds = new Set(open.map((t) => t.lead_id).filter(Boolean)); const missing = activeLeads.filter((l) => !taskLeadIds.has(l.id)); const list = (view === "today" ? [...late, ...todayTasks] : view === "future" ? future : view === "done" ? done : []).sort(priorityFirst);
  async function complete(task: SalesTask) { const completedAt = new Date().toISOString(); setBusy(true); const { error } = await supabase.from("sales_tasks").update({ completed_at: completedAt, completed_by: meName }).eq("id", task.id); setBusy(false); if (error) setError(error.message); else void load(); }
  return <div className="page tasks-page"><div className="tasks-intro"><div><h1>Attività</h1><p>{admin ? "Preparazione della riunione mattutina: priorità personali e follow-up sui lead, con giorno e orario." : "La tua agenda operativa: task personali e follow-up dei tuoi lead."}</p></div><div className="section-header-actions">{headerTools}<button className="btn primary" onClick={() => setEditing("new")}>+ Nuova attività</button></div></div><div className="task-kpis"><Kpi value={late.length} label="in ritardo" onClick={() => setView("today")} danger /><Kpi value={todayTasks.length} label="da fare oggi" onClick={() => setView("today")} /><Kpi value={future.length} label="in programma" onClick={() => setView("future")} /><Kpi value={missing.length} label="lead senza task" onClick={() => setView("missing")} warn /></div><div className="tasks-tabs"><button className={view === "today" ? "active" : ""} onClick={() => setView("today")}>Riunione mattutina</button><button className={view === "future" ? "active" : ""} onClick={() => setView("future")}>Agenda futura</button><button className={view === "missing" ? "active" : ""} onClick={() => setView("missing")}>Lead da pianificare</button><button className={view === "done" ? "active" : ""} onClick={() => setView("done")}>Completate oggi</button></div>{error && <div className="notice err">Agenda non ancora attiva: {error}</div>}{view === "missing" ? <Missing leads={missing} stages={stageById} onPlan={(lead) => setEditing({ id: "", client_id: client.id, lead_id: lead.id, title: `Follow-up — ${lead.name || "Lead senza nome"}`, description: null, is_priority: false, due_at: new Date().toISOString(), assigned_to: lead.assigned_to || meName, created_by: meName, completed_at: null, completed_by: null, created_at: "", updated_at: "" })} /> : <TaskList list={list} leads={leadById} onEdit={setEditing} onOpen={onOpenLead} onComplete={(task) => void complete(task)} busy={busy} />}{editing && <TaskForm item={editing === "new" ? null : editing} leads={activeLeads} clientId={client.id} meName={meName} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}</div>;
}

function Kpi({ value, label, onClick, danger, warn }: { value: number; label: string; onClick: () => void; danger?: boolean; warn?: boolean }) { return <button className={danger ? "danger" : warn ? "warn" : ""} onClick={onClick}><b>{value}</b><span>{label}</span></button>; }
function TaskList({ list, leads, onEdit, onOpen, onComplete, busy }: { list: SalesTask[]; leads: Map<string, Lead>; onEdit: (task: SalesTask) => void; onOpen: (lead: Lead) => void; onComplete: (task: SalesTask) => void; busy: boolean }) { if (!list.length) return <div className="tasks-empty"><b>Nessuna attività in questa vista.</b><span>Aggiungi una task personale o pianifica il prossimo passo di un lead.</span></div>; return <div className="task-list">{list.map((task) => { const lead = task.lead_id ? leads.get(task.lead_id) : null; return <article className={`task-card${task.is_priority ? " priority" : ""}${task.completed_at ? " completed" : dayOf(task.due_at) < romeToday() ? " overdue" : ""}`} key={task.id}><div className="task-date"><b>{timeOf(task.due_at)}</b><span>{new Date(task.due_at).toLocaleDateString("it-IT", { day: "2-digit", month: "short" })}</span></div><div className="task-lead">{task.is_priority && <em className="task-priority-badge">Prioritaria</em>}<b>{task.title}</b><span>{lead ? lead.name || "Lead senza nome" : "Task personale"} · {task.assigned_to}</span>{task.description && <small>{task.description}</small>}{task.appointment_type && !task.completed_at && <small className="task-calendar-hint">L’esito si registra dal Calendario, così non viene conteggiato due volte.</small>}</div><div className="task-actions">{lead && <button className="btn small" onClick={() => onOpen(lead)}>Apri lead</button>}<button className="btn small" onClick={() => onEdit(task)}>Modifica</button>{!task.completed_at && !task.appointment_type && <button className="btn small done" disabled={busy} onClick={() => onComplete(task)}>Fatto</button>}</div></article>; })}</div>; }
function Missing({ leads, stages, onPlan }: { leads: Lead[]; stages: Map<string, Stage>; onPlan: (lead: Lead) => void }) { if (!leads.length) return <div className="tasks-empty"><b>Tutti i lead attivi hanno almeno una prossima attività.</b><span>La pipeline è sotto controllo.</span></div>; return <div className="task-list">{leads.map((lead) => <article className="task-card overdue" key={lead.id}><div className="task-date"><b>—</b><span>Da fissare</span></div><div className="task-lead"><b>{lead.name || "Lead senza nome"}</b><span>{stages.get(lead.stage_id)?.name || "Fase non definita"}{lead.phone ? ` · ${lead.phone}` : ""}</span></div><div className="task-actions"><button className="btn small primary" onClick={() => onPlan(lead)}>Pianifica</button></div></article>)}</div>; }
function TaskForm({ item, leads, clientId, meName, onClose, onSaved }: { item: SalesTask | null; leads: Lead[]; clientId: string; meName: string; onClose: () => void; onSaved: () => void }) {
  const isAppointment = Boolean(item?.appointment_type);
  const [title, setTitle] = useState(item ? (isAppointment ? appointmentSubject(item) : item.title) : "");
  const [leadId, setLeadId] = useState(item?.lead_id ?? "");
  const [leadSearch, setLeadSearch] = useState("");
  const [due, setDue] = useState(localDateTime(item?.due_at ? new Date(item.due_at) : new Date()));
  const [description, setDescription] = useState(item?.description ?? "");
  const [isPriority, setIsPriority] = useState(Boolean(item?.is_priority));
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const saveLock = useRef(false);
  const selectedLead = leads.find((lead) => lead.id === leadId);
  const query = leadSearchText(leadSearch);
  const matches = query.length < 2 ? [] : leads.filter(leadSearchMatcher(query)).slice(0, 8);
  function chooseLead(lead: Lead) { setLeadId(lead.id); setLeadSearch(""); if (!title) setTitle(`Follow-up — ${lead.name || "Lead"}`); }
  async function save() {
    if (saveLock.current) return;
    if (!title.trim() || !due) return setError("Inserisci attività, data e ora.");
    saveLock.current = true; setBusy(true); setError(null);
    // Un appuntamento non è una task come le altre: spostarlo deve muovere anche
    // l'evento Google e la data pianificata nei KPI, altrimenti il CRM e il
    // calendario raccontano due storie diverse.
    if (item?.id && isAppointment) {
      const result = await updateAppointment(item, { subject: title.trim(), startsAt: new Date(due), note: description });
      saveLock.current = false; setBusy(false);
      if (!result.ok) return setError(result.error || "Appuntamento non aggiornato.");
      return onSaved();
    }
    const data = { title: title.trim(), lead_id: leadId || null, due_at: new Date(due).toISOString(), description: description.trim() || null, is_priority: isPriority, assigned_to: item?.assigned_to || meName, created_by: item?.created_by || meName };
    const res = item?.id ? await supabase.from("sales_tasks").update(data).eq("id", item.id) : await supabase.from("sales_tasks").insert({ ...data, client_id: clientId });
    if (!res.error && leadId) await supabase.from("leads").update({ next_action_date: due.slice(0, 10) }).eq("id", leadId);
    saveLock.current = false; setBusy(false);
    if (res.error) setError(res.error.message); else onSaved();
  }
  async function remove() {
    if (!item?.id) return;
    if (!confirm(isAppointment ? "Eliminare questo appuntamento? Verrà rimosso anche da Google Calendar e dai KPI." : "Eliminare definitivamente questa attività?")) return;
    setBusy(true); setError(null);
    // Prima l'eliminazione da qui lasciava l'evento su Google e la prenotazione
    // nei KPI: le demo annullate restavano contate tra quelle fissate.
    if (isAppointment) {
      const result = await deleteAppointment(item);
      setBusy(false);
      if (!result.ok) return setError(result.error || "Appuntamento non eliminato.");
      return onSaved();
    }
    const { error: deleteError } = await supabase.from("sales_tasks").delete().eq("id", item.id);
    if (deleteError) { setBusy(false); setError(`Attività non eliminata: ${deleteError.message}`); return; }
    if (item.lead_id) {
      const { data: nextTask } = await supabase.from("sales_tasks").select("due_at").eq("lead_id", item.lead_id).is("completed_at", null).order("due_at").limit(1).maybeSingle();
      await supabase.from("leads").update({ next_action_date: nextTask?.due_at ? dayOf(nextTask.due_at) : null }).eq("id", item.lead_id);
    }
    setBusy(false); onSaved();
  }
  return <div className="overlay" onClick={onClose}><div className="modal task-planner" onClick={(e) => e.stopPropagation()}><header><div><h3>{isAppointment ? "Modifica appuntamento" : item?.id ? "Modifica attività" : "Nuova attività"}</h3><p>{isAppointment ? "Spostandolo si aggiornano anche Google Calendar e i KPI." : "Usa una task personale oppure collegala a un lead."}</p></div><button className="x" onClick={onClose}>×</button></header><div className="content">{error && <div className="notice err">{error}</div>}{isAppointment && <div className="notice warn">L’esito di questo appuntamento si registra dal Calendario: da lì conta una volta sola nei KPI.</div>}<div className="field"><label>Cosa deve essere fatto?</label><input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Es. Preparare scaletta call, richiamare Marta…" /></div><label className={`task-priority-option${isPriority ? " active" : ""}`}><input type="checkbox" checked={isPriority} onChange={(e) => setIsPriority(e.target.checked)} /><span><b>Segna come prioritaria</b><small>Verrà evidenziata e mostrata prima delle altre.</small></span></label><div className="field task-lead-search"><label>Collega a un lead <small>(facoltativo)</small></label>{selectedLead ? <div className="selected-task-lead"><span><b>{selectedLead.name || "Lead senza nome"}</b><small>{selectedLead.phone || selectedLead.email || "Lead collegato"}</small></span><button type="button" className="btn small" onClick={() => setLeadId("")}>Rimuovi</button></div> : <><input value={leadSearch} onChange={(e) => setLeadSearch(e.target.value)} placeholder="Cerca nome, telefono o email…" /><small>Lascia vuoto per una task personale.</small>{matches.length > 0 && <div className="task-lead-results">{matches.map((lead) => <button type="button" key={lead.id} onClick={() => chooseLead(lead)}><b>{lead.name || "Lead senza nome"}</b><span>{lead.phone || lead.email || "Nessun recapito"}</span></button>)}</div>}</>}</div><div className="field"><label>Data e orario</label><input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></div><div className="field"><label>Dettagli <small>(facoltativo)</small></label><textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Cosa serve sapere prima di svolgerla?" /></div></div><footer>{item?.id && <button className="btn danger" disabled={busy} onClick={() => void remove()} style={{ marginRight: "auto" }}>Elimina attività</button>}<button className="btn" disabled={busy} onClick={onClose}>Annulla</button><button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? "Salvataggio…" : "Salva attività"}</button></footer></div></div>;
}
