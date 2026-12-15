import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { user as userTable } from "@/lib/db/schema";
import type { User } from "@/lib/auth";
import { getCalendarAccess, getUserAccessibleCalendars } from "@/lib/auth/permissions";
import { isAdmin, siteAdminCanEditCalendar } from "@/lib/auth/admin";
import { isAuthEnabled } from "@/lib/auth/feature-flags";

function loadUser(userId: string): User | undefined {
  return db.select().from(userTable).where(eq(userTable.id, userId)).get() as unknown as User | undefined;
}

/** Owner, holders of manageCalendarSettings on the calendar, or site admins (spec 12.12). */
export async function canManageRotations(
  userId: string | null | undefined,
  calendarId: string
): Promise<boolean> {
  const access = await getCalendarAccess(userId, calendarId);
  if (access && (access.isOwner || access.can("manageCalendarSettings"))) return true;
  if (!userId) return false;
  return siteAdminCanEditCalendar(loadUser(userId));
}

/**
 * [fork] SPEC 12.48: creating a rotation, adding Teilnehmer and the Urlaub switch need a site
 * admin or superadmin who also manages rotations in the calendar. The role is read from the
 * database, never from the session. Without sign-in nothing is locked.
 */
export async function canAdministerRotationMembership(
  userId: string | null | undefined,
  calendarId: string
): Promise<boolean> {
  if (!isAuthEnabled()) return true;
  if (!userId || !isAdmin(loadUser(userId))) return false;
  return canManageRotations(userId, calendarId);
}

/** [fork] SPEC 12.57: whether the caller manages rotations in any calendar (same set as /api/rotations/calendars). */
export async function managesAnyRotations(userId: string | null | undefined): Promise<boolean> {
  for (const { id } of await getUserAccessibleCalendars(userId)) {
    if (await canManageRotations(userId, id)) return true;
  }
  return false;
}
