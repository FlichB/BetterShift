// [fork] Urlaub: who may request, and who is the Verwaltung of a person (SPEC 12.43 points 2, 3; SPEC 12.45).
// Both follow the person's Urlaubskalender (lib/vacation/calendars.ts).
import { db } from "@/lib/db";
import { calendars } from "@/lib/db/schema";
import { canManageRotations } from "@/lib/rotation/permissions";
import { isVacationCalendar, vacationCalendarIds, vacationMemberIds } from "@/lib/vacation/calendars";

export function canRequestVacation(userId: string): boolean {
  return vacationCalendarIds(userId).length > 0;
}

export async function isManagerOf(actorId: string, userId: string): Promise<boolean> {
  for (const calendarId of vacationCalendarIds(userId)) if (await canManageRotations(actorId, calendarId)) return true;
  return false;
}

/** Everyone who is a member of an Urlaubskalender the actor manages. */
export async function managedUserIds(actorId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const c of db.select({ id: calendars.id }).from(calendars).all()) {
    if (!isVacationCalendar(c.id) || !(await canManageRotations(actorId, c.id))) continue;
    for (const id of vacationMemberIds(c.id)) ids.add(id);
  }
  return ids;
}
