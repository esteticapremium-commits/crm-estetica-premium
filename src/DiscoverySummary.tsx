import { useEffect, useState } from "react";
import { romeStamp } from "./dates";
import { supabase, SUPABASE_ANON_KEY } from "./supabaseClient";

const messages = {
  missing: "Non risulta una Discovery precedente collegata al lead.",
  ambiguous: "Ci sono più registrazioni compatibili. Riepilogo nascosto per evitare scambi.",
  unmatched: "Nessuna registrazione abbinata con certezza a questa Discovery.",
  pending: "Fathom sta preparando il riepilogo.",
  connection: "Verifica il collegamento a Fathom.",
  unavailable: "Riepilogo temporaneamente non disponibile.",
  loading: "Cerco la Discovery precedente…",
};
type Result = { state: keyof typeof messages } | { state: "ready"; at: string; summary: string };
type Props = { leadId: string; source: "crm" | "google"; eventId: string };

export default function DiscoverySummary({ leadId, eventId, source }: Props) {
  const [result, setResult] = useState<Result>({ state: "loading" });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult({ state: "loading" });
    async function read() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || signal.aborted) throw new Error();
      const response = await fetch("/api/discovery-summary", {
        method: "POST", cache: "no-store", signal, redirect: "error",
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
        body: JSON.stringify({ leadId, source, eventId }),
      });
      if (!response.ok) throw new Error();
      const data: Result = await response.json();
      if (!signal.aborted) setResult(data);
    }
    void read().catch(() => { if (!signal.aborted) setResult({ state: "unavailable" }); });
    return () => controller.abort();
  }, [leadId, source, eventId, attempt]);

  return <section className="call-notes private-discovery" aria-label="Riepilogo privato Discovery">
    <div className="call-notes-bar"><strong>Discovery · Fathom</strong><small>Solo tu</small></div>
    {result.state === "ready" ? <>
      <small>{romeStamp(result.at)}</small>
      <div className="call-note-list" tabIndex={0}>
        {result.summary.split(/\r?\n/).map((line, i) => {
          const content = line.trim().replace(/\[([^\]]*)\]\(https?:\/\/[^)]*\)/g, "$1")
            .replace(/\*\*/g, "").replace(/^[-*]\s+/, "• ");
          if (!content) return null;
          return /^#+ /.test(content) ? <strong key={i}>{content.replace(/^#+ /, "")}</strong> : <p key={i}>{content}</p>;
        })}
      </div>
    </> : <div className="call-notes-bar" role="status">
      <small>{messages[result.state]}</small>
      {result.state !== "loading" && result.state !== "missing" &&
        <button type="button" className="btn small" onClick={() => retry(v => v + 1)}>Riprova</button>}
    </div>}
  </section>;
}
