// [fork] SPEC 12.49: reading and writing split names. Names are only written here, never through better-auth.
import { eq, inArray, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { fullName, type PersonNames } from "@/lib/people/names";
import { userNames } from "@/lib/people/schema";

export function loadNames(userIds: string[]): Map<string, PersonNames> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const rows = db
    .select({ userId: userNames.userId, firstName: userNames.firstName, lastName: userNames.lastName, nickname: userNames.nickname })
    .from(userNames)
    .where(inArray(userNames.userId, ids))
    .all();
  return new Map(rows.map(({ userId, ...names }) => [userId, names]));
}

export function namesOf(userId: string): PersonNames | null {
  return loadNames([userId]).get(userId) ?? null;
}

/** A title holder for one user; missing names fall back to the legacy first-word rule in callName. */
export function holderOf(userId: string): { name: string | null; email: string | null; firstName: string | null; nickname: string | null } {
  const row = db
    .select({ name: user.name, email: user.email, firstName: userNames.firstName, nickname: userNames.nickname })
    .from(user)
    .leftJoin(userNames, eq(userNames.userId, user.id))
    .where(eq(user.id, userId))
    .get();
  return row ?? { name: null, email: null, firstName: null, nickname: null };
}

/** Writes the names and keeps user.name = "Vorname Nachname". */
export function setNames(userId: string, names: PersonNames): void {
  const now = new Date();
  db.transaction((tx) => {
    tx.insert(userNames)
      .values({ userId, ...names, updatedAt: now })
      .onConflictDoUpdate({ target: userNames.userId, set: { ...names, updatedAt: now } })
      .run();
    tx.update(user).set({ name: fullName(names.firstName, names.lastName), updatedAt: now }).where(eq(user.id, userId)).run();
  });
}

/** First names of a new account; never overwrites names an admin already set. */
export function ensureNames(userId: string, names: { firstName: string; lastName: string }): void {
  db.insert(userNames).values({ userId, firstName: names.firstName, lastName: names.lastName, nickname: null }).onConflictDoNothing().run();
}

/** WHERE fragment: nickname matches a LIKE pattern the caller has escaped with backslash; lower() folds ASCII only. */
export function nicknameMatches(userId: SQLWrapper, pattern: string, lower = false): SQL {
  const column = lower ? sql`lower(${userNames.nickname})` : sql`${userNames.nickname}`;
  return sql`exists (select 1 from ${userNames} where ${userNames.userId} = ${userId} and ${column} like ${pattern} escape '\\')`;
}
