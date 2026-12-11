// [fork] SPEC 12.50: what blocks deleting an account, and handing rows the account set up for others
// to the calendar owner before the user row (and its cascades) go. No schema change on upstream tables (ADR 0002).
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendars } from "@/lib/db/schema";
import { rotationMembers, rotations as rotationTable } from "@/lib/rotation/schema";
import type { RemovalBlockers } from "@/lib/people/removal-types";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type RemovalReader = typeof db | Tx;

export function accountRemovalBlockers(userId: string, reader: RemovalReader = db): RemovalBlockers {
  const rotations = reader
    .select({
      id: rotationTable.id,
      name: rotationTable.name,
      calendarId: rotationTable.calendarId,
      calendarName: calendars.name,
    })
    .from(rotationMembers)
    .innerJoin(rotationTable, eq(rotationTable.id, rotationMembers.rotationId))
    .innerJoin(calendars, eq(calendars.id, rotationTable.calendarId))
    .where(eq(rotationMembers.userId, userId))
    .orderBy(asc(rotationTable.name))
    .all();
  const owned = reader
    .select({ id: calendars.id, name: calendars.name })
    .from(calendars)
    .where(eq(calendars.ownerId, userId))
    .orderBy(asc(calendars.name))
    .all();
  return { rotations, calendars: owned };
}

/** Rotations in this calendar that hold the user as a Teilnehmer; their share must stay. */
export function rotationsInCalendarOf(
  calendarId: string,
  userId: string,
  reader: RemovalReader = db
): { id: string; name: string }[] {
  return reader
    .select({ id: rotationTable.id, name: rotationTable.name })
    .from(rotationMembers)
    .innerJoin(rotationTable, eq(rotationTable.id, rotationMembers.rotationId))
    .where(and(eq(rotationMembers.userId, userId), eq(rotationTable.calendarId, calendarId)))
    .orderBy(asc(rotationTable.name))
    .all();
}

/**
 * shift_signups.signed_up_by, calendar_shares.shared_by and calendar_access_tokens.created_by cascade on delete,
 * so deleting an account would take every Platz it generated and every share and link it created with it. Rows of other people move to the owner
 * of the row's calendar; without an owner (or if that is the person) to the row's own user.
 * shifts, shift_presets and calendar_notes keep their rows and just lose the creator mark (see below).
 * Raw SQL keeps the correlated subqueries unambiguous.
 */
export function releaseAuthoredRows(
  writer: RemovalReader,
  userId: string
): { signups: number; shares: number; links: number } {
  const signups = writer.run(sql`
    update shift_signups
    set signed_up_by = coalesce(
      nullif(
        (select calendars.owner_id from shifts inner join calendars on calendars.id = shifts.calendar_id
         where shifts.id = shift_signups.shift_id),
        ${userId}
      ),
      shift_signups.user_id
    )
    where shift_signups.signed_up_by = ${userId} and shift_signups.user_id <> ${userId}`);
  const shares = writer.run(sql`
    update calendar_shares
    set shared_by = coalesce(
      nullif((select calendars.owner_id from calendars where calendars.id = calendar_shares.calendar_id), ${userId}),
      calendar_shares.user_id
    )
    where calendar_shares.shared_by = ${userId} and calendar_shares.user_id <> ${userId}`);
  // A link has no holder to fall back to: without another owner it goes with the account.
  const links = writer.run(sql`
    update calendar_access_tokens
    set created_by = (select calendars.owner_id from calendars where calendars.id = calendar_access_tokens.calendar_id)
    where calendar_access_tokens.created_by = ${userId}
      and exists (select 1 from calendars where calendars.id = calendar_access_tokens.calendar_id
                  and calendars.owner_id is not null and calendars.owner_id <> ${userId})`);
  // Migration 0022 added created_by on these tables without ON DELETE (NO ACTION), although schema.ts says "set null".
  // Null means "no known creator", so clear it here or the user row cannot be deleted.
  writer.run(sql`update shifts set created_by = null where created_by = ${userId}`);
  writer.run(sql`update shift_presets set created_by = null where created_by = ${userId}`);
  writer.run(sql`update calendar_notes set created_by = null where created_by = ${userId}`);
  return { signups: signups.changes, shares: shares.changes, links: links.changes };
}
