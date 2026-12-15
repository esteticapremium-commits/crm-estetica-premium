import LeadDateTimePicker from "./LeadDateTimePicker";
import { APPOINTMENT_DURATION, APPOINTMENT_LABELS, CLOSING_WON_LABEL, allowedOutcomes, type AppointmentOutcome, type AppointmentType } from "./appointments";

const labels: Record<AppointmentOutcome, string> = {
  answered: "Ha risposto", not_interested: "Non interessato",
  qualified: "In target", not_qualified: "Fuori target", no_answer: "No-show", held: "Svolta", no_show: "No-show",
  won: CLOSING_WON_LABEL, lost: "Offerta rifiutata",
};

export function AppointmentTime({ type, value, disabled, onChange, revealPanel, dateOnly, durationMinutes = APPOINTMENT_DURATION[type] }: {
  type: AppointmentType; value: string; disabled?: boolean; onChange: (value: string) => void; revealPanel?: boolean; dateOnly?: boolean; durationMinutes?: number;
}) {
  return <div>
    <p className="calendar-duration">{APPOINTMENT_LABELS[type]} · {durationMinutes} min</p>
    <LeadDateTimePicker value={value} disabled={!!disabled} onChange={onChange} revealPanel={revealPanel} dateOnly={dateOnly} />
  </div>;
}

export function AppointmentOutcomeChoices({ type, value, bookedLabel, disabled, beforeStart = false, onChange }: {
  type: AppointmentType | "confirmation"; bookedLabel?: string; value?: AppointmentOutcome | ""; disabled?: boolean; beforeStart?: boolean; onChange: (value: AppointmentOutcome) => void;
}) {
  const choices = beforeStart ? ["no_show"] as const : allowedOutcomes(type);
  const bookedOutcome = bookedLabel ? (type === "setting" ? "answered" : "qualified") : null;
  return <div className="lead-appointment-actions" role="group" aria-label="Esito della call">
    {choices.map(outcome => <button
      key={outcome}
      data-booked={outcome === bookedOutcome || undefined}
      className={`btn small${value === outcome ? " primary" : ""}`}
      type="button"
      disabled={disabled}
      data-outcome={outcome}
      aria-pressed={value === outcome}
      onClick={() => onChange(outcome)}
    >{outcome === bookedOutcome ? bookedLabel : outcome === "no_show" && (type === "setting" || type === "discovery") ? "Disdetta" : beforeStart ? "No-show preannunciato" : type === "setting" && outcome === "no_answer" ? "Non risponde" : labels[outcome]}</button>)}
  </div>;
}

export function LeadBookingForm({ type, due, note, busy, canConfirm, onDue, onNote, onCancel, onConfirm,
  children, status, noteLimit, revealPanel, timeChoices }: {
  type: AppointmentType; due: string; note: string; busy: boolean; canConfirm: boolean;
  onDue: (value: string) => void; onNote: (value: string) => void; onCancel: () => void; onConfirm: () => void;
  timeChoices?: React.ReactNode; children?: React.ReactNode; status?: React.ReactNode; noteLimit?: number; revealPanel?: boolean;
}) {
  return <div className="activity-box lead-appointment-draft" id="lead-booking-form">
    <AppointmentTime type={type} value={due} disabled={busy} onChange={onDue} revealPanel={revealPanel} dateOnly={timeChoices !== undefined} />
    {timeChoices}
    <details><summary>Opzioni</summary>
      {children}
      <label>Nota<textarea rows={2} maxLength={noteLimit} value={note} disabled={busy} onChange={event => onNote(event.target.value)} /></label>
    </details>
    {status}
    <div className="lead-appointment-actions">
      <button type="button" className="btn small" disabled={busy} onClick={onCancel}>Annulla</button>
      <button type="button" className="btn small primary" disabled={busy || !canConfirm} onClick={onConfirm}>Conferma prenotazione</button>
    </div>
  </div>;
}
