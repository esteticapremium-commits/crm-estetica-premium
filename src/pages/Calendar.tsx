import { moveGoogleAppointment } from "../googleAppointmentEdit";
import { appointmentRows } from "../leadAppointments";
import CalendarLeadStatus from "../CalendarLeadStatus";
import { rebookingCard } from "../calendarRebookings";
import { romeStamp } from "../dates";
import { calendarBookings } from "../calendarBookings";
import { crmResult } from "../calendarOutcomes";
import { useHiddenPipeline } from "../pipelineVisibility";
import "../calendar-appointments.css";
import CalendarLeadNotes from "../CalendarLeadNotes";
import DiscoverySummary, { CallRecording, RecordingLink } from "../DiscoverySummary";
import { callInfo, useFathomWeek, type Recording } from "../fathomCalendar";
import LeadDateTimePicker from "../LeadDateTimePicker";
import { AppointmentOutcomeChoices, AppointmentTime } from "../AppointmentFields";
import { salesPages } from "../salesReportingData";
import { calendarLeadMatches } from "../calendarLayout";
import { loadGoogleSales } from "../googleSalesData";
import GoogleSaleModal from "../GoogleSaleModal";
import { saleDetails, undatedReason, calendarClosingRevenueKey, googleSaleKey, saleStatus, type GoogleSale } from "../googleSales";
import CalendarSchedule, { type CalendarView, type DisplayEvent } from "../CalendarSchedule";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { withTimeout } from "../async";
import { supabase } from "../supabaseClient";
import type { Client, Lead, SalesRevenueEvent, SalesTask, Stage } from "../types";
import { connectGoogleCalendar, deleteGoogleCalendarEvent, ensureGoogleCalendarConnection, googleCalendarConfigured, googleCalendarConnected, listGoogleCalendarEvents, updateGoogleCalendarEvent, type GoogleEvent } from "../calendarGoogle";
import { defaultAudience } from "../salesKpi";
import { leadAppointments, APPOINTMENT_DURATION, APPOINTMENT_LABELS, APPOINTMENT_SHORT_LABELS, CONFIRMATION_LABEL, CONFIRMATION_MINUTES, GIOVANNI_ID, appointmentSubject, bookConfirmationCall, canReopenSettingForReschedule, confirmationBookingClosingId, createAppointment, deleteAppointment, isAppointmentClosed, isGiovanniSetting, isOwnerManagedDiscovery, outcomeKey, recordAppointmentOutcome, retryAppointmentSync, updateAppointment, usesOwnerDiscoveryCalendar, type AppointmentAudience, type AppointmentOutcome, type AppointmentType } from "../appointments";

