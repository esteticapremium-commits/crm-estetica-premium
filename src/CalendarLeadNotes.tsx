import { useEffect, useRef, useState } from "react";
import { withTimeout } from "./async";
import { romeStamp } from "./dates";
import { appendLeadNote, instantlyHistoryNote, splitNoteHistory } from "./leadNotes";
import { supabase } from "./supabaseClient";
import { speechEngine, speechError, transcript, type Dictation } from "./voiceNote";

type Props = {
  leadId: string;
  clientId: string;
  kind: string;
  at: string;
  disabled: boolean;
  onPending: (pending: boolean) => void;
};

function readable(history: string) {
  return splitNoteHistory(history).filter(item => !instantlyHistoryNote(item));
}

export default function CalendarLeadNotes({ leadId, clientId, kind, at, disabled, onPending }: Props) {
  const [notes, setNotes] = useState<string[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [revision, retry] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState("");
  const [voice, setVoice] = useState<"off" | "listening" | "stopping">("off");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const active = useRef<Dictation | null>(null);
  const saveLock = useRef(false);
  const lastAttempt = useRef<{ text: string; entry: string }>();
  const Engine = speechEngine();
  const recording = voice !== "off";

  useEffect(() => {
    let current = true;
    const query = supabase.from("leads").select("notes").eq("client_id", clientId).eq("id", leadId).single();
    withTimeout(query).then(({ data, error }) => {
      if (!current) return;
      if (error || !data) throw error;
      setNotes(readable(data.notes || ""));
      setLoadError(false);
    }).catch(() => { if (current) setLoadError(true); });
    return () => { current = false; };
  }, [leadId, clientId, revision]);

  useEffect(() => () => {
    const recognizer = active.current;
    active.current = null;
    recognizer?.abort();
  }, []);

  useEffect(() => {
    const pending = recording || saving || !!draft.trim();
    onPending(pending);
    if (!pending) return;
    function warn(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = true; }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft, recording, saving, onPending]);

  function stop() {
    const recognizer = active.current;
    if (!recognizer) return;
    setVoice("stopping");
    try { recognizer.stop(); } catch { recognizer.onend(); }
    window.setTimeout(() => {
      if (active.current === recognizer) {
        recognizer.onend();
        recognizer.abort();
      }
    }, 3500);
  }

  function dictate() {
    if (!Engine || active.current || saveLock.current) return;
    setExpanded(true);
    setMessage("");
    try {
      const recognizer = new Engine();
      active.current = recognizer;
      recognizer.lang = "it-IT";
      recognizer.interimResults = true;
      recognizer.continuous = true;
      const base = draft;
      recognizer.onresult = ({ results }) => {
        if (active.current === recognizer && results.length) setDraft(transcript(base, results));
      };
      recognizer.onend = () => {
        if (active.current !== recognizer) return;
        active.current = null;
        setVoice("off");
      };
      recognizer.onerror = ({ error }) => {
        if (active.current !== recognizer) return;
        setMessage(speechError(error));
        recognizer.onend();
      };
      recognizer.start();
      setVoice("listening");
    } catch {
      active.current = null;
      setVoice("off");
      setMessage(speechError("unavailable"));
    }
  }

  async function save() {
    const text = draft.trim();
    if (!text || active.current || saveLock.current || disabled) return;
    saveLock.current = true;
    setSaving(true);
    setMessage("");
    const entry = lastAttempt.current?.text === text ? lastAttempt.current.entry
      : romeStamp() + " — [" + kind + " · " + romeStamp(at) + "] " + text;
    lastAttempt.current = { entry, text };
    try {
      const history = await appendLeadNote(supabase, leadId, entry, { clientId, deduplicate: true });
      retry(value => value + 1);
      setNotes(readable(history));
      setLoadError(false);
      lastAttempt.current = undefined;
      setDraft("");
      setExpanded(false);
      setMessage("Nota salvata nella scheda del lead.");
    } catch {
      setMessage("Salvataggio non confermato. La bozza è qui, riprova.");
    } finally { saveLock.current = false; setSaving(false); }
  }

  const previous = kind === "Discovery" ? "Setting" : kind === "Closing" ? "Discovery" : "";
  const featured = previous ? notes.find(item => item.includes(" — [" + previous + " · ")) : undefined;
  const first = featured || notes[0];
  const shown = notes.indexOf(first);
  const rest = notes.filter((_, i) => i !== shown);
  return <section className="call-notes" aria-label="Note del lead">
    <div className="call-notes-bar">
      <strong>Note del lead</strong>
      {!expanded && <button className="btn small" type="button" disabled={disabled}
        onClick={() => { setExpanded(true); setMessage(""); }}>Scrivi</button>}
      {Engine && <button type="button" className={'btn small ' + (recording ? 'danger' : 'primary')}
        aria-pressed={recording} disabled={voice === "stopping" || saving || (!recording && disabled)}
        onClick={recording ? stop : dictate}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-4 0h8"/>
        </svg>
        {voice === "stopping" ? "Trascrivo…" : recording ? "Termina" : "Detta nota"}
      </button>}
    </div>
    {Engine && <small>Il browser trascrive la voce. Il CRM salva solo il testo nelle note condivise del lead.</small>}
    {!Engine && <small>Per dettare, premi Scrivi e usa il microfono della tastiera.</small>}
    {expanded && <>
      {(draft.trim() || recording) && <small>Salva o annulla la nota prima di registrare l’esito.</small>}
      <textarea rows={3} aria-label="Nuova nota del lead" placeholder="Cosa vuoi ricordare alla prossima call?"
        value={draft} readOnly={recording || saving} onChange={event => { setDraft(event.target.value); setMessage(""); }} />
      <div className="call-notes-bar">
        {recording ? <span role="status">{voice === "listening" ? "In ascolto…" : "Completo il testo…"}</span> : <>
          <button type="button" className="btn small" disabled={saving} onClick={() => {
            if (draft.trim() && !window.confirm("Scartare la nota non salvata?")) return;
            setDraft(""); setExpanded(false); setMessage("");
          }}>Annulla</button>
          <button type="button" className="btn primary small" disabled={saving || !draft.trim() || disabled}
            onClick={() => void save()}>{saving ? "Salvataggio…" : "Salva nota"}</button>
        </>}
      </div>
    </>}
    {message && <small role="status">{message}</small>}
    {loadError && <div role="alert">Storico non disponibile. <button className="btn small" type="button"
      onClick={() => retry(value => value + 1)}>Riprova</button></div>}
    {first && <div className="call-note-list" tabIndex={0}>
      <p>{first}</p>
      {!!rest.length && <details><summary>Altre note ({rest.length})</summary>
        {rest.map((item, index) => <p key={index}>{item}</p>)}</details>}
    </div>}
  </section>;
}
