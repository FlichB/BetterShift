// [fork] Eintragsvorlage (spec 2026-10-27 "Ein Eintrag pro Person", SPEC 12.49): the title of one Platz.
// Pure and database-free so the calendar (client) and Outlook/feed (server) share it.
import { callName } from "@/lib/people/names";

export const ENTRY_TITLE_DEFAULT = "{Nickname} Dienst"; // the service always stores it explicitly; the old column default is never used
export const ENTRY_TITLE_MAX = 100;

export type EntryTitleCheck = "ok" | "missingName" | "unknownPlaceholder" | "length";

export interface EntryHolder {
  name: string | null;
  email: string | null;
  firstName?: string | null; // [fork] SPEC 12.49
  nickname?: string | null;
}

const PLACEHOLDER = /\{([^{}]*)\}/g;
const KNOWN = new Set(["Nickname", "Name", "Dienst"]);

export function validateEntryTitle(template: string): EntryTitleCheck {
  const trimmed = template.trim();
  if (trimmed.length < 1 || trimmed.length > ENTRY_TITLE_MAX) return "length";
  const used = [...trimmed.matchAll(PLACEHOLDER)].map((m) => m[1]);
  if (used.some((key) => !KNOWN.has(key))) return "unknownPlaceholder";
  if (/[{}]/.test(trimmed.replace(PLACEHOLDER, ""))) return "unknownPlaceholder"; // a stray brace
  if (!used.includes("Nickname") && !used.includes("Name")) return "missingName";
  return "ok";
}

/** The holder's name with collapsed whitespace, or the e-mail local part when there is none. */
export function holderDisplayName(holder: EntryHolder): string {
  const name = holder.name?.trim().replace(/\s+/g, " ");
  if (name) return name;
  return holder.email?.split("@")[0]?.trim() ?? "";
}

export function entryTitle(template: string, holder: EntryHolder, dutyTitle: string): string {
  const call = callName(holder);
  // {Vorname} was rewritten to {Nickname} by migration 0021; it still renders so a stray old value never shows braces.
  const values: Record<string, string> = { Nickname: call, Vorname: call, Name: holderDisplayName(holder), Dienst: dutyTitle.trim() };
  return template
    .replace(PLACEHOLDER, (match, key: string) => values[key] ?? match)
    .replace(/\s+/g, " ")
    .trim();
}
