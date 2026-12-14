import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createHash, timingSafeEqual } from "node:crypto";

const CLIENT = "fae0d66c-0e93-4e5e-b6f1-82ad0c47674c";
const PIPELINE = "f8cd3213-dd94-4b45-b02f-3b5316aaa8e7";
const SETTING = "a5a08711-7531-42e0-8141-914446650296";
const DISCOVERY = "25118378-205c-427b-af74-453d3c14cfda";
const EVENTS = {
  risposta: ["whatsapp_reply", "Ha risposto su WhatsApp"],
  pulsante: ["whatsapp_button", "Ha premuto un pulsante su WhatsApp"],
  prenotazione: ["discovery_booked", "Ha prenotato una videocall"],
  stop: ["whatsapp_stop", "Ha chiesto di interrompere i contatti su WhatsApp"],
} as const;

function failure(status: number, errore: string) {
  return Response.json({ ok: false, errore }, { status });
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cut(value: string, limit: number) {
  return Array.from(value).slice(0, limit).join("");
}

function clean(value: unknown, limit: number) {
  if (value == null) return null;
  if (typeof value !== "string") throw new Error("Campo di testo non valido");
  return cut(value.toWellFormed().replace(/[\p{Cc}&&[^\n\t]]/gv, " ").trim(), limit) || null;
}

// Come in src/dates.ts, senza dipendenze dal frontend.
function romeDay(instant: Date | string): string {
  const d = typeof instant === "string" ? new Date(instant) : instant;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function timestamp(value: unknown) {
  const iso = typeof value === "string" ? value.trim() : "";
  const date = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(iso);
  if (!date || !Number.isFinite(Date.parse(iso)) ||
    new Date(date[1]).toISOString().slice(0, 10) !== date[1]) {
    throw new Error("Data ISO non valida");
  }
  return iso;
}

const inviteeUri = /^https:\/\/api\.calendly\.com\/scheduled_events\/([\w-]{1,100})\/invitees\/([\w-]{1,100})$/;
function parseBooking(raw: Record<string, unknown>, id: string, canceled: boolean) {
  // Il link è facoltativo. Un cambio di piattaforma non deve bloccare la coda.
  const link = typeof raw.link === "string" ? raw.link.trim() : "";
  const base = {
    inizio: timestamp(raw.inizio),
    fine: raw.fine == null ? null : timestamp(raw.fine),
    link: link.length <= 2048 && /^https:\/\/meet\.google\.com\/[a-z0-9-]+(?:\?[^\s\p{Cc}]*)?$/iu.test(link) ? link : null,
  };
  if (base.fine && Date.parse(base.fine) <= Date.parse(base.inizio)) throw new Error("Fine non valida");
  // Conserva il vecchio contratto per le prenotazioni prive di identità Calendly.
  if (!canceled && !id.endsWith(":canceled") &&
      Object.keys(raw).every(key => ["inizio", "fine", "link"].includes(key))) return base;
  const uri = clean(raw.invitee_uri, 512);
  const match = uri?.match(inviteeUri);
  if (!match || match[1] !== raw.scheduled_event_uuid || match[2] !== raw.invitee_uuid ||
      id !== "calendly:" + match[2] + (canceled ? ":canceled" : "") ||
      raw.scheduled_event_uri !== "https://api.calendly.com/scheduled_events/" + match[1] ||
      typeof raw.event_type_uri !== "string" || !/^https:\/\/api\.calendly\.com\/event_types\/[\w-]{1,100}$/.test(raw.event_type_uri)) {
    throw new Error("Identità Calendly incoerente");
  }
  const old = clean(raw.old_invitee, 512), next = clean(raw.new_invitee, 512);
  for (const ref of [old, next]) {
    if (ref && (!inviteeUri.test(ref) || ref.match(inviteeUri)?.[2] === match[2])) throw new Error("Riferimento Calendly non valido");
  }
  if (typeof raw.rescheduled !== "boolean" || (next && (!canceled || !raw.rescheduled || next === old)) ||
      (raw.annullata_da != null && !["host", "invitee"].includes(String(raw.annullata_da))) ||
      (raw.riconosciuto_da !== "telefono" && raw.riconosciuto_da !== "nome_centro")) {
    throw new Error("Stato prenotazione non valido");
  }
  const utm = raw.utm;
  if (utm != null && !object(utm)) throw new Error("UTM non validi");
  return {
    ...base, invitee_uuid: match[2], invitee_uri: uri,
    scheduled_event_uuid: match[1], scheduled_event_uri: raw.scheduled_event_uri,
    event_type_uri: raw.event_type_uri, nome_prenotante: clean(raw.nome_prenotante, 200),
    email: clean(raw.email, 320), telefono_calendly: clean(raw.telefono_calendly, 64),
    centro_calendly: clean(raw.centro_calendly, 200),
    utm: utm == null ? null : Object.fromEntries(["utm_source","utm_medium","utm_campaign","utm_content","utm_term"]
      .map(key => [key, clean(utm[key], 512)])),
    rescheduled: raw.rescheduled, old_invitee: old, new_invitee: next,
    annullata_da: clean(raw.annullata_da, 16), motivo_annullamento: clean(raw.motivo_annullamento, 2000),
    riconosciuto_da: raw.riconosciuto_da,
  };
}

function parse(body: unknown) {
  if (!object(body)) throw new Error("Corpo JSON non valido");
  const evento = body.evento;
  if (evento !== "risposta" && evento !== "pulsante" && evento !== "prenotazione" && evento !== "prenotazione_annullata" && evento !== "stop") {
    throw new Error("evento non valido");
  }
  const id = typeof body.id_evento === "string" ? body.id_evento.trim() : "";
  if (!id || Array.from(id).length > 200 || /\p{Cc}/u.test(id) || !id.isWellFormed()) {
    throw new Error("id_evento non valido");
  }
  const rawPhone = typeof body.telefono === "string" ? body.telefono.trim() : "";
  const telefono = rawPhone.replace(/\D/g, "");
  if (telefono.length < 9 || telefono.length > 15) throw new Error("telefono non valido");

  const booking = body.prenotazione;
  if (booking != null && !object(booking)) throw new Error("prenotazione non valida");
  const canceled = evento === "prenotazione_annullata";
  if ((canceled || evento === "prenotazione") && !booking?.inizio) throw new Error("prenotazione.inizio mancante");
  if ((booking || id.startsWith("calendly:")) && !canceled && evento !== "prenotazione") throw new Error("Evento non compatibile");
  if ((canceled || booking?.invitee_uuid) && !body.quando) throw new Error("quando mancante");
  const details = {
    evento, id_evento: id, telefono,
    quando: body.quando == null ? null : timestamp(body.quando),
    nome: clean(body.nome, 200),
    citta: clean(body.citta, 150),
    trattamento: clean(body.trattamento, 250),
    campagna: clean(body.campagna, 250),
    testo: clean(body.testo, 2000),
    link_conversazione: clean(body.link_conversazione, 2048),
    prenotazione: booking == null ? null : parseBooking(booking, id, canceled),
  } as const;
  // Il gestionale invia prefissi internazionali anche senza il simbolo +.
  const digits = telefono.replace(/^00/, "");
  const local = !rawPhone.startsWith("+") && !telefono.startsWith("00") &&
    /^[03]\d{8,9}$/.test(digits);
  return { details, phone: local ? "+39" + digits : "+" + digits };
}

function national(phone: string | null) {
  const digits = (phone ?? "").replace(/\D/g, "").replace(/^00/, "");
  return digits.startsWith("39") && digits.length >= 11 ? digits.slice(2) : digits;
}

function connect(url: string, key: string) {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
type DB = ReturnType<typeof connect>;
type Lead = {
  id: string;
  pipeline_id: string | null;
  stage_id: string;
  do_not_contact: boolean | null;
  next_action_date: string | null;
  updated_at: string;
};

async function findLead(db: DB, phone: string) {
  const target = national(phone);
  const assignees = new Set<string>();
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const { data, error } = await db.from("leads")
      .select("id,phone,pipeline_id,stage_id,do_not_contact,next_action_date,updated_at,assigned_to")
      .eq("client_id", CLIENT).order("created_at", { ascending: false })
      .order("id", { ascending: false }).range(offset, offset + size - 1);
    if (error) throw error;
    for (const row of data) {
      if (national(row.phone) === target) return { lead: row as Lead, assigned: null };
      if (row.assigned_to?.trim()) assignees.add(row.assigned_to.trim());
    }
    if (data.length < size) break;
  }
  return { lead: null, assigned: assignees.size === 1 ? [...assignees][0] : null };
}

async function topPosition(db: DB, pipeline: string, stage: string) {
  const { data, error } = await db.from("leads").select("position")
    .eq("client_id", CLIENT).eq("pipeline_id", pipeline).eq("stage_id", stage)
    .order("position", { ascending: true, nullsFirst: false }).limit(1).maybeSingle();
  if (error) throw error;
  return Math.min(0, data?.position ?? 0) - 1;
}

async function hasOpenTask(db: DB, leadId: string) {
  // Come in src/leadWork.ts, anche un task senza appointment_status è aperto.
  const { data, error } = await db.from("sales_tasks").select("id")
    .eq("client_id", CLIENT).eq("lead_id", leadId).is("completed_at", null)
    .or("appointment_status.is.null,appointment_status.not.in.(cancelled,held,no_show)")
    .limit(1);
  if (error) throw error;
  return data.length > 0;
}

async function changes(db: DB, lead: Lead, event: keyof typeof EVENTS, now: string) {
  if (event === "stop") return lead.do_not_contact ? null : { do_not_contact: true };
  if (event !== "prenotazione" && lead.do_not_contact) return null;

  let query = db.from("stages").select("id,name,position").eq("client_id", CLIENT);
  if (lead.pipeline_id) query = query.eq("pipeline_id", lead.pipeline_id);
  const { data, error } = await query;
  if (error) throw error;
  const current = data.find((s) => s.id === lead.stage_id);
  if (!current) throw new Error("Fase mancante");
  const name = current.name.trim().toUpperCase();
  if (name === "DISCOVERY" && event !== "prenotazione") return null;
  if (name === "CLOSED" || name === "NON IN TARGET") return null;
  if (event !== "prenotazione") {
    const today = romeDay(now);
    if ((!lead.next_action_date || lead.next_action_date > today) && !await hasOpenTask(db, lead.id)) {
      return { next_action_at: now, next_action_date: today };
    }
    return { next_action_at: now };
  }
  if (!lead.pipeline_id || name === "CLOSING" || name === "DISCOVERY") return null;
  const discovery = data.find((s) => s.name.trim().toUpperCase() === "DISCOVERY");
  if (!discovery) throw new Error("DISCOVERY mancante");
  if (current.position >= discovery.position) return null;
  return { stage_id: discovery.id, position: await topPosition(db, lead.pipeline_id, discovery.id) };
}

function duplicateResponse(leadId: string) {
  return Response.json({ ok: true, lead_id: leadId, nuovo: false, duplicato: true });
}

async function previous(db: DB, key: string) {
  const { data, error } = await db.from("lead_activities").select("lead_id")
    .eq("client_id", CLIENT).eq("event_key", key).maybeSingle();
  if (error) throw error;
  return data && duplicateResponse(data.lead_id);
}

async function save(db: DB, { details, phone }: ReturnType<typeof parse>) {
  if (details.evento === "prenotazione_annullata" ||
      (details.prenotazione && "invitee_uuid" in details.prenotazione)) {
    const { data, error } = await db.rpc("receive_calendly_discovery", {
      p_details: details, p_phone: phone,
    });
    if (error) throw error;
    return Response.json(data);
  }
  const key = "whatsapp:" + details.id_evento;
  const duplicate = await previous(db, key);
  if (duplicate) return duplicate;

  const now = new Date().toISOString();
  const booking = details.evento === "prenotazione";
  const match = await findLead(db, details.telefono);
  let lead = match.lead;
  let nuovo = false;
  if (!lead) {
    if (details.evento === "stop") return Response.json({ ok: true, lead_id: null, nuovo: false });
    const stage = booking ? DISCOVERY : SETTING;
    const notes = [
      details.citta && "Città: " + details.citta,
      details.link_conversazione && "Conversazione WhatsApp: " + details.link_conversazione,
    ].filter(Boolean).join("\n");
    const { data, error } = await db.from("leads").insert({
      client_id: CLIENT, pipeline_id: PIPELINE, stage_id: stage,
      position: await topPosition(db, PIPELINE, stage), assigned_to: match.assigned, tags: null,
      source: "WhatsApp a freddo", name: details.nome || phone, phone,
      campaign_name: details.campagna, treatment: details.trattamento,
      next_action_at: now, next_action_date: romeDay(now), notes: notes || null,
    }).select("id,pipeline_id,stage_id,do_not_contact,next_action_date,updated_at").single();
    if (error) {
      if (error.code !== "23505") throw error;
      lead = (await findLead(db, details.telefono)).lead;
      if (!lead) throw error;
    } else {
      lead = data;
      nuovo = true;
    }
  }

  if (!nuovo) {
    const patch = await changes(db, lead, details.evento, now);
    if (patch) {
      // Non sovrascrivere una chiusura, uno stop o un cambio di pipeline concorrente.
      const concurrent = await previous(db, key);
      if (concurrent) return concurrent;
      const { data, error } = await db.from("leads").update(patch).eq("client_id", CLIENT)
        .eq("id", lead.id).eq("updated_at", lead.updated_at).select("id").maybeSingle();
      if (error) throw error;
      if (!data) {
        const winner = await previous(db, key);
        if (winner) return winner;
        throw new Error("Lead modificato durante la richiesta");
      }
    }
  }

  const [event_type, label] = EVENTS[details.evento];
  const { error } = await db.from("lead_activities").insert({
    client_id: CLIENT, lead_id: lead.id, pipeline_id: lead.pipeline_id,
    activity_type: booking ? "meeting" : "whatsapp", channel: booking ? "video_call" : "whatsapp",
    event_type, event_key: key, occurred_at: details.quando ?? now,
    scheduled_at: booking ? details.prenotazione?.inizio : null,
    call_type: booking ? "lead" : null, created_by: null, details,
    note: cut(details.testo ? label + ": " + details.testo : label, 300),
  });
  if (error?.code === "23505") return (await previous(db, key)) ?? duplicateResponse(lead.id);
  if (error) throw error;
  return Response.json({ ok: true, lead_id: lead.id, nuovo });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return failure(405, "Metodo non consentito");
  const secret = Deno.env.get("WHATSAPP_CAMPAIGN_SECRET");
  if (!secret?.trim()) return failure(503, "non configurata");
  const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token || !timingSafeEqual(digest(token), digest(secret))) return failure(401, "Non autorizzato");

  let input: ReturnType<typeof parse>;
  try {
    input = parse(await request.json());
  } catch (error) {
    return failure(400, error instanceof SyntaxError ? "JSON non valido" :
      error instanceof Error ? error.message : "Corpo non valido");
  }

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) throw new Error("Configurazione Supabase mancante");
    return await save(connect(url, key), input);
  } catch (error) {
    // I messaggi di Postgres possono includere il contenuto della riga.
    const code = object(error) && typeof error.code === "string" ? error.code : "";
    console.error({ id_evento: input.details.id_evento, errore: /^[A-Z0-9]{5}$/.test(code) ? code : "interno" });
    return failure(500, "Errore interno");
  }
});
