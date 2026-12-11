// lib/people/bans.ts
// [fork] SPEC 12.50: whether an account is banned right now (better-auth's rule: an expired ban no longer counts).
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { formatDateToLocal } from "@/lib/date-utils";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface BannedMember {
  userId: string;
  /** Local YYYY-MM-DD the ban ends; null = no end. */
  until: string | null;
}

export function isBanActive(row: { banned: boolean | null; banExpires: Date | null }, now: Date): boolean {
  if (!row.banned) return false;
  return !row.banExpires || row.banExpires.getTime() > now.getTime();
}

/** The users of `userIds` banned at `now`, in the given order. */
export function activeBans(reader: typeof db | Tx, userIds: string[], now: Date): BannedMember[] {
  if (userIds.length === 0) return [];
  const rows = reader
    .select({ id: user.id, banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(inArray(user.id, userIds))
    .all();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return userIds.flatMap((userId) => {
    const row = byId.get(userId);
    if (!row || !isBanActive(row, now)) return [];
    return [{ userId, until: row.banExpires ? formatDateToLocal(row.banExpires) : null }];
  });
}