import { AppointmentFacts, GoogleAppointmentFacts, formatDateTime } from "../CalendarAppointmentFacts";
import { matchCalendly, type BookingRow } from "../calendlyDiscovery";
import { bookingFields, googleAppointment, indexCalendarSales } from "../calendarSales";
const emptyBookings = () => ({ advanced: new Set<string>(), rebooked: new Map<string, string>() });
const monday = (value: Date) => { const date = new Date(value); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - ((date.getDay() + 6) % 7)); return date; };
const localDateTime = (date: Date) => { const pad = (n: number) => String(n).padStart(2, "0"); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`; };
const ETTORE_ID = "cc9de596-9011-4d70-b3f5-4c5e49f6cec3";
type OwnerCalendarEvent = { title: string; at: string; endAt: string; allDay: boolean };

async function loadOwnerCalendarTitles(from: Date, to: Date): Promise<OwnerCalendarEvent[]> {
  const { data, error } = await withTimeout(supabase.functions.invoke("owner-discovery-calendar", {
    body: { operation: "list_titles", from: from.toISOString(), to: to.toISOString() },
  }));
  if (error || !Array.isArray(data?.events)) throw new Error("Agenda di Ettore non disponibile.");
  return data.events;
}

function calendarEventKey(title: string, at: string) {
  return `${title.trim().toLowerCase()}|${at.length === 10 ? at : Date.parse(at)}`;
}

const eventEnd = (task: SalesTask) => new Date(new Date(task.due_at).getTime() + (task.duration_minutes || 60) * 60 * 1000);
type ClosingAmounts = { contractValue: number; collectedAmount: number; revenueType: SalesRevenueEvent["revenue_type"] };
type Selected = { kind: "crm"; task: SalesTask; lead: Lead | null } | { kind: "google"; event: GoogleEvent };
export default function Calendar({ client, meName, userId, admin = false, headerTools }: { client: Client; meName: string; userId?: string | null; admin?: boolean; headerTools?: ReactNode }) {
  const [view, setView] = useState<CalendarView>(() =>
    window.matchMedia("(max-width: 760px)").matches ? "agenda" : "week");
  const menu = useRef<HTMLDetailsElement>(null);
  const showOwnerCalendar = !admin && userId === GIOVANNI_ID;
  const [ownerEvents, setOwnerEvents] = useState<OwnerCalendarEvent[]>([]);
  const [ownerCalendarError, setOwnerCalendarError] = useState(false);
  const [ownerEvent, setOwnerEvent] = useState<OwnerCalendarEvent | null>(null);
  const [{ advanced: callsWithNextStep, rebooked }, setBookings] = useState(emptyBookings);
  const [bookingError, setBookingError] = useState(false);
  const [googleSales, setGoogleSales] = useState<GoogleSale[]>([]);
  const ownerSync = admin && userId === ETTORE_ID && client.id === "fae0d66c-0e93-4e5e-b6f1-82ad0c47674c";
  const [proposals, setProposals] = useState(new Map<string, string>());
  const [linkFailed, setLinkFailed] = useState(false);
  const [saleRecord, setSaleRecord] = useState<GoogleSale | null>(null);
  const [saleOpen, setSaleOpen] = useState(false);
  const [googleRefreshFailed, setGoogleRefreshFailed] = useState(false);
  const [saleError, setSaleError] = useState<string | null>(null);
  const [leadLoadError, setLeadLoadError] = useState(false);
  const [leadLoading, setLeadLoading] = useState(false);
  const [leadQuery, setLeadQuery] = useState("");
  const [appointmentHost, setAppointmentHost] = useState("");
  const [bookingId, setBookingId] = useState("");
  const [confirmationClosingId, setConfirmationClosingId] = useState<string>();
  const [previousOutcomeKey, setPreviousOutcomeKey] = useState<string>();
  const saveOutcomeLock = useRef(false);
  const hidden = useHiddenPipeline();
  const [tasks, setTasks] = useState<SalesTask[]>([]); const [leads, setLeads] = useState<Lead[]>([]); const [stages, setStages] = useState<Stage[]>([]); const [google, setGoogle] = useState<GoogleEvent[]>([]);
  const [selected, setSelected] = useState<Selected | null>(null); const [createOpen, setCreateOpen] = useState(false); const [editingEvent, setEditingEvent] = useState(false); const [weekStart, setWeekStart] = useState(() => monday(new Date()));
  const [title, setTitle] = useState(""); const [startsAt, setStartsAt] = useState(""); const [durationOverride, setDurationOverride] = useState<number | null>(null); const [note, setNote] = useState(""); const [leadId, setLeadId] = useState(""); const [appointmentType, setAppointmentType] = useState<AppointmentType>("discovery"); const [audienceOverride, setAudienceOverride] = useState<AppointmentAudience | null>(null);
  // Il lucchetto è sincrono: a differenza di `busy`, che dipende da un
  // re-render, blocca il secondo clic anche quando la rete è lenta.
  const saveLock = useRef(false);
  const [editTitle, setEditTitle] = useState(""); const [editStartsAt, setEditStartsAt] = useState(""); const [editNote, setEditNote] = useState(""); const [editError, setEditError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState("");
  const [error, setError] = useState<string | null>(null); const [formError, setFormError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const weekEnd = useMemo(() => { const date = new Date(weekStart); date.setDate(date.getDate() + 7); return date; }, [weekStart]);
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => { const date = new Date(weekStart); date.setDate(date.getDate() + index); return date; }), [weekStart]);
  const loadVersion = useRef(0);
  const [loading, setLoading] = useState(false);
  const readSchedule = useCallback(() => withTimeout(Promise.all([
      supabase.from("sales_tasks").select("*").eq("client_id", client.id)
        .gte("due_at", weekStart.toISOString()).lt("due_at", weekEnd.toISOString()).order("due_at"),
      supabase.from("stages").select("*").eq("client_id", client.id),
      loadGoogleSales(client.id),
    ])), [client.id, weekStart, weekEnd]);
  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true); setError(null); setGoogleRefreshFailed(false);
    setProposals(new Map()); setLinkFailed(false);
    setLeadLoading(true); setLeadLoadError(false);
    void withTimeout(salesPages<Lead>("leads", client.id)).then(
      data => {
        if (version === loadVersion.current) { setLeads(data); setLeadLoading(false); }
      },
      () => {
        if (version === loadVersion.current) { setLeads([]); setLeadLoadError(true); setLeadLoading(false); }
      },
    );
    try {
    const [taskResult, stageResult, saleResult] = await readSchedule();
    if (version !== loadVersion.current) return;
    const failure = taskResult.error || stageResult.error;
    if (failure) throw new Error(failure.message);
    setSaleError(saleResult.error ? "Registro vendite Google non disponibile. Riprova prima di classificare una call." : null);
    setGoogleSales((saleResult.data as GoogleSale[]) || []);
    const weekTasks = (taskResult.data as SalesTask[]) || [];
    setStages((stageResult.data as Stage[]) || []);
    const [personal, shared] = await Promise.allSettled([
      ensureGoogleCalendarConnection().then(connected => connected ? listGoogleCalendarEvents(weekStart, weekEnd) : []),
      showOwnerCalendar ? loadOwnerCalendarTitles(weekStart, weekEnd) : Promise.resolve([]),
      calendarBookings(client.id, weekStart, weekTasks, saleResult.data || []).catch(() => null).then(bookings => {
        if (version !== loadVersion.current) return;
        setBookings(bookings ?? emptyBookings());
        setBookingError(bookings === null);
        setTasks(weekTasks);
      }),
    ]);
    if (version !== loadVersion.current) return;
    setOwnerEvents(shared.status === "fulfilled" ? shared.value : []);
    setOwnerCalendarError(shared.status === "rejected");
    if (personal.status === "rejected") throw personal.reason;
    setGoogle(personal.value);
    } catch (reason) {
      if (version === loadVersion.current) { setGoogle([]); setError(`Calendario non aggiornato completamente: ${reason instanceof Error ? reason.message : "errore di connessione"}. Riprova con Aggiorna.`); }
    } finally { if (version === loadVersion.current) setLoading(false); }
  }, [client.id, showOwnerCalendar, weekEnd, weekStart, readSchedule]);
  useEffect(() => { void load(); return () => { loadVersion.current += 1; }; }, [load]);
  // Refresh confirmed operator bookings in an open week. Load the complete CRM
  // record rather than the intermediate INSERT, before the Google ID is linked.
  useEffect(() => {
    if (!ownerSync) return;
    let timer: number | undefined;
    const channel = supabase.channel("calendar-discoveries-" + client.id)
      .on("postgres_changes", {
        event: "*", schema: "public", table: "sales_tasks", filter: `client_id=eq.${client.id}`,
      }, payload => {
        if (payload.eventType === "DELETE") return;
        const task = payload.new as SalesTask;
        if (!task.setter_id || task.appointment_type !== "discovery" || !task.google_event_id) return;
        const at = Date.parse(task.due_at);
        if (at < weekStart.getTime() || at >= weekEnd.getTime()) return;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (!document.hidden) void load();
        }, 400);
      }).subscribe();
    return () => {
      window.clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [client.id, ownerSync, weekStart, weekEnd, load]);
  // Refresh external bookings when returning from Calendly, without replacing an open form.
  useEffect(() => {
    if (selected || ownerEvent || createOpen || saleOpen || loading || leadLoading || !googleCalendarConfigured()) return;
    let active = true;
    let refreshing = false;
    const refresh = async () => {
      if (document.hidden || refreshing) return;
      refreshing = true;
      const version = loadVersion.current;
      try {
        // Mantieni visibile l'ultima settimana completa durante l'aggiornamento.
        // Pubblica insieme Google e CRM solo se la vista è ancora la stessa.
        if (!await ensureGoogleCalendarConnection() || !active) return;
        const [events, crm] = await Promise.all([
          listGoogleCalendarEvents(weekStart, weekEnd),
          ownerSync ? Promise.all([readSchedule(), withTimeout(salesPages<Lead>("leads", client.id))]) : null,
        ]);
        if (!active || version !== loadVersion.current || document.hidden) return;
        if (crm) {
          const [[taskResult, stageResult, saleResult], contacts] = crm;
          if (taskResult.error || stageResult.error || saleResult.error) throw new Error("Calendario incompleto");
          const weekTasks = (taskResult.data || []) as SalesTask[];
          const booked = await calendarBookings(client.id, weekStart, weekTasks, saleResult.data);
          if (!active || version !== loadVersion.current || document.hidden) return;
          setBookings(booked);
          setBookingError(false);
          setTasks(weekTasks);
          setStages((stageResult.data || []) as Stage[]);
          setGoogleSales(saleResult.data);
          setLeads(contacts);
          setLeadLoadError(false);
          setSaleError(null);
        }
        setGoogle(events);
        setGoogleRefreshFailed(false);
      } catch {
        if (active && version === loadVersion.current) setGoogleRefreshFailed(true);
      } finally { refreshing = false; }
    };
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 120_000);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [client.id, weekStart, weekEnd, selected, ownerEvent, createOpen, saleOpen, loading, leadLoading, ownerSync, readSchedule]);
  const leadById = useMemo(() => new Map(leads.map((lead) => [lead.id, lead])), [leads]);
  const activeLeads = useMemo(() => hidden ? leads.filter(l => l.pipeline_id !== hidden) : leads, [leads, hidden]);
  useEffect(() => {
    if (!ownerSync || !google.some(e => /\bcalendly\.com\b/i.test(e.description || "")) || loading || leadLoading || leadLoadError || saleError || selected || saleOpen || createOpen) return;
    let active = true;
    const version = loadVersion.current;
    const valid = () => active && version === loadVersion.current;
    async function reconcile() {
      const { data, error } = await withTimeout(supabase.from("lead_activities")
        .select("lead_id,scheduled_at,details").eq("client_id", client.id)
        .eq("event_type", "discovery_booked").like("event_key", "whatsapp:calendly:%")
        .gte("scheduled_at", weekStart.toISOString()).lt("scheduled_at", weekEnd.toISOString())
        .order("id").limit(501));
      if (!valid()) return;
      if (error || !data || data.length > 500) throw new Error("Prenotazioni incomplete");
      const matches = matchCalendly(google, data as BookingRow[], activeLeads, googleSales, tasks);
      setProposals(new Map(matches.map(m => [m.event.id, m.lead.id])));
      const linked = new Map<string, GoogleSale>();
      let failed = false;
      for (const {event, invitee, automatic} of matches) {
        if (!valid()) return;
        if (!automatic) continue;
        const { data: saved, error: issue } = await withTimeout(supabase.rpc("link_calendly_google", {
          p_client_id: client.id, p_invitee: invitee, p_google_key: googleSaleKey(event),
          p_event_id: event.id, p_starts_at: event.start!.dateTime,
        }));
        if (!valid()) return;
        if (issue || !saved?.id) { failed = true; continue; }
        linked.set(saved.id, saved as GoogleSale);
      }
      if (!valid()) return;
      if (linked.size) {
        const merged = [...googleSales.filter(s => !linked.has(s.id)), ...linked.values()];
        const booked = await calendarBookings(client.id, weekStart, tasks, merged).catch(() => null);
        if (!valid()) return;
        if (booked) setBookings(booked);
        setBookingError(booked === null);
        setGoogleSales(merged);
      }
      setLinkFailed(failed);
    }
    void reconcile().catch(() => { if (valid()) setLinkFailed(true); });
    return () => { active = false; };
  }, [ownerSync, google, loading, leadLoading, leadLoadError, saleError, selected, saleOpen, createOpen,
      client.id, weekStart, weekEnd, activeLeads, googleSales, tasks]);
  const matchingLeads = useMemo(() => calendarLeadMatches(activeLeads, leadQuery), [activeLeads, leadQuery]);
  const selectedLead = selected?.kind === "crm" && selected.task.lead_id ? leadById.get(selected.task.lead_id) ?? selected.lead : null;
  async function showAppointmentWeek(start: Date) {
    const week = monday(start);
    if (week.getTime() === weekStart.getTime()) await load();
    else setWeekStart(week);
  }
  const stageNameOf = (lead: Lead | null) => (lead ? stages.find((stage) => stage.id === lead.stage_id)?.name ?? null : null);
  // Un appuntamento con un lead in CLOSED è un appuntamento con un cliente:
  // lo deduciamo, lasciando al venditore la possibilità di correggere.
  const audience = appointmentType === "setting" ? "lead" : audienceOverride ?? defaultAudience(stageNameOf(leadId ? leadById.get(leadId) || null : null));
  const rangeLabel = `${weekStart.toLocaleDateString("it-IT", { day: "numeric", month: "short" })} – ${new Date(weekEnd.getTime() - 86400000).toLocaleDateString("it-IT", { day: "numeric", month: "short", year: "numeric" })}`;
  async function connect(withMeet = false) {
    setBusy(true); setError(null); setSyncNotice("");
    try {
      await connectGoogleCalendar(ownerSync && withMeet);
      await load();
      if (ownerSync && withMeet) {
        const sample = tasks.find(t => t.setter_id && t.lead_id && t.appointment_type === "discovery"
          && t.google_event_id && !t.completed_at && Date.parse(t.due_at) > Date.now()
          && ["scheduled","rescheduled"].includes(t.appointment_status || ""));
        if (!sample) {
          setSyncNotice("Google ricollegato. Il CRM verificherà l’accesso prima di rendere copiabile il link di ogni discovery.");
          return;
        }
        const { data, error } = await withTimeout(supabase.functions.invoke("setter-calendar-booking", {
          body: { action: "verifyMeet", contactId: sample.lead_id, setterId: sample.setter_id, start: sample.due_at },
        }), 25_000);
        if (error || !data?.protected) {
          const details = await error?.context?.json?.().catch(() => undefined);
          throw new Error(details?.error || "Impossibile verificare Google Meet. La copia del link resta bloccata.");
        }
        setSyncNotice("Google Meet collegato. Accesso con approvazione verificato sulla discovery del " + formatDateTime(sample.due_at) + ".");
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Collegamento non riuscito."); }
    finally { setBusy(false); }
  }
  function shiftWeek(amount: number) { setSyncNotice(""); setSelected(null); setOwnerEvent(null); setWeekStart((current) => { const next = new Date(current); next.setDate(next.getDate() + amount * 7); return next; }); }
  function openCreate(date = new Date(), prefill?: { type: AppointmentType; leadId?: string | null; title: string; audience?: AppointmentAudience | null; previousOutcomeKey?: string; startsAt?: Date; confirmationClosingId?: string }) {
    setSyncNotice("");
    setConfirmationClosingId(prefill?.confirmationClosingId);
    const initial = new Date(prefill?.startsAt ?? date);
    if (!prefill?.startsAt) {
      initial.setHours(10, 0, 0, 0);
      if (initial.toDateString() === new Date().toDateString() && initial < new Date()) initial.setTime(Math.ceil(Date.now() / 1_800_000) * 1_800_000);
    }
    setTitle(prefill?.title || ""); setStartsAt(localDateTime(initial)); setDurationOverride(null); setNote(""); setLeadQuery(""); setAppointmentHost(""); setLeadId(prefill?.leadId || ""); setAppointmentType(prefill?.type || "discovery"); setAudienceOverride(prefill?.audience || null); setBookingId(crypto.randomUUID()); setPreviousOutcomeKey(prefill?.previousOutcomeKey); setFormError(null); setCreateOpen(true);
  }
  function chooseAppointmentType(type: AppointmentType) {
    if (type === appointmentType) return;
    if (type === "setting" || appointmentType === "setting") setAppointmentHost("");
    setAppointmentType(type);
    setDurationOverride(null);
  }
  async function saveAppointment() {
    if (saveLock.current) return;
    const lead = leadId ? leadById.get(leadId) : null;
    if (leadId && !lead) return setFormError("Il lead collegato non è disponibile. Aggiorna il calendario e riprova.");
    const subject = title.trim() || lead?.name || "";
    const start = new Date(startsAt);
    const minutes = confirmationClosingId ? CONFIRMATION_MINUTES
      : appointmentType === "demo" ? durationOverride ?? APPOINTMENT_DURATION.demo : APPOINTMENT_DURATION[appointmentType];
    if (!confirmationClosingId && appointmentType === "setting" && !lead) return setFormError("Cerca e seleziona il lead a cui collegare il setting.");
    if (!subject || !Number.isFinite(start.getTime()) || minutes < 15) return setFormError("Inserisci contatto, data e ora.");
    saveLock.current = true; setBusy(true); setFormError(null);
    try {
      const result = confirmationClosingId
        ? await bookConfirmationCall(confirmationClosingId, bookingId, subject, start, note)
        : await createAppointment({
        clientId: client.id, lead: lead || null, type: appointmentType, audience, subject, startsAt: start,
        durationMinutes: minutes, note, requestId: bookingId, previousOutcomeKey, host: appointmentHost || undefined,
      });
      if (!result.ok) return setFormError(result.error || "Appuntamento non salvato.");
      setCreateOpen(false);
      await showAppointmentWeek(start);
      setSyncNotice([result.pipelineWarning, result.warning].filter(Boolean).join(" "));
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : "Prenotazione da verificare. Riprova.");
    } finally {
      saveLock.current = false; setBusy(false);
    }
  }
  async function rebookFromCalendar() {
    const task = selected?.kind === "crm" ? selected.task : null;
    const type = task?.appointment_type || selectedSale?.appointment_type;
    const id = task?.lead_id || selectedSale?.lead_id;
    if (!type || type === "follow_up" || !id || busy) return;
    setBusy(true);
    try {
      const tasks = await leadAppointments(client.id, id);
      const visits = appointmentRows(tasks, googleSales.filter(s => s.lead_id === id));
      if (!visits.history.some(v => v.id === (task?.id || selectedSale?.id) && v.canRebook)) {
        setEditError("Controlla la scheda del lead, c’è già un’altra prenotazione.");
        return;
      }
      setSelected(null);
      openCreate(new Date(), { type, leadId: id, title: task ? appointmentSubject(task) : saleLead?.name || selectedSale?.contact_name || "",
        audience: task?.audience || "lead", previousOutcomeKey: task?.commercial_tracked ? outcomeKey(task.id) : undefined });
    } catch {
      setEditError("Non riesco a verificare le altre prenotazioni. Riprova.");
    } finally { setBusy(false); }
  }

  function beginEdit() {
    if (!selected) return;
    const source = selected.kind === "crm" ? { title: appointmentSubject(selected.task), start: selected.task.due_at, note: selected.task.description || "" }
      : selectedSale ? { title: selectedSale.contact_name, start: (selectedSale.outcome === "rescheduled" && selectedSale.next_action_at) || selectedSale.starts_at, note: saleDetails(selectedSale) }
      : { title: selected.event.summary || "", start: selected.event.start?.dateTime || "", note: selected.event.description || "" };
    if (!source.start) { setEditError("Gli eventi Google di intera giornata non sono modificabili dal CRM."); return; }
    setEditTitle(source.title); setEditStartsAt(localDateTime(new Date(source.start))); setEditNote(source.note); setEditError(null); setEditingEvent(true);
  }

  async function saveEventChanges() {
    if (!selected || !editTitle.trim() || !editStartsAt) return setEditError("Inserisci titolo, data e ora.");
    const start = new Date(editStartsAt);
    if (Number.isNaN(start.getTime())) return setEditError("Data o ora non valide.");
    setBusy(true); setEditError(null);
    try {
      if (selected.kind === "crm") {
        const result = await updateAppointment(selected.task, { subject: editTitle.trim(), startsAt: start, note: editNote });
        if (!result.ok) return setEditError(result.error || "Modifica non riuscita.");
        setSelected(null);
        setEditingEvent(false);
        await showAppointmentWeek(start);
        setSyncNotice(result.warning || "");
        return;
      }
      if (selectedSale) {
        const result = await moveGoogleAppointment(selectedSale, start, editNote);
        if (!result.ok) return setEditError(result.error || "Modifica non riuscita.");
        setSelected(null);
        setEditingEvent(false);
        await showAppointmentWeek(start);
        setSyncNotice(result.warning || "Appuntamento aggiornato");
        return;
      }
      const originalStart = Date.parse(selected.event.start?.dateTime || "");
      const originalEnd = Date.parse(selected.event.end?.dateTime || "");
      const duration = originalEnd - originalStart;
      const end = new Date(start.getTime() + (duration > 0 ? duration : 60 * 60 * 1000));
      await updateGoogleCalendarEvent(selected.event.id, { title: editTitle.trim(), start: start.toISOString(), end: end.toISOString(), description: editNote.trim() });
      setSelected(null);
      setEditingEvent(false);
      await showAppointmentWeek(start);
    } catch (reason) {
      setEditError(reason instanceof Error ? reason.message : "Modifica non riuscita. Riprova.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteSelected() {
    if (!selected || !confirm("Eliminare questo appuntamento?")) return;
    setBusy(true); setEditError(null);
    try {
      if (selected.kind === "crm") {
        const result = await deleteAppointment(selected.task);
        if (!result.ok) return setEditError(result.error || "Eliminazione non riuscita.");
      } else {
        await deleteGoogleCalendarEvent(selected.event.id);
      }
      setSelected(null);
      setEditingEvent(false);
      await load();
    } catch (reason) {
      setEditError(reason instanceof Error ? reason.message : "Eliminazione non riuscita. Riprova.");
    } finally {
      setBusy(false);
    }
  }

  function bookClosingFromDiscovery() {
    if (busy || selected?.kind !== "crm") return;
    const { task } = selected;
    if (task.appointment_type !== "discovery" || task.appointment_status === "cancelled" || (task.lead_id && !leadById.has(task.lead_id))) return;
    setSelected(null);
    openCreate(new Date(), {
      type: "demo",
      leadId: task.lead_id,
      title: appointmentSubject(task),
      audience: task.audience,
    });
  }

  async function setAppointmentOutcome(outcome: AppointmentOutcome, rebook = false, proposalMade?: boolean, markLost = false, closingAmounts?: ClosingAmounts) {
    if (!selected || selected.kind !== "crm" || saveOutcomeLock.current) return;
    const { task } = selected;
    if (rebook && task.lead_id && !leadById.has(task.lead_id)) {
      return setEditError("Il lead collegato non è ancora disponibile. Attendi il caricamento e riprova.");
    }
    if (rebook && outcome === "no_show" && !isAppointmentClosed(task) && Date.parse(task.due_at) > Date.now()) {
      beginEdit();
      return;
    }
    saveOutcomeLock.current = true;
    setBusy(true); setEditError(null);
    try {
      const result = closingAmounts
        ? await withTimeout(supabase.rpc("save_calendar_closing", {
            p_id: task.id, p_expected_updated_at: task.updated_at,
            p_contract_value: closingAmounts.contractValue, p_collected_amount: closingAmounts.collectedAmount,
            p_revenue_type: closingAmounts.revenueType,
          })).then(({ data, error }) => {
            const saved = Array.isArray(data) ? data[0] : data;
            return { ok: saved?.id === task.id && !error, error: error?.message };
          })
        : await recordAppointmentOutcome(task, outcome, task.outcome_minutes || undefined, undefined, proposalMade,
            markLost ? selectedLead?.stage_id : undefined);
      if (!result.ok) {
        if (markLost && result.error?.includes("La fase del lead è cambiata") && task.lead_id) {
          const { data: latestLead } = await supabase.from("leads").select("*")
            .eq("client_id", client.id).eq("id", task.lead_id).maybeSingle();
          if (latestLead) {
            setLeads(current => current.map(lead => lead.id === latestLead.id ? latestLead : lead));
            setSelected({ ...selected, lead: latestLead });
            return setEditError("La fase del lead è cambiata. Verificala nella pipeline prima di salvare.");
          }
        }
        if (result.error?.includes("Appuntamento aggiornato da un collega")) {
          const { data: latest, error } = await supabase.from("sales_tasks").select("*")
            .eq("client_id", client.id).eq("id", task.id).maybeSingle();
          if (!error && latest && latest.appointment_status !== "cancelled") {
            setSelected({ ...selected, task: latest });
            setEditError("Ho ricaricato l’appuntamento. Verifica l’esito e premi di nuovo il pulsante per continuare.");
            return;
          }
        }
        return setEditError(result.error || "Esito non salvato.");
      }
      setSelected(null);
      if (rebook && task.appointment_type) openCreate(new Date(), {
        type: outcome === "qualified" ? "demo" : task.appointment_type === "setting" && outcome === "answered" ? "discovery" : task.appointment_type,
        leadId: task.lead_id, title: appointmentSubject(task), audience: task.audience, previousOutcomeKey: task.lead_id ? outcomeKey(task.id) : undefined,
      });
      await load();
    } catch (reason) {
      setEditError(reason instanceof Error ? reason.message : "Esito da verificare.");
    } finally {
      saveOutcomeLock.current = false;
      setBusy(false);
    }
  }

  async function syncSelected() {
    if (!selected || selected.kind !== "crm" || busy) return;
    setBusy(true); setEditError(null);
    try {
      const result = await retryAppointmentSync(selected.task);
      if (!result.ok) return setEditError(result.error || "Sincronizzazione non riuscita.");
      setSelected(null); await load();
    } catch (reason) {
      setEditError(reason instanceof Error ? reason.message : "Sincronizzazione non riuscita. Riprova.");
    } finally {
      setBusy(false);
    }
  }

  function openConfirmationCall() {
    if (busy || selected?.kind !== "crm") return;
    const { task } = selected;
    const closingId = confirmationBookingClosingId(task);
    if (!closingId) return;
    const earliest = Math.max(eventEnd(task).getTime(), Date.now() + 60_000);
    const start = new Date(Math.ceil(earliest / 1_800_000) * 1_800_000);
    setSelected(null);
    openCreate(undefined, { type: "demo", title: appointmentSubject(task), startsAt: start, confirmationClosingId: closingId });
  }

  const calendarTasks = tasks.filter(task => (!hidden || !task.lead_id || leadById.get(task.lead_id)?.pipeline_id !== hidden) && (task.appointment_type || task.confirmation_for || (!task.completed_at && task.appointment_status !== "cancelled")));
  const visibleTasks = admin && userId === ETTORE_ID
    ? calendarTasks.filter(task => !isGiovanniSetting(task))
    : calendarTasks;
  const canSyncSelected = selected?.kind === "crm" && (isGiovanniSetting(selected.task)
    ? userId === GIOVANNI_ID
    : selected.task.created_by === meName || (selected.task.setter_id && selected.task.assigned_to === meName) ||
      (admin && usesOwnerDiscoveryCalendar(selected.task)));
  const selectedGoogleCopy = selected?.kind === "crm"
    ? google.find(event => event.id === selected.task.google_event_id) : undefined;
  const selectedGoogleTimeMismatch = selected?.kind === "crm" && !!selectedGoogleCopy?.start?.dateTime &&
    Date.parse(selectedGoogleCopy.start.dateTime) !== Date.parse(selected.task.due_at);
  const linkedGoogleIds = new Set(tasks.map(task => task.google_event_id).filter(Boolean));
  const linkedGoogleKeys = new Set(tasks.map(task => task.imported_google_key).filter(Boolean));
  const knownEvents = new Set([
    ...visibleTasks.map(task => calendarEventKey(task.title, task.due_at)),
    ...google.map(event => calendarEventKey(event.summary || "", event.start?.dateTime || event.start?.date || "")),
  ]);
  const sharedCalendarEvents: DisplayEvent[] = showOwnerCalendar ? ownerEvents.flatMap((event, index) =>
    knownEvents.has(calendarEventKey(event.title, event.at)) ? [] : [{
      ...event, id: `owner-${event.at}-${index}`, subtitle: "Calendario di Ettore", kind: "owner",
      onOpen: () => setOwnerEvent(event),
    }]) : [];

  function openEvent(event: Selected) {
    setEditError(null);
    setEditingEvent(false);
    setSelected(event);
  }

  const saleFor = useMemo(() => indexCalendarSales(googleSales), [googleSales]);
  const selectedSale = selected?.kind === "google" ? saleFor(selected.event) : undefined;
  const saleLead = selectedSale?.lead_id ? activeLeads.find(lead => lead.id === selectedSale.lead_id) : undefined;
  const byGoogleId = new Map(google.map(event => [event.id, event]));
  const displayEvents: DisplayEvent[] = [
    ...visibleTasks.map(task => {
      const movedTo = rebooked.get(task.id);
      const result = crmResult(task, callsWithNextStep.has(task.id));
      const label = task.appointment_type ? APPOINTMENT_SHORT_LABELS[task.appointment_type]
        : task.confirmation_for ? CONFIRMATION_LABEL : "Richiamo";
      const status = result.state ? result.label : task.assigned_to || "CRM";
      return {
        id: `crm-${task.id}`, at: task.due_at, endAt: eventEnd(task).toISOString(),
        title: appointmentSubject(task), subtitle: `${label} · ${status}`, kind: "crm" as const,
        call: ownerSync && !movedTo && !["cancelled", "absent"].includes(result.state || "") && (task.appointment_type || task.confirmation_for)
          ? callInfo(task.title, task.lead_id ? leadById.get(task.lead_id) : undefined, byGoogleId.get(task.google_event_id || "")) : undefined,
        state: result.state, badge: result.state && result.label,
        skipAsNext: Boolean(task.completed_at) || isAppointmentClosed(task) || task.appointment_status === "cancelled",
        ...movedTo && rebookingCard(movedTo, label),
        onOpen: () => openEvent({ kind: "crm", task, lead: task.lead_id ? leadById.get(task.lead_id) || null : null }),
      };
    }),
    ...google.filter(event => !linkedGoogleIds.has(event.id) && !linkedGoogleKeys.has(googleSaleKey(event)) && !calendarTasks.some(task => task.title === event.summary && event.start?.dateTime && Math.abs(new Date(task.due_at).getTime()-new Date(event.start.dateTime).getTime())<60000)).map(event => {
      const { at, endAt, title, subtitle, kind, state, status, skipAsNext, sale, changed, label } = googleAppointment(event, saleFor(event));
      const movedTo = sale && rebooked.get(sale.id);
      return {
        id: `google-${event.id}`, at, endAt, title, subtitle, kind, state, badge: state && status, skipAsNext, allDay: !event.start?.dateTime,
        ...movedTo && label && rebookingCard(movedTo, label),
        call: ownerSync && !movedTo && event.start?.dateTime && !changed && !["absent", "moved", "cancelled"].includes(state || "")
          ? callInfo(sale?.title || title, sale?.lead_id ? leadById.get(sale.lead_id) : undefined, event) : undefined,
        onOpen: () => openEvent({ kind: "google", event }),
      };
    }),
    ...sharedCalendarEvents,
  ].filter(event => Number.isFinite(Date.parse(event.at)) && Number.isFinite(Date.parse(event.endAt)));
  const fathom = useFathomWeek(ownerSync, weekStart, weekEnd, loading || leadLoading, displayEvents);
  const selectedRecording = selected && fathom.recordings.get(
    selected.kind === "crm" ? "crm-" + selected.task.id : "google-" + selected.event.id);
  const schedule = displayEvents.map(event => fathom.recordings.has(event.id) ? { ...event, recorded: true } : event);
  return <div className="page calendar-page">
    <header className="calendar-compact-bar">
      <div><h1>Calendario</h1><span aria-live="polite">{rangeLabel}</span></div>
      <div className="calendar-navigation" role="group" aria-label="Navigazione calendario">
        <button type="button" aria-label="Settimana precedente" onClick={() => shiftWeek(-1)}>‹</button>
        <button type="button" onClick={() => { setSyncNotice(""); setSelected(null); setOwnerEvent(null); setWeekStart(monday(new Date())); }}>Oggi</button>
        <button type="button" aria-label="Settimana successiva" onClick={() => shiftWeek(1)}>›</button>
      </div>
      <div className="calendar-views" role="group" aria-label="Vista calendario">
        <button type="button" aria-pressed={view === "week"} onClick={() => setView("week")}>Settimana</button>
        <button type="button" aria-pressed={view === "agenda"} onClick={() => setView("agenda")}>Agenda</button>
      </div>
      <details ref={menu} className="calendar-options">
        <summary className="btn" aria-label="Opzioni calendario">Opzioni</summary>
        <div className="calendar-options-content">
          {headerTools}
          <button className="btn" type="button" onClick={() => { if (menu.current) menu.current.open = false; openCreate(); }}>+ Nuovo appuntamento</button>
          <button className="btn" type="button" disabled={loading} onClick={() => { if (menu.current) menu.current.open = false; setSyncNotice(""); void load(); }}>Aggiorna</button>
          {ownerSync && googleCalendarConfigured() && <button className="btn" type="button" disabled={busy}
            onClick={() => { if (menu.current) menu.current.open = false; void connect(true); }}>Collega Google Meet</button>}
          {googleCalendarConfigured() ? <button className="btn" type="button" disabled={busy} onClick={() => { if (menu.current) menu.current.open = false; void connect(); }}>{googleCalendarConnected() ? "Google collegato" : "Collega Google Calendar"}</button> : <small>Google Calendar da configurare</small>}
        </div>
      </details>
    </header>
    {error && <div className="notice err" role="alert">{error}</div>}
    {linkFailed && <div className="notice warn" role="status">Collegamento Calendly incompleto. Aggiorna il calendario o verifica manualmente la scheda della discovery.</div>}
    {syncNotice && <div className="notice warn" role="status">{syncNotice}</div>}
    {saleError && <div className="notice err" role="alert">{saleError}</div>}
    {showOwnerCalendar && ownerCalendarError && <div className="notice warn" role="status">Calendario di Ettore temporaneamente non disponibile.</div>}
    {bookingError && <div className="notice warn" role="status">Prenotazioni e riprogrammazioni non verificate. Riprova da Opzioni → Aggiorna.</div>}
    {leadLoadError && <div className="notice warn" role="status">La ricerca lead non è disponibile. Riprova da Opzioni → Aggiorna.</div>}
    {loading && <span className="calendar-loading" role="status">Caricamento appuntamenti…</span>}
    <CalendarSchedule days={days} events={schedule} onCreate={openCreate} view={view} onViewChange={setView} />
    {fathom.result && <details className="panel fathom-week">
      <summary>Fathom · {fathom.result.state === "ready"
        ? fathom.result.linked.length + " call collegate"
          + (fathom.result.reviewed?.length ? " · " + fathom.result.reviewed.length + " fuori funnel" : "")
          + (fathom.result.separate.length ? " · " + fathom.result.separate.length + " da verificare" : "")
        : fathom.result.state === "loading" ? "Sincronizzazione…" : "Sincronizzazione non riuscita"}</summary>
      <div className="call-notes-bar"><small>Solo tu · Settimana selezionata</small>
        <button type="button" className="btn small" disabled={fathom.result.state === "loading"} onClick={fathom.refresh}>Aggiorna Fathom</button>
      </div>
      {fathom.result.state === "ready" && <>
        {fathom.result.linked.map(item => {
          const event = displayEvents.find(row => row.id === item.event);
          return event && <div className="fathom-row" key={item.event}>
            <button type="button" onClick={event.onOpen}>{formatDateTime(item.at)} · {event.title}</button>
            <RecordingLink url={item.url} />
          </div>;
        })}
        {!!fathom.result.reviewed?.length && <p>Call verificate senza appuntamento commerciale</p>}
        {fathom.result.reviewed?.map(item => <div className="fathom-row" key={item.url || item.at}>
          <span>{formatDateTime(item.at)} · {item.title}</span><RecordingLink url={item.url} />
        </div>)}
        {!!fathom.result.separate.length && <p>Registrazioni senza un abbinamento sicuro. Puoi aprirle senza associarle a un lead.</p>}
        {fathom.result.separate.map((item, index) => <div className="fathom-row" key={index}>
          <span>{formatDateTime(item.at)} · {item.title}</span><RecordingLink url={item.url} />
        </div>)}
      </>}
    </details>}
    {googleRefreshFailed && <div className="notice warn" role="status">Calendario non aggiornato. Rimane visibile l’ultima versione disponibile. Riprova da Opzioni → Aggiorna.</div>}
    {!saleError && googleSales.some(s => s.starts_at >= weekStart.toISOString() && s.starts_at < weekEnd.toISOString()) && <details className="panel google-sales-pending"><summary>Vendite Google registrate · questa settimana</summary>{googleSales.filter(s => s.starts_at >= weekStart.toISOString() && s.starts_at < weekEnd.toISOString()).map(s => <div className="google-sale-row" key={s.id}><div><b>{s.contact_name}</b><small>{formatDateTime(s.starts_at)} · {rebooked.has(s.id) ? "Riprogrammato · " + romeStamp(rebooked.get(s.id)!) : saleStatus(s)}</small></div><button className="btn" onClick={() => { setSelected(null); setSaleRecord(s); setSaleOpen(true); }}>Apri esito</button></div>)}</details>}
    {saleOpen && (saleRecord || selected?.kind === "google") && <GoogleSaleModal onImported={async warning => {
        setSaleOpen(false); setSaleRecord(null); setSelected(null);
        await load();
        setSyncNotice(warning || "Appuntamento collegato alla scheda del lead.");
      }} bookingLeadId={selected?.kind === "google" ? proposals.get(selected.event.id) : undefined} clientId={client.id} event={selected?.kind === "google" ? selected.event : undefined} sale={saleRecord || selectedSale} leads={activeLeads} admin={admin} onClose={() => { setSaleOpen(false); setSaleRecord(null); }} onSaved={async (warning, saved) => {
        setSaleOpen(false); setSaleRecord(null); setSelected(null);
        setGoogleSales(current => [...current.filter(row => row.id !== saved.id), saved]);
        await load();
        setSyncNotice(warning || "");
      }} />}
    {selected && !saleOpen && <EventDetailsModal key={selected.kind === "crm" ? selected.task.id : selected.event.id}
      meet={bookingFields(selectedGoogleCopy).meet}
      privateSummary={ownerSync} recording={selectedRecording || undefined} onSale={() => setSaleOpen(true)} saleDisabled={!!saleError} record={selectedSale}
      movedTo={rebooked.get(selected.kind === "crm" ? selected.task.id : selectedSale?.id || "")}
      nextBooked={selected.kind === "crm" && callsWithNextStep.has(selected.task.id)}
      stage={stageNameOf(selected.kind === "crm" ? selectedLead : saleLead ?? null)} sales={googleSales}
      saleLead={saleLead} leadLoading={leadLoading} selected={selected.kind === "crm" ? { ...selected, lead: selectedLead } : selected} editing={editingEvent} title={editTitle} startsAt={editStartsAt} note={editNote} error={editError} busy={busy} onClose={() => { setSelected(null); setEditingEvent(false); }} onEdit={beginEdit} onCancelEdit={() => setEditingEvent(false)} onTitle={setEditTitle} onStartsAt={setEditStartsAt} onNote={setEditNote} onSave={() => void saveEventChanges()} onDelete={() => void deleteSelected()} onRebook={() => void rebookFromCalendar()} onBookClosing={bookClosingFromDiscovery} onBookConfirmation={openConfirmationCall} onOutcome={setAppointmentOutcome} canRecordClosingRevenue={admin} canMarkConfirmationLost={!!selectedLead && Boolean(stages.some(stage => stage.pipeline_id === selectedLead.pipeline_id && stage.id !== selectedLead.stage_id && stage.name.trim().toUpperCase() === "LOST"))} onSync={canSyncSelected && selected.kind === "crm" && (!selected.task.google_event_id || isOwnerManagedDiscovery(selected.task) || selectedGoogleTimeMismatch) ? () => void syncSelected() : undefined} />}
    {showOwnerCalendar && ownerEvent && <div className="calendar-modal-overlay" role="presentation" onClick={() => setOwnerEvent(null)}>
      <section className="calendar-modal calendar-event-modal calendar-appointment-dialog" role="dialog" aria-modal="true"
        aria-label="Evento del calendario di Ettore" onClick={event => event.stopPropagation()}>
        <header className="calendar-appointment-header">
          <div><h2>{ownerEvent.title}</h2><span className="calendar-detail-label google-label">Calendario di Ettore</span></div>
          <button type="button" className="btn calendar-close" aria-label="Chiudi dettagli" onClick={() => setOwnerEvent(null)}>×</button>
        </header>
        <dl className="calendar-appointment-facts">
          {ownerEvent.allDay ? <div className="calendar-fact-full"><dt>Quando</dt><dd>Tutto il giorno</dd></div> : <>
            <div><dt>Inizio</dt><dd>{formatDateTime(ownerEvent.at)}</dd></div>
            <div><dt>Fine</dt><dd>{formatDateTime(ownerEvent.endAt)}</dd></div>
          </>}
        </dl>
      </section>
    </div>}
    {createOpen && <div className="calendar-modal-overlay" role="presentation" onClick={() => !busy && setCreateOpen(false)}>
      <section className="calendar-modal calendar-create calendar-appointment-dialog" role="dialog" aria-modal="true" aria-label={confirmationClosingId ? CONFIRMATION_LABEL : "Nuovo appuntamento"} onClick={(event) => event.stopPropagation()}>
        <header className="calendar-appointment-header">
          <h2>{confirmationClosingId ? CONFIRMATION_LABEL : "Fissa appuntamento"}</h2>
          <button type="button" className="btn calendar-close" aria-label="Chiudi" disabled={busy} onClick={() => setCreateOpen(false)}>×</button>
        </header>
        {formError && <div className="notice err" role="alert">{formError}</div>}
        {!confirmationClosingId && <div className="calendar-appointment-kind">
          <b>Tipo di appuntamento</b>
          <div className="calendar-type-options" role="group" aria-label="Tipo di appuntamento">
            {(["setting", "discovery", "demo"] as const).map(type =>
              <button key={type} type="button" className="btn" aria-pressed={appointmentType === type} disabled={busy}
                onClick={() => chooseAppointmentType(type)}>{APPOINTMENT_SHORT_LABELS[type]}</button>)}
          </div>
        </div>}
        <label>Contatto<input value={title} disabled={busy} onChange={event => setTitle(event.target.value)} placeholder="Nome del centro o della persona" /></label>
        {confirmationClosingId ? <>
          <span className="calendar-duration">Durata · {CONFIRMATION_MINUTES} min</span>
          <LeadDateTimePicker value={startsAt} onChange={setStartsAt} disabled={busy} revealPanel />
          <label>Nota (facoltativa)<textarea rows={2} disabled={busy} value={note} onChange={event => setNote(event.target.value)} /></label>
        </> : <>
        <AppointmentTime type={appointmentType} durationMinutes={durationOverride ?? undefined} value={startsAt} disabled={busy} onChange={setStartsAt} revealPanel />
        <div className="calendar-booking-lead">
          <label>{appointmentType === "setting" ? "Lead da contattare" : "Collega un lead (facoltativo)"}
            <input type="search" placeholder="Nome, telefono o email" value={leadQuery} disabled={busy}
              onChange={event => setLeadQuery(event.target.value)} />
          </label>
          {leadId && <div className="calendar-linked-lead">
            <strong>{leadById.get(leadId)?.name || "Lead collegato"}</strong>
            <button type="button" className="btn small" disabled={busy} onClick={() => { setLeadId(""); setAppointmentHost(""); }}>Rimuovi</button>
          </div>}
          {leadQuery.trim() && <div className="google-sale-lead-picker">
            <small role="status">{matchingLeads.length ? `${matchingLeads.length} risultati${matchingLeads.length > 50 ? " · primi 50" : ""}` : leadLoading ? "Ricerca in corso…" : leadLoadError ? "Ricerca non disponibile" : "Nessun lead trovato"}</small>
            <div className="google-sale-lead-results">{matchingLeads.slice(0, 50).map(lead =>
              <button key={lead.id} type="button" disabled={busy} aria-pressed={lead.id === leadId}
                onClick={() => { setLeadId(lead.id); setLeadQuery(""); setAppointmentHost(""); }}>
                <strong>{lead.name || "Senza nome"}</strong>
                <small>{[lead.phone, lead.email].filter(Boolean).join(" · ")}</small>
              </button>)}</div>
          </div>}
        </div>
        <details className="calendar-form-options" key={appointmentType}><summary>Opzioni appuntamento</summary>
          {leadId && leadById.get(leadId)?.assigned_to && leadById.get(leadId)?.assigned_to !== meName &&
            <label>Chi conduce<select value={appointmentHost} onChange={event => setAppointmentHost(event.target.value)}>
              <option value="">{appointmentType === "setting" ? meName : leadById.get(leadId)?.assigned_to}</option>
              <option>{appointmentType === "setting" ? leadById.get(leadId)?.assigned_to : meName}</option>
            </select></label>}
          {appointmentType !== "setting" && <label>Con chi<select value={audience} onChange={event => setAudienceOverride(event.target.value as AppointmentAudience)}><option value="lead">Nuovo lead</option><option value="client">Già cliente</option></select></label>}
          {appointmentType === "demo" && <label>Durata<select value={durationOverride ?? APPOINTMENT_DURATION.demo} onChange={event => setDurationOverride(Number(event.target.value))}><option value="30">30 min</option><option value="45">45 min</option><option value="60">1 ora</option><option value="90">1 ora e 30</option><option value="120">2 ore</option></select></label>}
          <label>Nota<textarea value={note} onChange={event => setNote(event.target.value)} /></label>
        </details>
        </>}
        <footer className="calendar-appointment-footer"><button className="btn" type="button" disabled={busy} onClick={() => setCreateOpen(false)}>Annulla</button><button className="btn primary" type="button" disabled={busy} onClick={() => void saveAppointment()}>{busy ? "Salvataggio…" : confirmationClosingId ? "Prenota conferma" : "Crea appuntamento"}</button></footer>
      </section>
    </div>}
  </div>;
}

type EventDetailsProps = {
  meet?: string;
  nextBooked: boolean;
  movedTo?: string;
  privateSummary: boolean;
  recording?: Recording;
  selected: Selected;
  editing: boolean;
  title: string;
  startsAt: string;
  note: string;
  error: string | null;
  busy: boolean;
  saleDisabled: boolean;
  record?: GoogleSale;
  saleLead?: Lead;
  stage: string | null;
  sales: GoogleSale[];
  leadLoading: boolean;
  onSale: () => void;
  onClose: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onTitle: (value: string) => void;
  onStartsAt: (value: string) => void;
  onNote: (value: string) => void;
  onSave: () => void;
  onDelete: () => void;
  onOutcome: (outcome: AppointmentOutcome, rebook?: boolean, proposalMade?: boolean, markLost?: boolean, closingAmounts?: ClosingAmounts) => void;
  canMarkConfirmationLost: boolean;
  canRecordClosingRevenue: boolean;
  onRebook: () => void;
  onBookClosing: () => void;
  onBookConfirmation: () => void;
  onSync?: () => void;
};

function EventDetailsModal({
  selected, meet, nextBooked, movedTo, editing, title, startsAt, note, error, busy: eventBusy, saleDisabled, record, saleLead, stage, sales, leadLoading, privateSummary, recording,
  onSale, onClose, onEdit, onCancelEdit, onTitle, onStartsAt, onNote, onSave, onDelete, onOutcome, onRebook, onBookClosing, onBookConfirmation, onSync, canMarkConfirmationLost, canRecordClosingRevenue,
}: EventDetailsProps) {
  const task = selected.kind === "crm" ? selected.task : null;
  const info = selected.kind === "google" ? googleAppointment(selected.event, record) : null;
  const sale = info?.sale;
  const heading = selected.kind === "crm" ? appointmentSubject(selected.task) : info?.title;
  const canEdit = !task ? !sale : (!task.completed_at && !isAppointmentClosed(task) && task.appointment_status !== "cancelled");
  const movedStatus = movedTo && "Riprogrammato · " + romeStamp(movedTo);
  const reopenSetting = !movedTo && !nextBooked && Boolean(task && canReopenSettingForReschedule(task));
  const canRebook = !movedTo && (task ? task.lead_id && task.appointment_status === "no_show" && !nextBooked && !reopenSetting
    : sale?.lead_id && sale.appointment_type !== "follow_up" && (sale.outcome === "no_show" || undatedReason(sale)));
  const canReschedule = Boolean(sale && ["pending", "rescheduled"].includes(sale.outcome)) || Boolean((task?.appointment_type || task?.confirmation_for) && (canEdit || reopenSetting));
  const beforeStart = Boolean(task && Date.parse(task.due_at) > Date.now());
  const kindLabel = task
    ? task.confirmation_for ? CONFIRMATION_LABEL : task.appointment_type ? APPOINTMENT_LABELS[task.appointment_type] : "Appuntamento CRM"
    : sale ? `${info?.label} · Google Calendar` : "Evento Google personale";

  const isClosing = task?.appointment_type === "demo" || sale?.appointment_type === "demo";
  const [notePending, setNotePending] = useState(false);
  const busy = eventBusy || notePending;
  const lead = selected.kind === "crm" ? selected.lead : sale ? saleLead : null;
  const kind = task?.appointment_type ?? sale?.appointment_type;
  const starts = task?.due_at || info?.at || sale?.starts_at;
  const showOutcomeFirst = !!movedTo || !beforeStart;
  const outcomeControls = task && (task.appointment_type || task.confirmation_for) && task.appointment_status !== "cancelled" && (
    <CalendarOutcome key={`${task.id}:${task.updated_at}:${selected.kind === "crm" ? selected.lead?.stage_id : ""}`}
      task={task} nextBooked={nextBooked} rebooked={!!movedTo} busy={busy} onOutcome={onOutcome} canMarkLost={canMarkConfirmationLost}
      canRecordClosingRevenue={canRecordClosingRevenue} />
  );

  return <div className="calendar-modal-overlay" role="presentation" onClick={() => !busy && onClose()}>
    <section className={`calendar-modal calendar-event-modal calendar-appointment-dialog${isClosing && !editing ? " calendar-closing-dialog" : ""}`} role="dialog" aria-modal="true" aria-label="Dettagli evento" onClick={event => event.stopPropagation()}>
      <header className="calendar-appointment-header">
        <div>
          <h2>{editing ? "Modifica appuntamento" : heading}</h2>
          <span className={`calendar-detail-label${task || sale ? "" : " google-label"}`}>{kindLabel}</span>
        </div>
        <button type="button" className="btn calendar-close" aria-label="Chiudi dettagli" disabled={busy} onClick={onClose}>×</button>
      </header>
      {error && <div className="notice err" role="alert">{error}</div>}

      {editing ? <div className="calendar-event-edit">
        <label>Titolo<input autoFocus disabled={!!sale} value={title} onChange={event => onTitle(event.target.value)} /></label>
        <LeadDateTimePicker value={startsAt} onChange={onStartsAt} disabled={busy} revealPanel />
        <label>Note<textarea value={note} onChange={event => onNote(event.target.value)} /></label>
      </div> : <>
        {lead && <CalendarLeadStatus key={lead.id} lead={lead} stage={stage} currentId={(task || sale)!.id} sales={sales} incomplete={saleDisabled} />}
        <dl className="calendar-appointment-facts">
          {selected.kind === "crm" ? <AppointmentFacts
            at={selected.task.due_at}
            minutes={selected.task.duration_minutes || (selected.task.appointment_type ? APPOINTMENT_DURATION[selected.task.appointment_type] : 60)}
            status={movedStatus || crmResult(selected.task, nextBooked).label}
            assigned={selected.task.assigned_to} host={selected.task.appointment_host}
            lead={selected.lead} note={selected.task.description} showNotes={false} />
          : sale ? <GoogleAppointmentFacts status={movedStatus} event={selected.event} sale={sale} lead={saleLead} loading={leadLoading} showNotes={false} />
          : <>
            <div className="calendar-fact-full"><dt>Quando</dt><dd>{selected.event.start?.dateTime ? formatDateTime(selected.event.start.dateTime) : selected.event.start?.date || "Tutto il giorno"}</dd></div>
            {selected.event.location && <div className="calendar-fact-full"><dt>Luogo</dt><dd>{selected.event.location}</dd></div>}
            {selected.event.description && <div className="calendar-fact-full"><dt>Note</dt><dd>{selected.event.description}</dd></div>}
          </>}
          {task && meet && <div className="calendar-fact-full"><dt>Videocall</dt><dd><a className="btn small" href={meet} target="_blank" rel="noopener noreferrer">Apri Google Meet</a></dd></div>}
        </dl>

        {privateSummary && recording && <CallRecording key={recording.ticket.split(".")[0]} call={recording}
          label={task?.confirmation_for ? "Conferma" : kind === "follow_up" ? "Follow-up" : kind ? APPOINTMENT_SHORT_LABELS[kind] : "Registrazione"} />}
        {lead && starts && Number.isFinite(Date.parse(starts)) && <>
          {privateSummary && isClosing && !task?.confirmation_for && !info?.changed &&
            <DiscoverySummary key={lead.id + (task || sale)!.id} leadId={lead.id} source={task ? "crm" : "google"} eventId={(task || sale)!.id} />}
          <CalendarLeadNotes key={lead.id + (task || sale)!.id} clientId={lead.client_id} leadId={lead.id}
            at={starts} kind={task?.confirmation_for ? "Conferma" : kind === "follow_up" ? "Follow-up" : kind ? APPOINTMENT_SHORT_LABELS[kind] : "Richiamo"}
            disabled={eventBusy} onPending={setNotePending} />
        </>}

        {showOutcomeFirst && (movedTo && outcomeControls
          ? <details className="calendar-early-outcome"><summary>Correggi l’esito originale</summary>{outcomeControls}</details>
          : outcomeControls)}

        {!movedTo && !nextBooked && task?.appointment_type === "discovery" && task.appointment_status !== "cancelled" &&
          (!task.lead_id || (selected.kind === "crm" && selected.lead)) &&
          <button className="btn primary" type="button" disabled={busy} onClick={onBookClosing}>Prenota closing</button>}

        {!movedTo && task && confirmationBookingClosingId(task) &&
          <button className="btn calendar-confirmation-action" type="button" disabled={busy} onClick={onBookConfirmation}>
            {task.confirmation_for ? "Prenota nuova conferma" : "Prenota call di conferma"}
          </button>}

        {canRebook && <div className="calendar-reschedule-action">
          <button type="button" className="btn primary" disabled={busy || saleDisabled || leadLoading} onClick={onRebook}>Riprenota</button>
        </div>}
        {canReschedule && <div className="calendar-reschedule-action">
          {reopenSetting && <p>Il rinvio corregge anche l’esito precedente.</p>}
          <button className="btn" type="button" disabled={busy} onClick={onEdit}>Riprogramma appuntamento</button>
        </div>}
        {!showOutcomeFirst && (canReschedule && beforeStart && outcomeControls
          ? <details className="calendar-early-outcome"><summary>{kind === "setting" || kind === "discovery" ? "Disdetta senza nuova data" : "No-show preannunciato"}</summary>
              <p>Usalo se il contatto ha annullato e non avete concordato un nuovo orario.</p>
              {outcomeControls}
            </details>
          : outcomeControls)}

        {(task?.commercial_tracked || task?.confirmation_for) && onSync && !task.completed_at &&
          <button type="button" className="btn calendar-sync-action" disabled={busy} onClick={onSync}>Sincronizza con Google</button>}

        {selected.kind === "google" && <div className="calendar-sale-action">
          <button type="button" className="btn primary" disabled={busy || saleDisabled || !selected.event.start?.dateTime} onClick={onSale}>
            {sale ? info?.changed ? "Modifica vendita" : "Registra / correggi esito vendita" : "Trasforma in appuntamento di vendita"}
          </button>
          {!sale && <p className="calendar-detail-note">L’evento resta su Google Calendar. Salva i dati commerciali nel CRM senza creare un secondo appuntamento.</p>}
        </div>}
      </>}

      <footer className={`calendar-appointment-footer${editing ? "" : " calendar-manage-footer"}`}>
        {editing ? <>
          <button className="btn" type="button" disabled={busy} onClick={onCancelEdit}>Annulla</button>
          <button className="btn primary" type="button" disabled={busy} onClick={onSave}>{busy ? "Salvataggio…" : "Salva modifiche"}</button>
        </> : <>
          <button className="btn danger calendar-delete-action" type="button" disabled={busy || !!record || (selected.kind === "google" && saleDisabled)} onClick={onDelete}>Elimina</button>
          {canEdit && !canReschedule && <button className="btn" type="button" disabled={busy} onClick={onEdit}>{sale ? "Modifica evento Google" : "Modifica appuntamento"}</button>}
        </>}
      </footer>
    </section>
  </div>;
}

function CalendarOutcome({ task, nextBooked, rebooked, busy, onOutcome, canMarkLost, canRecordClosingRevenue }: {
  task: SalesTask; nextBooked: boolean; rebooked: boolean; busy: boolean; canMarkLost: boolean; canRecordClosingRevenue: boolean; onOutcome: EventDetailsProps["onOutcome"];
}) {
  const [value, setValue] = useState<AppointmentOutcome | "">((task.appointment_outcome || "") as AppointmentOutcome | "");
  const [proposalMade, setProposalMade] = useState(task.proposal_made ?? undefined);
  const [markLost, setMarkLost] = useState(false);
  const type = task.confirmation_for ? "confirmation" : task.appointment_type;
  if (!type) return null;
  const beforeStart = Date.parse(task.due_at) > Date.now();
  const saveValue = !beforeStart || value === "no_show" ? value : "";
  const showClosingAmounts = saveValue === "won" && type === "demo" && canRecordClosingRevenue;
  const canBookDiscovery = !nextBooked && type === "setting" && value === "answered";
  const canBookDemo = !nextBooked && type === "discovery" && value === "qualified";
  const canAdvance = canBookDemo || canBookDiscovery;
  const nextAction = rebooked || beforeStart || type === "confirmation" ? null : canBookDemo ? "Salva e prenota closing"
    : canBookDiscovery ? "Salva e prenota discovery"
    : value === "no_show" && (type === "setting" || type === "discovery") ? "Salva disdetta e riprenota"
    : value === "no_show" || value === "no_answer" ? value === "no_answer" && task.appointment_type === "setting" ? "Non risponde e riprenota setting" : "No-show e riprenota"
    : null;
  return <div className="appointment-outcomes">
    {!beforeStart && <b>{type === "demo" || !isAppointmentClosed(task) ? "Com’è andata?" : "Correggi l’esito"}</b>}
    <AppointmentOutcomeChoices type={type} bookedLabel={nextBooked ? crmResult(task, true).label : undefined} value={value} disabled={busy} beforeStart={beforeStart} onChange={setValue} />
    {type === "demo" && value === "held" && <label><input type="checkbox" checked={proposalMade ?? false} disabled={busy} onChange={event => setProposalMade(event.target.checked)} /> Proposta presentata</label>}
    {type === "confirmation" && canMarkLost && <label className="calendar-confirmation-disposition">
      <input type="checkbox" checked={markLost} disabled={busy} onChange={event => setMarkLost(event.target.checked)} />
      Non interessato · sposta il lead in LOST
    </label>}
    {showClosingAmounts ? <CalendarClosingAmounts task={task} busy={busy}
      onSave={amounts => onOutcome("won", false, undefined, false, amounts)} /> : <div className="calendar-outcome-actions">
      <button type="button" className={canAdvance ? "btn" : "btn primary"}
        disabled={busy || !saveValue} onClick={() => { if (saveValue) onOutcome(saveValue, false, proposalMade, markLost); }}>{markLost ? "Salva esito e sposta in LOST" : "Salva esito"}</button>
      {saveValue && nextAction && <button type="button" className={canAdvance ? "btn primary" : "btn"}
        disabled={busy} onClick={() => onOutcome(saveValue, true)}>{nextAction}</button>}
    </div>}
  </div>;
}

function CalendarClosingAmounts({ task, busy, onSave }: {
  task: SalesTask; busy: boolean; onSave: (amounts: ClosingAmounts) => void;
}) {
  const [contract, setContract] = useState("");
  const [cash, setCash] = useState("");
  const [revenueType, setRevenueType] = useState<ClosingAmounts["revenueType"] | "">(task.audience === "client" ? "" : "new");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [validation, setValidation] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    setValidation("");
    void (async () => {
      try {
        const { data, error } = await withTimeout(supabase.from("sales_revenue_events")
          .select("amount,contract_value,revenue_type,event_key,status")
          .eq("client_id", task.client_id).eq("sale_appointment_id", task.id).neq("status", "cancelled").order("occurred_at"));
        if (error) throw error;
        if (!active) return;
        const rows = data || [];
        const saved = rows.find(row => row.event_key === calendarClosingRevenueKey(task.id))
          ?? rows.find(row => row.contract_value != null);
        const total = rows.reduce((sum, row) => sum + (row.status === "collected" ? Math.round(Number(row.amount) * 100) : 0), 0);
        setContract(saved?.contract_value != null ? String(saved.contract_value) : "");
        setCash(total > 0 ? String(total / 100) : "");
        if (task.audience === "client") setRevenueType(saved?.revenue_type === "renewal" || saved?.revenue_type === "upsell" ? saved.revenue_type : "");
      } catch {
        if (active) setLoadError("Impossibile caricare i pagamenti già collegati.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [task.id, task.client_id, task.audience, reload]);

  function submit() {
    const value = contract.trim().replace(",", ".");
    const received = cash.trim().replace(",", ".") || "0";
    const validAmount = /^\d+(\.\d{1,2})?$/;
    if (!validAmount.test(value) || !validAmount.test(received) || Number(value) <= 0 || Number(value) >= 10_000_000_000 || Number(received) > Number(value)) {
      setValidation("Inserisci un valore del contratto positivo e un incassato tra zero e il valore del contratto.");
      return;
    }
    if (!revenueType) {
      setValidation("Scegli il tipo di vendita.");
      return;
    }
    setValidation("");
    onSave({ contractValue: Number(value), collectedAmount: Number(received), revenueType });
  }

  if (loadError) return <div role="alert">{loadError} <button className="btn small" type="button" disabled={busy} onClick={() => setReload(v => v + 1)}>Riprova</button></div>;
  return <form className="calendar-closing-form" onSubmit={event => { event.preventDefault(); submit(); }}>
    {task.audience === "client" && <label>Tipo di vendita
      <select value={revenueType} disabled={busy || loading} onChange={event => setRevenueType(event.target.value as typeof revenueType)}>
        <option value="">Scegli</option><option value="renewal">Rinnovo</option><option value="upsell">Upsell</option>
      </select>
    </label>}
    <div className="calendar-closing-amounts">
      <label>Valore del contratto
        <span className="calendar-amount-input">
          <span aria-hidden="true">€</span>
          <input type="text" inputMode="decimal" placeholder="0,00" value={contract}
            disabled={busy || loading} onChange={event => setContract(event.target.value)} />
        </span>
      </label>
      <label>Incassato
        <span className="calendar-amount-input">
          <span aria-hidden="true">€</span>
          <input type="text" inputMode="decimal" placeholder="0,00" value={cash}
            disabled={busy || loading} onChange={event => setCash(event.target.value)} />
        </span>
      </label>
    </div>
    {validation && <p className="notice err" role="alert">{validation}</p>}
    <div className="calendar-outcome-actions">
      <button type="submit" className="btn primary" disabled={busy || loading}>{loading ? "Caricamento…" : busy ? "Salvataggio…" : "Salva chiusura"}</button>
    </div>
  </form>;
}
