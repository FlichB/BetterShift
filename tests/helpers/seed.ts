import type { RotationInput } from "@/lib/rotation/validate";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  calendars,
  calendarPermissionBundles,
  calendarShares,
  shiftPresets,
  shifts,
  user,
} from "@/lib/db/schema";
import { parseLocalDate } from "@/lib/date-utils";
import { seedPermissionBundles } from "@/lib/auth/permissions";
import { defaultBundleDefinitionsForNewCalendar } from "@/lib/permission-bundles";

export function createUser(name: string, role: string | null = null): string {
  const id = crypto.randomUUID();
  db.insert(user)
    .values({
      id,
      name,
      email: `${name.toLowerCase()}-${id}@example.test`,
      emailVerified: true,
      role,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .run();
  return id;
}

/** [fork] SPEC 12.48: give an existing test user a site role. */
export function setRole(userId: string, role: "admin" | "superadmin" | null): void {
  db.update(user).set({ role }).where(eq(user.id, userId)).run();
}

export function shareCalendar(
  calendarId: string,
  userId: string,
  seedKey: "read" | "contribute" | "manage" | "admin",
  sharedBy: string
): void {
  const bundle = db
    .select()
    .from(calendarPermissionBundles)
    .where(and(eq(calendarPermissionBundles.calendarId, calendarId), eq(calendarPermissionBundles.seedKey, seedKey)))
    .get();
  if (!bundle) throw new Error(`bundle ${seedKey} missing`);
  db.insert(calendarShares).values({ calendarId, userId, bundleId: bundle.id, sharedBy }).run();
}

/** Owner + n Teilnehmer with the Read bundle, a team calendar and the Samstagsdienst preset. */
export function seedTeam({ members = 8 }: { members?: number } = {}) {
  const ownerId = createUser("Chef");
  const calendarId = crypto.randomUUID();
  db.insert(calendars)
    .values({ id: calendarId, name: "Team", color: "#3b82f6", ownerId, signupsEnabled: true })
    .run();
  seedPermissionBundles(calendarId, defaultBundleDefinitionsForNewCalendar());

  const presetId = crypto.randomUUID();
  db.insert(shiftPresets)
    .values({
      id: presetId,
      calendarId,
      title: "Samstagsdienst",
      startTime: "09:30",
      endTime: "15:00",
      color: "#3b82f6",
    })
    .run();

  const memberIds = Array.from({ length: members }, (_, i) => {
    const id = createUser(`M${i + 1}`);
    shareCalendar(calendarId, id, "read", ownerId);
    return id;
  });
  return { ownerId, memberIds, calendarId, presetId };
}

/** A plain calendar with one all-day shift per Feiertag, as an external sync would create it. */
export function seedHolidays(ownerId: string, entries: { date: string; title: string }[]): string {
  const calendarId = crypto.randomUUID();
  db.insert(calendars).values({ id: calendarId, name: "Feiertage AT", color: "#ef4444", ownerId }).run();
  for (const { date, title } of entries) {
    db.insert(shifts)
      .values({ calendarId, date: parseLocalDate(date), startTime: "00:00", endTime: "23:59", isAllDay: true, title })
      .run();
  }
  return calendarId;
}

/** [fork] A weekly Saturday rotation with 2 Plätze from 2026-11-02, as in lib/rotation/__tests__/service.test.ts. */
export function rotationInputFor(
  team: { calendarId: string; presetId: string },
  memberIds: string[],
  name = "Samstagsdienst"
): RotationInput {
  return {
    name,
    calendarId: team.calendarId,
    presetId: team.presetId,
    memberIds,
    perShift: 2,
    period: "week",
    periodDays: null,
    startDate: "2026-11-02",
    startOffset: 0,
    weekdays: [6],
    skipDates: [],
    closedTitle: "Geschlossen",
    holidayCalendarId: null,
    holidayOpenDates: [],
    entryTitle: "{Nickname} Dienst",
    dayOffEnabled: false,
    dayOffTitle: "{Nickname} dienstfrei",
    dayOffTiming: "after",
    dayOffExcludedIds: [],
    yearlyFairness: false,
    minPresent: null,
    requireExperienced: false,
    experiencedIds: [],
    reinforcedDates: [],
  };
}

/** [fork] A plain shift in the calendar; returns its id. */
export function insertShift(calendarId: string, date = "2026-11-07"): string {
  return db
    .insert(shifts)
    .values({ calendarId, date: parseLocalDate(date), startTime: "09:30", endTime: "15:00", title: "Dienst" })
    .returning({ id: shifts.id })
    .get().id;
}
