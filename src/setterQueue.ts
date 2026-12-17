import { romeDay } from "./dates";

export const setterColumns = [
  ["new", "Da contattare"],
  ["follow_up", "Da richiamare"],
  ["booked", "Discovery fissate"],
  ["not_interested", "Non interessati"],
] as const;

export type SetterStage = typeof setterColumns[number][0];
export type SetterQueueFilter = "all" | "new" | "today" | "overdue" | "priority";

type QueueEntry = {
  state: SetterStage;
  callback_at: string | null;
  discovery_at: string | null;
  discovery_status: string | null;
};

export function matchesSetterQueue(entry: QueueEntry, filter: SetterQueueFilter, today: string, now: number) {
  if (filter === "all" || filter === "priority") return true;
  if (filter === "new") return entry.state === "new";
  if (entry.state !== "follow_up" || !entry.callback_at) return false;
  return filter === "today" ? romeDay(entry.callback_at) === today : Date.parse(entry.callback_at) < now;
}

export function summarizeSetterQueue(queue: QueueEntry[], today: string, now: number) {
  const stages = { new: 0, follow_up: 0, booked: 0, not_interested: 0 };
  let overdue = 0;
  let todayCallbacks = 0;
  let nextDiscovery: string | null = null;
  for (const entry of queue) {
    stages[entry.state] += 1;
    if (matchesSetterQueue(entry, "overdue", today, now)) overdue += 1;
    if (matchesSetterQueue(entry, "today", today, now)) todayCallbacks += 1;
    if (entry.state === "booked" && entry.discovery_at && Date.parse(entry.discovery_at) >= now
      && (!entry.discovery_status || ["scheduled", "rescheduled"].includes(entry.discovery_status))
      && (!nextDiscovery || Date.parse(entry.discovery_at) < Date.parse(nextDiscovery))) {
      nextDiscovery = entry.discovery_at;
    }
  }
  return { stages, overdue, todayCallbacks, nextDiscovery };
}

export function setterWorkQueue<T extends QueueEntry>(queue: T[], today: string, now: number) {
  const overdue: T[] = [];
  const todayCallbacks: T[] = [];
  const newLeads: T[] = [];
  for (const lead of queue) {
    if (lead.state === "new") newLeads.push(lead);
    else if (matchesSetterQueue(lead, "overdue", today, now)) overdue.push(lead);
    else if (matchesSetterQueue(lead, "today", today, now)) todayCallbacks.push(lead);
  }
  const byCallback = (a: T, b: T) => Date.parse(a.callback_at!) - Date.parse(b.callback_at!);
  return [
    { id: "new", title: "Nuovi lead", leads: newLeads },
    { id: "today", title: "Richiami di oggi", leads: todayCallbacks.sort(byCallback) },
    { id: "overdue", title: "Richiami scaduti", leads: overdue.sort(byCallback) },
  ];
}

// The assignment remains a follow_up. Only genuine calls count towards the two attempt columns.
export const settingBoardColumns = [
  ["new", "SETTING", "#8b5cf6"],
  ["follow_up", "RECALL", "#b48736"],
  ["first_attempts", "NO ANSWER 1-3", "#dc5252"],
  ["last_attempts", "NO ANSWER 4-5", "#334155"],
  ["booked", "DISCOVERY", "#159864"],
  ["not_interested", "LOST", "#be3646"],
] as const;
export type SettingColumn = typeof settingBoardColumns[number][0];
export type SettingCall = { at: string; outcome: "answered" | "no_answer" | "not_interested" };

export function missedAttempts(calls: SettingCall[] = []) {
  const answered = calls.findIndex(call => call.outcome !== "no_answer");
  return answered < 0 ? calls.length : answered;
}

export function settingColumn(lead: QueueEntry & { calls?: SettingCall[]; last_outcome: string | null }): SettingColumn {
  if (lead.state !== "follow_up" || lead.callback_at || lead.last_outcome !== "no_answer") return lead.state;
  return missedAttempts(lead.calls) >= 4 ? "last_attempts" : "first_attempts";
}

type MovableLead = Parameters<typeof settingColumn>[0];
export type SettingMove =
  | { kind: "blocked"; reason: string }
  | { kind: "confirm"; action: "no_answer" | "answered" | "book" }
  | { kind: "move"; state: Exclude<SetterStage, "booked"> };

// Both a drop and the accessible stage picker must preserve call counts and the sales handoff.
export function settingMove(lead: MovableLead, target: SettingColumn): SettingMove {
  if (lead.state === "booked") return { kind: "blocked", reason: "Discovery già prenotata" };
  if (settingColumn(lead) === target) return { kind: "blocked", reason: "Fase attuale" };
  if (target === "first_attempts" || target === "last_attempts") {
    const expected = missedAttempts(lead.calls) >= 3 ? "last_attempts" : "first_attempts";
    if (target !== expected) return { kind: "blocked", reason: expected === "first_attempts"
      ? "Disponibile dopo 3 tentativi senza risposta" : "Prosegui in NO ANSWER 4-5" };
    return { kind: "confirm", action: "no_answer" };
  }
  if (target === "booked") return lead.state === "not_interested"
    ? { kind: "blocked", reason: "Riporta il lead in SETTING prima di prenotare" }
    : { kind: "confirm", action: "book" };
  if (target === "follow_up" && lead.last_outcome === "no_answer") {
    return { kind: "confirm", action: "answered" };
  }
  return { kind: "move", state: target };
}
