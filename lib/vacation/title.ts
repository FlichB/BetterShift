// [fork] Urlaub: the title of a vacation entry ("{Nickname} Urlaub"), the same in calendar, feed and Outlook.
import { entryTitle, type EntryHolder } from "@/lib/rotation/entry-title";
import { callName } from "@/lib/people/names";

/** Server side (Outlook, feed): the mail locale's wording. Client side uses t("vacation.entryTitle", { name }). */
const TEMPLATES: Record<string, string> = {
  de: "{Nickname} Urlaub",
  en: "{Nickname} vacation",
  es: "{Nickname} vacaciones",
  fr: "{Nickname} congés",
  it: "{Nickname} ferie",
  cs: "{Nickname} dovolená",
};

/** SPEC 12.46: a timed absence ("{Nickname} abwesend"); the time goes into the entry, not the title. */
const ABSENCE_TEMPLATES: Record<string, string> = {
  de: "{Nickname} abwesend",
  en: "{Nickname} away",
  es: "{Nickname} ausente",
  fr: "{Nickname} absent·e",
  it: "{Nickname} assente",
  cs: "{Nickname} nepřítomen",
};

export function callNameOf(holder: EntryHolder): string {
  return callName(holder);
}

export function vacationTitle(holder: EntryHolder, locale = process.env.DEFAULT_LOCALE ?? "de"): string {
  return entryTitle(TEMPLATES[locale] ?? TEMPLATES.de, holder, "");
}

export function absenceTitle(holder: EntryHolder, locale = process.env.DEFAULT_LOCALE ?? "de"): string {
  return entryTitle(ABSENCE_TEMPLATES[locale] ?? ABSENCE_TEMPLATES.de, holder, "");
}
