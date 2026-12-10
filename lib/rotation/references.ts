import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendarShares, calendars, shiftPresets } from "@/lib/db/schema";
import { canViewCalendar } from "@/lib/auth/permissions";
import type { RotationInput } from "@/lib/rotation/validate";

/**
 * Checks that need the database; returns an error code for rotation.errors.<code> or null.
 * previousHolidayCalendarId is the stored Feiertagskalender on an update: the actor's access to
 * it is only checked when it changes, so a co-manager without access can still save the rotation.
 * previousMemberIds are the stored Teilnehmer on an update: only Teilnehmer not in it must be
 * owner or have a share (SPEC 12.48); stored ones keep the older canViewCalendar() check.
 */
export async function checkRotationReferences(
  input: RotationInput,
  actorId: string | undefined,
  previousHolidayCalendarId: string | null = null,
  previousMemberIds: readonly string[] = []
): Promise<string | null> {
  const calendar = db.select().from(calendars).where(eq(calendars.id, input.calendarId)).get();
  if (!calendar) return "calendarId";
  if (!calendar.signupsEnabled) return "signupsDisabled";
  const preset = db
    .select()
    .from(shiftPresets)
    .where(
      and(
        eq(shiftPresets.id, input.presetId),
        eq(shiftPresets.calendarId, input.calendarId),
        isNull(shiftPresets.archivedAt)
      )
    )
    .get();
  if (!preset) return "presetId";
  // [fork] SPEC 12.48: public subscriptions, share links and guests never make a new Teilnehmer.
  const stored = new Set(previousMemberIds);
  for (const memberId of input.memberIds) {
    if (!stored.has(memberId) && !hasOwnerOrShare(input.calendarId, memberId)) return "memberNotShared";
  }
  for (const memberId of input.memberIds) {
    if (!(await canViewCalendar(memberId, input.calendarId))) return "members";
  }
  if (input.holidayCalendarId !== null) {
    if (input.holidayCalendarId === input.calendarId) return "holidayCalendarSame";
    const holidays = db.select({ id: calendars.id }).from(calendars).where(eq(calendars.id, input.holidayCalendarId)).get();
    if (!holidays) return "holidayCalendar";
    const changed = input.holidayCalendarId !== previousHolidayCalendarId;
    if (changed && !(await canViewCalendar(actorId, input.holidayCalendarId))) return "holidayCalendar";
  }
  return null;
}

/** [fork] SPEC 12.48: the user owns the calendar or has a calendarShares row in it. */
export function hasOwnerOrShare(calendarId: string, userId: string): boolean {
  const calendar = db.select({ ownerId: calendars.ownerId }).from(calendars).where(eq(calendars.id, calendarId)).get();
  if (calendar?.ownerId === userId) return true;
  return Boolean(
    db
      .select({ id: calendarShares.id })
      .from(calendarShares)
      .where(and(eq(calendarShares.calendarId, calendarId), eq(calendarShares.userId, userId)))
      .get()
  );
}

export function calendarNameOf(calendarId: string): string {
  return db.select({ name: calendars.name }).from(calendars).where(eq(calendars.id, calendarId)).get()?.name ?? "";
}
