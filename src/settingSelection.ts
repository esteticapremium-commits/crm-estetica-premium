import type { Lead, SalesTask } from "./types";

export type SettingEntry = {
  lead_id: string; setter_id: string | null; setter_name?: string | null;
  state?: string; last_outcome?: string | null; callback_at?: string | null;
};
export type SettingRoster = {
  entries: SettingEntry[];
  operators: { id: string; name: string; email: string }[];
};
export type SettingView = "draft" | "assigned" | "pick";
export type SettingAction = "read" | "add" | "remove" | "assign" | "withdraw";

export const settingStages = ["SETTING", "RECALL", "NO ANSWER", "NO ANSWER 1-3", "NO ANSWER 4-5"];
export function eligibleForSetting(lead: Pick<Lead,"phone">, stage: string) {
  return settingStages.includes(stage.trim().toUpperCase()) && !!lead.phone?.match(/\d/);
}
export function inSettingView(view: SettingView, entry?: SettingEntry) {
  if (view === "pick") return !entry;
  return view === "draft" ? !!entry && !entry.setter_id : !!entry?.setter_id;
}
export function toggleGroup(current: Set<string>, ids: string[]) {
  const next = new Set(current);
  const all = ids.every(id => next.has(id));
  for (const id of ids) {
    if (all) next.delete(id);
    else next.add(id);
  }
  return next;
}
export function settingLabel(entry: SettingEntry) {
  if (!entry.setter_id) return "Da assegnare";
  const progress = entry.state === "booked" ? "Discovery prenotata" :
    entry.state === "not_interested" ? "Non interessato" :
    entry.callback_at ? "Richiamo " + new Date(entry.callback_at).toLocaleString("it-IT",{
      timeZone:"Europe/Rome", day:"numeric", month:"short", hour:"2-digit", minute:"2-digit"
    }) : entry.state === "follow_up" ? entry.last_outcome === "no_answer" ? "Non risponde" : "Da richiamare" : "Da chiamare";
  return [entry.setter_name, progress].filter(Boolean).join(" · ");
}

export function bookedLeads(tasks: SalesTask[], now = Date.now()) {
  return new Set(tasks.filter(t => (t.appointment_type === "demo" || t.appointment_type === "discovery")
    && !t.completed_at && !["cancelled","held","no_show"].includes(t.appointment_status || "")
    && Date.parse(t.due_at) >= now).map(t => t.lead_id));
}

export function updateDraft(raw: string | null, action: SettingAction, ids: string[]) {
  const values = JSON.parse(raw || "[]");
  if (!Array.isArray(values) || values.some(id => typeof id !== "string")) {
    throw new Error("Impossibile leggere la lista privata su questo browser.");
  }
  const draft = new Set<string>(values);
  if (action === "add") ids.forEach(id => draft.add(id));
  else if (action === "remove") ids.forEach(id => draft.delete(id));
  else if (action !== "read") throw new Error("Assegnazione non disponibile in locale.");
  return [...draft];
}

// A manager may see only this pipeline's explicit assignments in the operator view.
export function matchesOperatorAssignment(operatorId: string, row: {lead_id:string; setter_id:string}, entry?: SettingEntry) {
  return !!operatorId && row.setter_id === operatorId && entry?.lead_id === row.lead_id && entry.setter_id === operatorId;
}

export function canWithdrawSetting(operatorId: string | undefined, row: {
  lead_id: string; setter_id: string; state: string; discovery_at: string | null; database_contact?: boolean;
}, entry?: SettingEntry) {
  return !!operatorId && !row.database_contact && !row.discovery_at && row.state !== "booked"
    && entry?.state !== "booked" && matchesOperatorAssignment(operatorId, row, entry);
}
