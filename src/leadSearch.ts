type SearchColumn = "name" | "phone" | "email" | "city" | "region";
type Contact = Partial<Record<SearchColumn, string | null>>;

export function leadSearchText(value: string) {
  // WhatsApp and other apps may copy invisible direction marks along with the number.
  return value.normalize("NFKC").replace(/\p{Cf}/gu, "").trim();
}

function phoneSearchPattern(query: string) {
  if (!/^[\d+\s()./\p{Pd}]+$/u.test(query)) return null;
  const digits = query.replace(/\D/g, "");
  if (!digits) return null;

  const international = digits.replace(/^00(?=[1-9]\d)/, "");
  const hasCountryCode = query.startsWith("+") || digits.startsWith("00") || international.length > 10;
  const number = hasCountryCode ? international.replace(/^39(?=[03]\d)/, "") : international;
  return number.split("").join("[^0-9]*");
}

export function leadSearchFilter(query: string, columns: readonly SearchColumn[]) {
  const literal = JSON.stringify(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const phone = phoneSearchPattern(query);
  return columns.map(column => column === "phone" && phone
    ? `phone.match.${phone}`
    : `${column}.imatch.${literal}`).join(",");
}

export function leadSearchMatcher(rawQuery: string, columns: readonly SearchColumn[] = ["name", "phone", "email"]) {
  const query = leadSearchText(rawQuery);
  const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("it-IT");
  const text = fold(query);
  const phone = phoneSearchPattern(query);
  const phoneRegex = phone ? new RegExp(phone) : null;

  return (contact: Contact) => !query ||
    fold(columns.map(column => contact[column] || "").filter(Boolean).join(" ")).includes(text) ||
    (phoneRegex?.test(contact.phone || "") ?? false);
}
