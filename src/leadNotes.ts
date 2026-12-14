import type { SupabaseClient } from "@supabase/supabase-js";
import { withTimeout } from "./async";

export const NOTE_SEPARATOR = "\n\n---\n\n";
const noteDate = String.raw`\d{2}/\d{2}/\d{4}[ \t]+\d{2}:\d{2}`;
const noteDash = String.raw`[ \t]+—[ \t]+`;
const datedNote = new RegExp(`^(${noteDate})${noteDash}`);
const emailLabel = "(?:Risposta|Anteprima) Instantly\\b";
const emailNote = new RegExp(`^(?:${noteDate}${noteDash})?${emailLabel}`, "i");
const noteBoundary = new RegExp(`\\n{2,}(?:---\\n{2,})?(?=${noteDate}${noteDash})|\\n\\n---\\n\\n(?=${emailLabel})`, "i");
const emailHeader = /^(?:Risposta Instantly(?: del (\d{2}\/\d{2}\/\d{4}) alle (\d{2}:\d{2}))?|Anteprima Instantly(?: · testo integrale non disponibile)?)(?=\n|$)/i;

export function splitNoteHistory(history: string) {
  const text = history.replace(/\r\n?/g, "\n").trim();
  if (!text) return [];

  const entries = text.split(noteBoundary);
  if (entries.length === 1 && !text.includes(NOTE_SEPARATOR) && !emailNote.test(text) && datedNote.test(text) && !/— \[[^\]\n]+ · \d{2}\//.test(text)) {
    // Older quick notes used a single line above the previous, undated history.
    const firstBreak = text.indexOf("\n");
    if (firstBreak !== -1) return [text.slice(0, firstBreak), text.slice(firstBreak + 1).trim()].filter(Boolean);
  }
  return entries.flatMap(entry => emailNote.test(entry) ? [entry] : entry.split(NOTE_SEPARATOR)).map(entry => entry.trim()).filter(Boolean);
}

export function instantlyHistoryNote(note: string) {
  if (!emailNote.test(note)) return null;
  const stamp = note.match(datedNote);
  const content = note.slice(stamp?.[0].length ?? 0);
  const heading = content.match(emailHeader);
  return {
    at: heading?.[1] ? `${heading[1]} ${heading[2]}` : stamp?.[1] ?? null,
    preview: /^Anteprima Instantly\b/i.test(content),
    text: heading ? content.slice(heading[0].length).trimStart() : content,
  };
}

/** Compare-and-swap: a concurrent writer must never lose their note. */
export async function appendLeadNote(client: SupabaseClient, leadId: string, entry: string, options?: { clientId: string; deduplicate: boolean }) {
  for (let attempt = 0; attempt < 4; attempt++) {
    let read = client.from("leads").select("notes").eq("id", leadId);
    if (options) read = read.eq("client_id", options.clientId);
    const current = await withTimeout(read.single());
    if (current.error) throw new Error(current.error.message);
    const previous: string | null = current.data.notes;
    if (options?.deduplicate && previous && splitNoteHistory(previous).includes(entry)) return previous;
    const notes = previous?.trim() ? `${entry}${NOTE_SEPARATOR}${previous}` : entry;
    let update = client.from("leads").update({ notes }).eq("id", leadId);
    if (options) update = update.eq("client_id", options.clientId);
    update = previous === null ? update.is("notes", null) : update.eq("notes", previous);
    const saved = await withTimeout(update.select("id"));
    if (saved.error) throw new Error(saved.error.message);
    if (saved.data?.length === 1) return notes;
  }
  throw new Error("Il lead è in aggiornamento da un altro utente. La tua nota è ancora qui: riprova.");
}
