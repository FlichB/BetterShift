// [fork] SPEC 12.48: read-only report on existing data the admin-only rule leaves untouched.
import { asc } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendarShares, calendars, user } from "@/lib/db/schema";
import { ADMIN_ROLES } from "@/lib/auth/admin";
import { rotationMembers, rotations } from "@/lib/rotation/schema";
import { calendarVacationSettings } from "@/lib/vacation/schema";

export interface MemberWithoutShare {
  rotationId: string;
  rotationName: string;
  calendarId: string;
  calendarName: string;
  userId: string;
  userName: string;
}

export interface CalendarWithoutAdminOwner {
  calendarId: string;
  calendarName: string;
  ownerName: string | null;
  rotationNames: string[];
  vacationSwitchOn: boolean;
}

export interface MembershipReport {
  membersWithoutShare: MemberWithoutShare[];
  calendarsWithoutAdminOwner: CalendarWithoutAdminOwner[];
}

export function checkRotationMembership(): MembershipReport {
  const calendarById = new Map(
    db.select({ id: calendars.id, name: calendars.name, ownerId: calendars.ownerId }).from(calendars).all().map((c) => [c.id, c])
  );
  const userById = new Map(db.select({ id: user.id, name: user.name, role: user.role }).from(user).all().map((u) => [u.id, u]));
  const shared = new Set(
    db
      .select({ calendarId: calendarShares.calendarId, userId: calendarShares.userId })
      .from(calendarShares)
      .all()
      .map((s) => `${s.calendarId}:${s.userId}`)
  );
  const rotationRows = db
    .select({ id: rotations.id, name: rotations.name, calendarId: rotations.calendarId })
    .from(rotations)
    .orderBy(asc(rotations.name))
    .all();
  const rotationById = new Map(rotationRows.map((r) => [r.id, r]));

  const membersWithoutShare: MemberWithoutShare[] = [];
  const memberRows = db
    .select({ rotationId: rotationMembers.rotationId, userId: rotationMembers.userId })
    .from(rotationMembers)
    .orderBy(asc(rotationMembers.position))
    .all();
  for (const m of memberRows) {
    const rotation = rotationById.get(m.rotationId);
    const calendar = rotation ? calendarById.get(rotation.calendarId) : undefined;
    if (!rotation || !calendar) continue;
    if (calendar.ownerId === m.userId || shared.has(`${calendar.id}:${m.userId}`)) continue;
    membersWithoutShare.push({
      rotationId: rotation.id,
      rotationName: rotation.name,
      calendarId: calendar.id,
      calendarName: calendar.name,
      userId: m.userId,
      userName: userById.get(m.userId)?.name ?? m.userId,
    });
  }

  const switchedOn = new Set(
    db
      .select({ calendarId: calendarVacationSettings.calendarId, enabled: calendarVacationSettings.enabled })
      .from(calendarVacationSettings)
      .all()
      .filter((s) => s.enabled)
      .map((s) => s.calendarId)
  );
  const isAdminRole = (role: string | null | undefined) => (ADMIN_ROLES as readonly string[]).includes(role ?? "");
  const calendarsWithoutAdminOwner: CalendarWithoutAdminOwner[] = [];
  for (const calendar of [...calendarById.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const rotationNames = rotationRows.filter((r) => r.calendarId === calendar.id).map((r) => r.name);
    const vacationSwitchOn = switchedOn.has(calendar.id);
    if (rotationNames.length === 0 && !vacationSwitchOn) continue;
    const owner = calendar.ownerId ? userById.get(calendar.ownerId) : undefined;
    if (isAdminRole(owner?.role)) continue;
    calendarsWithoutAdminOwner.push({
      calendarId: calendar.id,
      calendarName: calendar.name,
      ownerName: owner?.name ?? null,
      rotationNames,
      vacationSwitchOn,
    });
  }

  return { membersWithoutShare, calendarsWithoutAdminOwner };
}
