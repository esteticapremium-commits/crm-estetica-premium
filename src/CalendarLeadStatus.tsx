import { useEffect, useState } from "react";
import { withTimeout } from "./async";
import { supabase } from "./supabaseClient";
import { formatDateTime } from "./CalendarAppointmentFacts";
import { nextLeadStep, type NextTask } from "./calendarOutcomes";
import type { GoogleSale } from "./googleSales";
import type { Lead } from "./types";

export default function CalendarLeadStatus({ lead, stage, currentId, sales, incomplete }: {
  lead: Lead; stage: string | null; currentId: string; sales: GoogleSale[]; incomplete: boolean;
}) {
  const [tasks, setTasks] = useState<NextTask[] | null>();
  useEffect(() => {
    let active = true;
    const request = supabase.from("sales_tasks")
      .select("id,lead_id,appointment_type,appointment_status,completed_at,due_at,confirmation_for")
      .eq("client_id", lead.client_id).eq("lead_id", lead.id).is("completed_at", null)
      .gte("due_at", new Date().toISOString()).order("due_at");
    void withTimeout(request).then(({ data, error }) => {
      if (active) setTasks(error ? null : data || []);
    }).catch(() => { if (active) setTasks(null); });
    return () => { active = false; };
  }, [lead.id, lead.client_id]);
  const next = nextLeadStep(lead.id, tasks || [], sales, currentId);
  return <div className="calendar-lead-status" aria-live="polite">
    <div><small>Fase attuale</small><strong>{stage || "Non disponibile"}</strong></div>
    <div><small>Prossimo passo</small>
      {tasks === undefined ? "Verifica in corso…" : next
        ? <><strong>{next.label}</strong><time dateTime={next.at}>{formatDateTime(next.at)}</time></>
        : !incomplete && tasks !== null && "Nessun altro appuntamento fissato"}
      {(tasks === null || incomplete) && <span>Agenda parziale. Riapri per aggiornare.</span>}
    </div>
  </div>;
}
