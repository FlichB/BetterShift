// [fork] Urlaubskalender (SPEC 12.45): calendars whose members may have Urlaub.
// A calendar has Urlaub when its switch is on or it holds a rotation; its members are the owner,
// everyone with a share and the Teilnehmer of its rotations. Public subscriptions, share links and guests do not count.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendarShares, calendars } from "@/lib/db/schema";
import { rotationMembers, rotations } from "@/lib/rotation/schema";
import { calendarVacationSettings } from "@/lib/vacation/schema";

export function calendarHasRotation(calendarId: string): boolean {
  return Boolean(db.select({ id: rotations.id }).from(rotations).where(eq(rotations.calendarId, calendarId)).get());
}

export function isVacationCalendar(calendarId: string): boolean {
  const row = db.select().from(calendarVacationSettings).where(eq(calendarVacationSettings.calendarId, calendarId)).get();
  return Boolean(row?.enabled) || calendarHasRotation(calendarId);
}

/** Whether the calendar's Urlaub switch is explicitly on (SPEC 12.48); a rotation alone does not count. */
export function isVacationSwitchOn(calendarId: string): boolean {
  const row = db.select().from(calendarVacationSettings).where(eq(calendarVacationSettings.calendarId, calendarId)).get();
  return Boolean(row?.enabled);
}

export function setVacationCalendar(calendarId: string, enabled: boolean): void {
  db.insert(calendarVacationSettings)
    .values({ calendarId, enabled })
    .onConflictDoUpdate({ target: calendarVacationSettings.calendarId, set: { enabled } })
    .run();
}

/** [fork] SPEC 12.52: whether office@ sends the team events of vacations to this calendar's owner and shares. */
export function isVacationTeamOutlookOn(calendarId: string): boolean {
  const row = db.select().from(calendarVacationSettings).where(eq(calendarVacationSettings.calendarId, calendarId)).get();
  return Boolean(row?.teamOutlook);
}

/** [fork] SPEC 12.52: creates the settings row if needed and changes only the team switch. */
export function setVacationTeamOutlook(calendarId: string, teamOutlook: boolean): void {
  db.insert(calendarVacationSettings)
    .values({ calendarId, teamOutlook })
    .onConflictDoUpdate({ target: calendarVacationSettings.calendarId, set: { teamOutlook } })
    .run();
}

/** [fork] SPEC 12.52: every calendar with the team switch on. */
export function teamOutlookCalendarIds(): string[] {
  return db
    .select({ id: calendarVacationSettings.calendarId })
    .from(calendarVacationSettings)
    .where(eq(calendarVacationSettings.teamOutlook, true))
    .all()
    .map((r) => r.id);
}

/** The candidates that are Urlaubskalender. */
function vacationCalendarSet(candidates: string[]): Set<string> {
  if (candidates.length === 0) return new Set();
  const ids = new Set(
    db
      .select({ id: calendarVacationSettings.calendarId, enabled: calendarVacationSettings.enabled })
      .from(calendarVacationSettings)
      .where(inArray(calendarVacationSettings.calendarId, candidates))
      .all()
      .filter((r) => r.enabled)
      .map((r) => r.id)
  );
  for (const r of db.select({ id: rotations.calendarId }).from(rotations).where(inArray(rotations.calendarId, candidates)).all()) ids.add(r.id);
  return ids;
}

/** The Urlaubskalender the user is a member of, sorted. */
export function vacationCalendarIds(userId: string): string[] {
  const owned = db.select({ id: calendars.id }).from(calendars).where(eq(calendars.ownerId, userId)).all();
  const shared = db.select({ id: calendarShares.calendarId }).from(calendarShares).where(eq(calendarShares.userId, userId)).all();
  const member = db
    .select({ id: rotations.calendarId })
    .from(rotationMembers)
    .innerJoin(rotations, eq(rotations.id, rotationMembers.rotationId))
    .where(eq(rotationMembers.userId, userId))
    .all();
  const candidates = [...new Set([...owned, ...shared, ...member].map((r) => r.id))];
  const enabled = vacationCalendarSet(candidates);
  return candidates.filter((id) => enabled.has(id)).sort();
}

/** The user's Urlaubskalender whose switch is explicitly on (SPEC 12.48); a rotation alone does not count. */
function switchedOnCalendarIds(userId: string): string[] {
  const ids = vacationCalendarIds(userId);
  if (ids.length === 0) return [];
  const on = new Set(
    db
      .select({ id: calendarVacationSettings.calendarId })
      .from(calendarVacationSettings)
      .where(and(inArray(calendarVacationSettings.calendarId, ids), eq(calendarVacationSettings.enabled, true)))
      .all()
      .map((r) => r.id)
  );
  return ids.filter((id) => on.has(id));
}

/**
 * The calendars whose Verwaltung decides on the user's Urlaub, sorted: the calendars of the user's
 * rotations, or, for someone in no rotation, their Urlaubskalender with the switch explicitly on (SPEC 12.48).
 * Neither a calendar of one's own nor sharing a rotation calendar makes anyone the Verwaltung of others.
 */
export function decidingCalendarIds(userId: string): string[] {
  const rotationCalendars = db
    .selectDistinct({ id: rotations.calendarId })
    .from(rotationMembers)
    .innerJoin(rotations, eq(rotations.id, rotationMembers.rotationId))
    .where(eq(rotationMembers.userId, userId))
    .all()
    .map((r) => r.id);
  return rotationCalendars.length > 0 ? rotationCalendars.sort() : switchedOnCalendarIds(userId);
}

/** Members of an Urlaubskalender; empty for any other calendar. */
export function vacationMemberIds(calendarId: string): string[] {
  if (!isVacationCalendar(calendarId)) return [];
  const owner = db.select({ id: calendars.ownerId }).from(calendars).where(eq(calendars.id, calendarId)).get();
  const shared = db.select({ id: calendarShares.userId }).from(calendarShares).where(eq(calendarShares.calendarId, calendarId)).all();
  const member = db
    .select({ id: rotationMembers.userId })
    .from(rotationMembers)
    .innerJoin(rotations, eq(rotations.id, rotationMembers.rotationId))
    .where(eq(rotations.calendarId, calendarId))
    .all();
  const ids = [owner?.id, ...shared.map((r) => r.id), ...member.map((r) => r.id)].filter((id): id is string => Boolean(id));
  return [...new Set(ids)];
}
