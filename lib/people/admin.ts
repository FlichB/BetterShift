// [fork] SPEC 12.49: admin-side name changes and the duplicate call name hint.
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { callName, cleanName, splitName, validateNames, type PersonNames } from "@/lib/people/names";
import { userNames } from "@/lib/people/schema";
import { namesOf, setNames } from "@/lib/people/service";

type NameField = keyof PersonNames;
const NAME_FIELDS = ["firstName", "lastName", "nickname"] as const;

/** The stored names; a user without a row counts as split from the display name. */
export function namesBefore(userId: string): PersonNames {
  const stored = db.select({ name: user.name }).from(user).where(eq(user.id, userId)).get();
  return namesOf(userId) ?? { ...splitName(stored?.name), nickname: null };
}

/** The fields in which `next` differs from what is stored. */
export function changedNameFields(userId: string, next: PersonNames): NameField[] {
  const before = namesBefore(userId);
  return NAME_FIELDS.filter((key) => before[key] !== next[key]);
}

export function changeNamesAsAdmin(
  userId: string,
  input: unknown
): { ok: false; field: NameField } | { ok: true; changed: NameField[]; oldValues: Partial<PersonNames>; newValues: Partial<PersonNames> } {
  const check = validateNames(input);
  if (!check.ok) return check;
  const before = namesBefore(userId);
  const changed = changedNameFields(userId, check.value);
  if (changed.length === 0) return { ok: true, changed: [], oldValues: {}, newValues: {} };
  setNames(userId, check.value);
  const pick = (names: PersonNames) => Object.fromEntries(changed.map((key) => [key, names[key]])) as Partial<PersonNames>;
  return { ok: true, changed, oldValues: pick(before), newValues: pick(check.value) };
}

/** Other users whose call name equals `call`; small user base, so computed in memory. */
export function sameCallName(call: string, excludeUserId: string | null): { id: string; name: string }[] {
  const wanted = cleanName(call).toLocaleLowerCase();
  if (!wanted) return [];
  return db
    .select({ id: user.id, name: user.name, email: user.email, firstName: userNames.firstName, nickname: userNames.nickname })
    .from(user)
    .leftJoin(userNames, eq(userNames.userId, user.id))
    .all()
    .filter((u) => u.id !== excludeUserId && callName(u).toLocaleLowerCase() === wanted)
    .map((u) => ({ id: u.id, name: u.name }));
}
