import { isPostponedDiscovery, replacedDiscoveries } from './calendlyRebooking';
import type { LeadActivity } from './types';
import { supabase } from './supabaseClient';
import type { GoogleSale } from './googleSales';
/** Explicit pagination avoids Supabase's default 1,000-row cap silently dropping outcomes. */
export async function loadGoogleSales(clientId: string): Promise<{data: GoogleSale[]; error: {message: string} | null}> {
  const rows: GoogleSale[] = [];
  for (let offset=0; offset<100000; offset+=500) {
    const {data,error}=await supabase.from('google_sales_appointments').select('*').eq('client_id',clientId).order('id').range(offset,offset+499);
    if (error) return {data:[],error};
    rows.push(...(data || []) as GoogleSale[]);
    if (!data || data.length<500) return {data:rows,error:null};
  }
  return {data:[],error:{message:'Il registro supera il limite di lettura. Nessun totale parziale viene mostrato.'}};
}

/** In home servono solo gli inviti dei lead con un richiamo da verificare. */
export async function loadGoogleActions(clientId: string) {
  const result = await loadGoogleSales(clientId);
  if (result.error) return result;
  const ids = [...new Set(result.data.filter(isPostponedDiscovery).map(s => s.lead_id!))];
  if (!ids.length) return result;
  const bookings: LeadActivity[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    for (let offset = 0; ; offset += 500) {
      const {data, error} = await supabase.from("lead_activities")
        .select("id,client_id,lead_id,event_type,scheduled_at,occurred_at,created_at,details")
        .eq("client_id", clientId).in("lead_id", ids.slice(i, i + 50)).like("event_key", "whatsapp:calendly:%")
        .order("id").range(offset, offset + 499);
      if (error) return {data: [], error};
      bookings.push(...data as LeadActivity[]);
      if (data.length < 500) break;
    }
  }
  const {saleIds} = replacedDiscoveries(bookings, result.data);
  return {data: result.data.filter(s => !saleIds.has(s.id)), error: null};
}
