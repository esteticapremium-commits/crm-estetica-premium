import { useEffect, useState } from "react";
import { supabase, SUPABASE_ANON_KEY } from "./supabaseClient";
import { bookingFields } from "./calendarSales";
import type { GoogleEvent } from "./calendarGoogle";
import type { Lead } from "./types";

export type Recording = { ticket: string; at: string; summary: string; url?: string };
type Week = {
  state: "ready";
  linked: (Recording & { event: string })[];
  reviewed?: { title: string; at: string; url?: string }[];
  separate: { title: string; at: string; url?: string }[];
};
type ResponseState = Week | { state: "loading" | "unavailable" | "connection" };

export async function readFathom<T>(body: object, signal: AbortSignal): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || signal.aborted) throw new Error();
  const response = await fetch("/api/discovery-summary", {
    method: "POST", cache: "no-store", signal, redirect: "error",
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error();
  return response.json();
}

// Keep the comparison inside the CRM. Never send notes or invitation descriptions.
export function callInfo(title: string, lead?: Lead, google?: GoogleEvent) {
  const fields = bookingFields(google);
  return { title, googleId: google?.id, googleTitle: google?.summary, meet: fields.meet,
    email: lead?.email?.trim() || fields.email, name: lead?.name || fields.center };
}

export function useFathomWeek(enabled: boolean, start: Date, end: Date, pending: boolean,
  events: { id: string; at: string; call?: ReturnType<typeof callInfo> }[]) {
  const from = start.getTime();
  const to = end.getTime();
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<{ signature: string; result: ResponseState }>();
  const signature = !enabled || from > Date.now() ? "" : JSON.stringify({
    mode: "week", from, to,
    events: events.flatMap(e => e.call ? [{ id: e.id, at: Date.parse(e.at), ...e.call }] : []),
  });
  useEffect(() => {
    if (!signature || pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const result = await readFathom<ResponseState>(JSON.parse(signature), signal);
        if (!signal.aborted) setData({ signature, result });
      } catch {
        if (!signal.aborted) setData({ signature, result: { state: "unavailable" } });
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [signature, revision, pending]);
  useEffect(() => {
    if (!signature || to < Date.now() - 86400000) return;
    const refresh = () => { if (!document.hidden) setRevision(v => v + 1); };
    const timer = window.setInterval(refresh, 600000);
    return () => window.clearInterval(timer);
  }, [!!signature, to]);
  const result: ResponseState | null = !signature ? null : data?.signature === signature ? data.result : { state: "loading" };
  const recordings = new Map(result?.state === "ready" ? result.linked.map(item => [item.event,item]) : []);
  return { result, recordings, refresh: () => { setData(undefined); setRevision(v => v + 1); } };
}
