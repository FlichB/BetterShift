// [fork] Urlaub: the title of a vacation entry ("{Vorname} Urlaub"), the same in calendar, feed and Outlook.
import { entryTitle, type EntryHolder } from "@/lib/rotation/entry-title";

/** Server side (Outlook, feed): the mail locale's wording. Client side uses t("vacation.entryTitle", { name }). */
const TEMPLATES: Record<string, string> = {
  de: "{Vorname} Urlaub",
  en: "{Vorname} vacation",
  es: "{Vorname} vacaciones",
  fr: "{Vorname} congés",
  it: "{Vorname} ferie",
  cs: "{Vorname} dovolená",
};

/** SPEC 12.46: a timed absence ("{Vorname} abwesend"); the time goes into the entry, not the title. */
const ABSENCE_TEMPLATES: Record<string, string> = {
  de: "{Vorname} abwesend",
  en: "{Vorname} away",
  es: "{Vorname} ausente",
  fr: "{Vorname} absent·e",
  it: "{Vorname} assente",
  cs: "{Vorname} nepřítomen",
};

export function firstNameOf(holder: EntryHolder): string {
  return entryTitle("{Vorname}", holder, "");
}

export function vacationTitle(holder: EntryHolder, locale = process.env.DEFAULT_LOCALE ?? "de"): string {
  return entryTitle(TEMPLATES[locale] ?? TEMPLATES.de, holder, "");
}

export function absenceTitle(holder: EntryHolder, locale = process.env.DEFAULT_LOCALE ?? "de"): string {
  return entryTitle(ABSENCE_TEMPLATES[locale] ?? ABSENCE_TEMPLATES.de, holder, "");
}
