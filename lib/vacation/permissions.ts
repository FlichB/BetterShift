// [fork] Urlaub: who may request, and who is the Verwaltung of a person (SPEC 12.43 points 2, 3; SPEC 12.45).
// Requesting needs a Verwaltung. The Verwaltung follows the person's deciding calendars (decidingCalendarIds):
// the calendars of their rotations, or their Urlaubskalender with the switch on if they are in no rotation (SPEC 12.48).
import { db } from "@/lib/db";
import { calendars } from "@/lib/db/schema";
import { canManageRotations } from "@/lib/rotation/permissions";
import { decidingCalendarIds, isVacationCalendar, vacationMemberIds } from "@/lib/vacation/calendars";

// Someone may request only if they have a deciding calendar (SPEC 12.48).
export function canRequestVacation(userId: string): boolean {
  return decidingCalendarIds(userId).length > 0;
}

export async function isManagerOf(actorId: string, userId: string): Promise<boolean> {
  for (const calendarId of decidingCalendarIds(userId)) if (await canManageRotations(actorId, calendarId)) return true;
  return false;
}

/** Everyone with a deciding calendar the actor manages. */
export async function managedUserIds(actorId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const c of db.select({ id: calendars.id }).from(calendars).all()) {
    if (!isVacationCalendar(c.id) || !(await canManageRotations(actorId, c.id))) continue;
    for (const id of vacationMemberIds(c.id)) if (decidingCalendarIds(id).includes(c.id)) ids.add(id);
  }
  return ids;
}
