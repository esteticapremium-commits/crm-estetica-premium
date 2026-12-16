import { moveGoogleSaleEvent } from "./calendarGoogle";
import { saleDetails, type GoogleSale } from "./googleSales";
import { supabase } from "./supabaseClient";
import { withTimeout } from "./async";
import type { AppointmentResult } from "./appointments";

export async function moveGoogleAppointment(sale: GoogleSale, startsAt: Date, note = saleDetails(sale)): Promise<AppointmentResult> {
  if (!["pending","rescheduled"].includes(sale.outcome)) return { ok:false, error:"Esito già registrato. Usa Riprenota per il prossimo tentativo." };
  if (!Number.isFinite(startsAt.getTime())) return { ok:false, error:"Scegli una data e un’ora valide." };
  const next = startsAt.toISOString();
  const { data, error } = await withTimeout(supabase.rpc("save_google_sale", {
    p_client_id: sale.client_id, p_expected_version: sale.version,
    p_sale: { ...sale, starts_at: next, next_action_at: null, outcome: "pending", note: note.trim() },
  }));
  const saved = Array.isArray(data) ? data[0] : data;
  if (error || saved?.id !== sale.id) return { ok:false, error:error?.message || "Appuntamento non aggiornato." };
  if (Date.parse(sale.starts_at) !== startsAt.getTime()) {
    try {
      await moveGoogleSaleEvent(sale.google_event_id, sale.starts_at, next, sale.google_key);
    } catch {
      return { ok:true, warning:"Data salvata nel CRM. L’evento Google non è stato aggiornato. Controlla l’orario e i permessi nel calendario." };
    }
  }
  return { ok:true };
}
