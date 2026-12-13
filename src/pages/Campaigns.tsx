import { useEffect, useRef, useState } from "react";
import { supabase } from "../supabaseClient";
import "./Campaigns.css";

const origin = "https://ep-gestionale-whatsapp.vercel.app";
const areas = [
  ["/", "Panoramica"], ["/campagne", "Campagne"], ["/conversazioni", "Conversazioni"],
  ["/modelli", "Modelli"], ["/contatti", "Contatti"], ["/spese", "Spese"], ["/impostazioni", "Impostazioni"],
] as const;
const unavailable = "La sezione non risponde. Riprova tra qualche secondo.";

export default function Campaigns({visible}: {visible: boolean}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [attempt, retry] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [unread, setUnread] = useState(0);
  const [section, setSection] = useState("/");
  const current = useRef("/");
  const navigation = useRef<HTMLElement>(null);

  useEffect(() => {
    let alive = true;
    let pending = false;
    let lastRenewal = 0;
    let loaded = false;
    let failures = 0;
    const timeout = window.setTimeout(() => { if (!loaded) setError(unavailable); }, 35000);
    async function authorize() {
      if (pending) return;
      pending = true;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!alive || !session) throw new Error();
        const response = await fetch("/api/campagne-access", {
          method: "POST", cache: "no-store", signal: AbortSignal.timeout(15000),
          headers: { Authorization: "Bearer " + session.access_token },
        });
        if (!alive) return;
        if (response.status === 401 || response.status === 403) {
          setError("Accesso riservato al titolare. Verifica la sessione del CRM.");
          return;
        }
        if (!response.ok) throw new Error();
        const { ticket } = await response.json();
        if (typeof ticket !== "string") throw new Error();
        if (alive) frame.current?.contentWindow?.postMessage({ type: "ep:grant", ticket, path: current.current }, origin);
      } catch {
        if (alive && (!loaded || ++failures >= 3)) setError(unavailable);
      } finally { pending = false; }
    }
    function receive(event: MessageEvent) {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return;
      const msg = event.data;
      if (msg?.type === "ep:request") { void authorize(); return; }
      if (msg?.type === "ep:error") { setError(unavailable); return; }
      if (msg?.type === "ep:cookie") { setError("Il browser blocca la sessione di Campagne WhatsApp. Consenti i cookie per questa sezione e riprova."); return; }
      if (msg?.type === "ep:renewed" || msg?.type === "ep:page") {
        if (!lastRenewal || msg.type === "ep:renewed") lastRenewal = Date.now();
        failures = 0;
        setError("");
      }
      if (msg?.type === "ep:page" && typeof msg.path === "string") {
        const area = areas.find(([url]) => url === msg.path || (url !== "/" && msg.path.startsWith(url + "/")));
        if (!area) return;
        current.current = area[0];
        setSection(area[0]);
        if (Number.isSafeInteger(msg.unread)) setUnread(msg.unread);
        loaded = true;
        setReady(true);
        window.clearTimeout(timeout);
      }
    }
    function refresh() {
      if (loaded && Date.now() - lastRenewal > 180000) void authorize();
    }
    window.addEventListener("message", receive);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 45000);
    if (frame.current) frame.current.src = origin + "/crm";
    return () => {
      alive = false;
      window.removeEventListener("message", receive);
      window.removeEventListener("focus", refresh);
      window.clearTimeout(timeout);
      window.clearInterval(timer);
    };
  }, [attempt]);

  useEffect(() => {
    if (visible) navigation.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [visible, section]);

  return <section className="ep-campaigns" hidden={!visible} aria-label="Campagne WhatsApp">
    <header>
      <h1>Campagne WhatsApp</h1>
      <nav ref={navigation} aria-label="Sezioni WhatsApp">
        {areas.map(([url, name]) => <button key={url} type="button" disabled={!ready || !!error}
          aria-current={section === url ? "page" : undefined}
          onClick={() => frame.current?.contentWindow?.postMessage({ type: "ep:go", path: url }, origin)}>
          {name}{url === "/conversazioni" && unread > 0 && <span aria-label={unread + " da leggere"}>{unread > 99 ? "99+" : unread}</span>}
        </button>)}
      </nav>
    </header>
    <div className="ep-campaign-body">
      {(!ready || error) && <div className="ep-campaign-status" role={error ? "alert" : "status"}>
        {error || "Caricamento delle campagne…"}
        {error && <button className="btn primary" onClick={() => {setError(""); setReady(false); retry(n => n+1);}}>Riprova</button>}
      </div>}
      <iframe ref={frame} key={attempt} title="Area operativa WhatsApp" hidden={!ready || !!error}
        sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox"
        allow="clipboard-write" referrerPolicy="no-referrer" />
    </div>
  </section>;
}
