import { useEffect, useState } from "react";
import { romeStamp } from "./dates";
import { readFathom, type Recording } from "./fathomCalendar";

const messages = {
  missing: "Non risulta una Discovery precedente collegata al lead.",
  ambiguous: "Più registrazioni compatibili. Verifica in Fathom.",
  unmatched: "Nessuna registrazione abbinata con certezza a questa Discovery.",
  pending: "Fathom sta preparando il riepilogo.",
  connection: "Verifica il collegamento a Fathom.",
  unavailable: "Riepilogo temporaneamente non disponibile.",
  loading: "Cerco la Discovery precedente…",
};
type Result = { state: keyof typeof messages } | ({ state: "ready" } & Recording);
type Props = { leadId: string; source: "crm" | "google"; eventId: string };
type Transcript = { state: "ready"; lines: { time: string; speaker: string; text: string }[] }
  | { state: "pending" | "loading" | "expired" | "unavailable" };

export function RecordingLink({ url }: { url?: string }) {
  return url ? <a className="fathom-open" href={url} target="_blank" rel="noopener noreferrer">
    Apri in Fathom <span aria-hidden="true">↗</span>
  </a> : <small>Link non disponibile</small>;
}

export function CallRecording({ call, label }: { call: Recording; label: string }) {
  const [showText, setShowText] = useState(false);
  const [transcript, setTranscript] = useState<Transcript>({ state: "loading" });
  const [attempt, retry] = useState(0);
  const id = call.ticket.split(".")[0];
  const loaded = transcript.state === "ready";
  useEffect(() => {
    if (!showText || loaded) return;
    const controller = new AbortController();
    const { signal } = controller;
    setTranscript({ state: "loading" });
    void readFathom<Transcript>({ mode: "transcript", ticket: call.ticket }, signal)
      .then(data => { if (!signal.aborted) setTranscript(data); })
      .catch(() => { if (!signal.aborted) setTranscript({ state: "unavailable" }); });
    return () => controller.abort();
  }, [showText, loaded, call.ticket, attempt]);

  return <section className="call-notes private-discovery" aria-label={label + " · Fathom"}>
    <div className="call-notes-bar"><strong>{label} · Fathom</strong><small>Solo tu</small></div>
    <small>{romeStamp(call.at)}</small>
    <div className="fathom-controls">
      <div role="group" aria-label="Contenuti della call">
        <button type="button" aria-pressed={!showText} onClick={() => setShowText(false)}>Riepilogo</button>
        <button type="button" aria-pressed={showText} onClick={() => setShowText(true)}>Trascrizione</button>
      </div>
      <RecordingLink url={call.url} />
    </div>
    <div key={id + String(showText)} className="call-note-list" tabIndex={0}>
      {showText ? transcript.state === "ready" ? transcript.lines.map((line, i) =>
        <p key={i}><strong>{line.time} {line.speaker}</strong>{line.text}</p>
      ) : <div role="status">
        {transcript.state === "loading" ? "Carico la trascrizione…" :
          transcript.state === "pending" ? "Trascrizione non ancora disponibile." :
          transcript.state === "expired" ? "Aggiorna il calendario per riaprire la trascrizione." :
          "Trascrizione non disponibile. Puoi aprire la registrazione in Fathom."}
        {["pending","unavailable"].includes(transcript.state) &&
          <button type="button" className="btn small" onClick={() => retry(v => v + 1)}>Riprova</button>}
      </div> : !call.summary ? <small>Riepilogo non ancora disponibile.</small> : call.summary.split(/\r?\n/).map((line, i) => {
        const content = line.trim().replace(/\[([^\]]*)\]\(https?:\/\/[^)]*\)/g, "$1")
          .replace(/\*\*/g, "").replace(/^[-*]\s+/, "• ");
        if (!content) return null;
        return /^#+ /.test(content) ? <strong key={i}>{content.replace(/^#+ /, "")}</strong> : <p key={i}>{content}</p>;
      })}
    </div>
  </section>;
}

export default function DiscoverySummary({ leadId, eventId, source }: Props) {
  const [result, setResult] = useState<Result>({ state: "loading" });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult({ state: "loading" });
    void readFathom<Result>({ leadId, source, eventId }, signal)
      .then(data => { if (!signal.aborted) setResult(data); })
      .catch(() => { if (!signal.aborted) setResult({ state: "unavailable" }); });
    return () => controller.abort();
  }, [leadId, source, eventId, attempt]);

  if (result.state === "ready") return <CallRecording key={result.ticket.split(".")[0]} label="Discovery precedente" call={result} />;
  return <section className="call-notes private-discovery" aria-label="Riepilogo privato Discovery">
    <div className="call-notes-bar"><strong>Discovery precedente · Fathom</strong><small>Solo tu</small></div>
    <div className="call-notes-bar" role="status">
      <small>{messages[result.state]}</small>
      {result.state !== "loading" && result.state !== "missing" &&
        <button type="button" className="btn small" onClick={() => retry(v => v + 1)}>Riprova</button>}
    </div>
  </section>;
}
