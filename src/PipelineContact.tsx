const cardArrivalDate = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "numeric", month: "short", year: "numeric" });

const stop = (event: React.SyntheticEvent) => event.stopPropagation();
export const stopDrag = { onPointerDown: stop, onMouseDown: stop, onTouchStart: stop, onKeyDown: stop };

export function PipelineContact({ lead, readOnly, onCall, children }: {
  lead: { name?: string | null; phone?: string | null; email?: string | null; created_at?: string };
  readOnly?: boolean; onCall?: () => void; children?: React.ReactNode;
}) {
  function startCall(event: React.MouseEvent) {
    event.stopPropagation();
    onCall?.();
  }
  const callablePhone = (lead.phone ?? "").trim().replace(/[^\d+*#,;]/g, "");
  return (
    <>
      <div className="card-name-row">
        <div className="card-identity">
          <div className="name">{lead.name || "(senza nome)"}</div>
          {lead.created_at && <time className="card-arrival" dateTime={lead.created_at}>Arrivato il {cardArrivalDate.format(new Date(lead.created_at))}</time>}
        </div>
        {callablePhone && !readOnly && (
          <a
            className="card-call-button"
            href={`tel:${callablePhone}`}
            aria-label={`Chiama ${lead.name || callablePhone}`}
            {...stopDrag}
            onClick={startCall}
          >
            Chiama
          </a>
        )}
      </div>
      {children}
      {lead.phone && (
        <div className="row">
          <span aria-hidden="true">Tel</span>
          {readOnly || !callablePhone ? <span>{lead.phone}</span> : <a href={`tel:${callablePhone}`} {...stopDrag} onClick={startCall}>
            {lead.phone}
          </a>}
        </div>
      )}
      {lead.email && (
        <div className="row">
          <span aria-hidden="true">Email</span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
            {lead.email}
          </span>
        </div>
      )}
    </>
  );
}
