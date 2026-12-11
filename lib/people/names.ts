// [fork] SPEC 12.49: first name, last name and nickname. Pure and database-free so client and server share it.

export const NAME_MAX = 50;
export const NICKNAME_MAX = 30;

export interface PersonNames {
  firstName: string;
  lastName: string;
  nickname: string | null;
}

/** What the helpers need of a person; the split fields are optional so legacy rows without names still work. */
export interface NamedPerson {
  name: string | null;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  nickname?: string | null;
}

/** Trimmed, every run of whitespace collapsed to one space; "" for null and undefined. */
export function cleanName(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ");
}

/** Splits a single legacy name at the first space: "Anna Maria Huber" → Anna / Maria Huber. */
export function splitName(name: string | null | undefined): { firstName: string; lastName: string } {
  const full = cleanName(name);
  const at = full.indexOf(" ");
  return at < 0 ? { firstName: full, lastName: "" } : { firstName: full.slice(0, at), lastName: full.slice(at + 1) };
}

/** `user.name` as stored: "Vorname Nachname". */
export function fullName(firstName: string, lastName: string): string {
  return cleanName(`${firstName} ${lastName}`);
}

/** The name, else the e-mail local part (the old holderDisplayName rule). */
function displayName(person: NamedPerson): string {
  return cleanName(person.name) || cleanName(person.email?.split("@")[0]);
}

/** Rufname: nickname, else first name, else the first word of the display name. */
export function callName(person: NamedPerson): string {
  return cleanName(person.nickname) || cleanName(person.firstName) || (displayName(person).split(" ")[0] ?? "");
}

/** "Vorname Nachname (Nickname)" for lists; the name falls back to the e-mail address. */
export function personLabel(person: NamedPerson): string {
  const base = cleanName(person.name) || cleanName(person.email);
  const nickname = cleanName(person.nickname);
  return nickname ? `${base} (${nickname})` : base;
}

function sortKey(person: NamedPerson): [string, string] {
  if (person.firstName != null) return [cleanName(person.firstName), cleanName(person.lastName)];
  const split = splitName(person.name);
  return [split.firstName, split.lastName];
}

/** By first name, then last name, case-insensitive. */
export function comparePeople(a: NamedPerson, b: NamedPerson): number {
  const [aFirst, aLast] = sortKey(a);
  const [bFirst, bLast] = sortKey(b);
  return (
    aFirst.localeCompare(bFirst, undefined, { sensitivity: "base" }) ||
    aLast.localeCompare(bLast, undefined, { sensitivity: "base" })
  );
}

export type NamesCheck = { ok: true; value: PersonNames } | { ok: false; field: "firstName" | "lastName" | "nickname" };

/** Checks form or request input; first and last name are required, the nickname is optional. */
export function validateNames(input: unknown): NamesCheck {
  const body = (input ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? cleanName(v) : null);
  const firstName = text(body.firstName);
  if (!firstName || firstName.length > NAME_MAX) return { ok: false, field: "firstName" };
  const lastName = text(body.lastName);
  if (!lastName || lastName.length > NAME_MAX) return { ok: false, field: "lastName" };
  if (body.nickname != null && typeof body.nickname !== "string") return { ok: false, field: "nickname" };
  const nickname = text(body.nickname) ?? "";
  if (nickname.length > NICKNAME_MAX) return { ok: false, field: "nickname" };
  return { ok: true, value: { firstName, lastName, nickname: nickname || null } };
}
