import type { SupabaseClient } from "@supabase/supabase-js";
import type { Lead, SalesRevenueEvent } from "./types";
import { romeStamp } from "./dates";
import { withTimeout } from "./async";

// Solo cauzioni storiche non legate a un appuntamento. Una rata o una vendita
// già presente sulla nuova scheda rende l'abbinamento ambiguo.
export function matchDeposit(sourceId: string, lead: Lead, payments: SalesRevenueEvent[]) {
  const active = payments.filter(row => row.status !== "cancelled");
  if (active.length !== 1 || sourceId === lead.id) return null;
  const row = active[0];
  return row.client_id === lead.client_id && row.lead_id === sourceId &&
    row.status === "collected" && row.revenue_type === "new" && !row.sale_appointment_id &&
    Number(row.amount) > 0 && Number(row.amount) === Number(lead.value) &&
    /cauzione/i.test(row.note || "") ? row : null;
}

export async function findDeposit(db: SupabaseClient, archive: string, lead: Lead) {
  if (!lead.email || !lead.name || !lead.pipeline_id || lead.pipeline_id === archive) return null;
  const {data, error} = await withTimeout(db.from("leads").select("id")
    .eq("client_id", lead.client_id).eq("pipeline_id", archive)
    .eq("name", lead.name).eq("email", lead.email).limit(2));
  if (error) throw new Error(error.message);
  if (data?.length !== 1) return null;
  const sourceId = data[0].id;
  const payments = await withTimeout(db.from("sales_revenue_events").select("*")
    .eq("client_id", lead.client_id).in("lead_id", [sourceId, lead.id]));
  if (payments.error) throw new Error(payments.error.message);
  return matchDeposit(sourceId, lead, payments.data || []);
}

export async function transferDeposit(db: SupabaseClient, archive: string, lead: Lead, selected: SalesRevenueEvent, operator: string) {
  const payment = await findDeposit(db, archive, lead);
  if (!payment || payment.id !== selected.id || payment.occurred_at !== selected.occurred_at)
    throw new Error("Abbinamento cambiato. Riapri la scheda prima di procedere.");
  const now = new Date();
  const note = [
    `Cauzione trattenuta il ${romeStamp(now)} da ${operator} (data di registrazione). Versamento originale del ${romeStamp(payment.occurred_at)}.`,
    payment.note, `Scheda storica ${payment.lead_id}.`
  ].join(" ");
  // Aggiornamento condizionale della stessa riga. Restano id, chiave di
  // deduplicazione, importo, autore e data di creazione del versamento.
  const result = await withTimeout(db.from("sales_revenue_events").update({
    lead_id: lead.id, pipeline_id: lead.pipeline_id, assigned_to: lead.assigned_to || operator,
    occurred_at: now.toISOString(), contract_value: Number(payment.amount), note
  }).eq("client_id", lead.client_id).eq("id", payment.id).eq("lead_id", payment.lead_id)
    .eq("status", "collected").eq("occurred_at", payment.occurred_at)
    .eq("amount", payment.amount).eq("note", payment.note).is("sale_appointment_id", null)
    .select("id").single());
  if (result.error || !result.data) throw new Error(result.error?.message || "Trasferimento non confermato.");
}
