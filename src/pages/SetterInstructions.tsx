import { useRef } from "react";

export default function SetterInstructions({ small = false }: { small?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <button className={small ? "btn small" : "btn"} type="button" aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}>Guida alla chiamata</button>
    <dialog ref={dialog} className="setter-instructions" aria-label="Guida alla chiamata">
      <header>
        <h2>Primo contatto · 2–5 minuti</h2>
        <button className="btn" type="button" onClick={() => dialog.current?.close()}>Chiudi</button>
      </header>
      <div className="setter-instruction-text">
        <h3>Apri la conversazione</h3>
        <p>Presentati, cita il messaggio o la campagna da cui arriva il contatto e chiedi se ha cinque minuti. «Cosa ti ha incuriosito del messaggio?»</p>
        <h3>Conosci il centro</h3>
        <p>Chiedi come ha lavorato finora sul marketing, quante cabine e collaboratrici ha, quali trattamenti vuole valorizzare e quali clienti desidera acquisire. Annota le risposte nella scheda.</p>
        <p>Spiega come lavoriamo sul valore e sulla specializzazione del centro. Lascia la valutazione economica a Ettore.</p>
        <h3>Fissa una discovery con Ettore</h3>
        <p>Proponi un giorno nelle prossime 24–72 ore, poi una fascia e infine un orario libero. Se vuole partire a gennaio, chiedi se le sarebbe utile pianificare già adesso.</p>
        <p>Conferma giorno e ora, salva la prenotazione e invia il video preparatorio su WhatsApp. Se deve riparlarne, concorda un richiamo e salvalo con data e ora.</p>
      </div>
    </dialog>
  </>;
}
