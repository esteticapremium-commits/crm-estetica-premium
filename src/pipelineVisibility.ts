import { createContext, useContext } from "react";

// Preferenza personale. I report storici e i permessi del team restano invariati.
export const HiddenPipeline = createContext<string | null>(null);
export const useHiddenPipeline = () => useContext(HiddenPipeline);

export function excludeArchived<T extends { or: (filter: string) => T }>(query: T, hidden: string | null): T {
  return hidden ? query.or(`pipeline_id.is.null,pipeline_id.neq.${hidden}`) : query;
}
