import { useEffect, useId, useState } from "react";
import { withTimeout } from "../async";
import { leadSearchFilter, leadSearchText } from "../leadSearch";
import { supabase } from "../supabaseClient";
import "./DatabaseLeads.css";

const pageSize = 20;
type Filter = "available" | "assigned" | "all";
type Contact = {
  id: string; name: string; phone: string; email: string | null; city: string | null; region: string | null;
  source_outcome: string | null; setter_id: string | null; handed_off_at: string | null; state: string;
};
const messageFor = (error: unknown) => typeof error === "object" && error && "message" in error
  ? String(error.message) : "Operazione non riuscita. Riprova.";

export default function DatabaseLeads({ clientId }: { clientId: string }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [total, setTotal] = useState(0);
  const [matching, setMatching] = useState(0);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<Filter>("available");
  const [search, setSearch] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const searchId = useId();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const timer = window.setTimeout(async () => {
      try {
        let query = supabase.from("database_leads")
          .select("id,name,phone,email,city,region,source_outcome,setter_id,handed_off_at,state", { count: "exact" })
          .eq("client_id", clientId);
        if (filter === "available") query = query.is("setter_id", null).is("handed_off_at", null).eq("state", "new");
        if (filter === "assigned") query = query.not("setter_id", "is", null);
        const term = leadSearchText(search);
        if (term) query = query.or(leadSearchFilter(term, ["name", "city", "region", "email", "phone"]));
        const [list, count] = await Promise.all([
          withTimeout(query.order("source_row").order("id").range(page * pageSize, (page + 1) * pageSize - 1)),
          withTimeout(supabase.from("database_leads").select("id", { count: "exact", head: true }).eq("client_id", clientId)),
        ]);
        if (list.error || count.error) throw list.error || count.error;
        if (!active) return;
        const matches = list.count ?? 0;
        setMatching(matches);
        setTotal(count.count ?? 0);
        if (page > 0 && page * pageSize >= matches) {
          setPage(Math.max(0, Math.ceil(matches / pageSize) - 1));
          return;
        }
        setContacts((list.data ?? []) as Contact[]);
      } catch (reason) {
        if (active) { setError(messageFor(reason)); setContacts([]); }
      } finally {
        if (active) setLoading(false);
      }
    }, search ? 220 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [clientId, filter, page, revision, search]);

  function status(contact: Contact) {
    if (contact.handed_off_at) return "Discovery fissata";
    if (contact.state === "booked") return "Già prenotato nel foglio";
    if (contact.setter_id) return "Assegnato";
    return "Da assegnare";
  }

  return <div className="page database-leads">
    <header className="database-leads-header">
      <div><h1>Database Leads</h1><p>{total.toLocaleString("it-IT")} contatti totali · Cold Call 1</p></div>
      <button type="button" className="btn" disabled={loading} onClick={() => { setRevision(value => value + 1); }}>Aggiorna</button>
    </header>
    <section className="panel database-leads-list" aria-label="Contatti">
      <div className="database-leads-filters">
        <label htmlFor={searchId}>Cerca contatti<input id={searchId} type="search" placeholder="Nome, telefono o città" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /></label>
        <label>Stato<select value={filter} onChange={e => { setFilter(e.target.value as Filter); setPage(0); }}>
          <option value="available">Da assegnare</option><option value="assigned">Assegnati</option><option value="all">Tutti i contatti</option>
        </select></label>
      </div>
      {error && <p className="notice err" role="alert">{error}</p>}
      <div className="database-leads-summary">
        <span>{loading ? "Caricamento…" : `${matching.toLocaleString("it-IT")} risultati`}</span>
      </div>
      {!loading && !contacts.length ? <p>Nessun contatto in questa vista.</p> : <ul className="database-lead-rows" aria-label="Elenco contatti" aria-busy={loading}>
        {contacts.map(contact => <li key={contact.id} className="database-lead-row">
          <div className="database-lead-name"><strong>{contact.name}</strong><span>{[contact.city, contact.region].filter(Boolean).join(" · ")}</span></div>
          <div className="database-lead-contact"><a href={`tel:${contact.phone}`}>{contact.phone}</a>{contact.email && <span>{contact.email}</span>}</div>
          <div className="database-lead-status"><b>{status(contact)}</b>{contact.source_outcome && <small>{contact.source_outcome}</small>}</div>
        </li>)}
      </ul>}
      {matching > pageSize && <div className="database-leads-pagination" aria-label="Paginazione">
        <button className="btn" type="button" disabled={loading || page === 0} onClick={() => { setPage(value => value - 1); }}>Indietro</button>
        <span>{page + 1} di {Math.ceil(matching / pageSize)}</span>
        <button className="btn" type="button" disabled={loading || (page + 1) * pageSize >= matching} onClick={() => { setPage(value => value + 1); }}>Avanti</button>
      </div>}
    </section>
  </div>;
}
