// [fork] Tests for checkRotationReferences(): Feiertagskalender and new Teilnehmer (SPEC 12.48).
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { calendarPermissionBundles, calendars, userCalendarSubscriptions } from "@/lib/db/schema";
import { checkRotationReferences } from "@/lib/rotation/references";
import type { RotationInput } from "@/lib/rotation/validate";
import { createUser, seedHolidays, seedTeam } from "@/tests/helpers/seed";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

let team: ReturnType<typeof seedTeam>;
let input: RotationInput;

beforeEach(() => {
  team = seedTeam({ members: 2 });
  input = {
    name: "Samstagsdienst",
    calendarId: team.calendarId,
    presetId: team.presetId,
    memberIds: team.memberIds,
    perShift: 1,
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
});

describe("checkRotationReferences – Feiertagskalender", () => {
  it("accepts a calendar the actor can view", async () => {
    const holidays = seedHolidays(team.ownerId, []);
    expect(await checkRotationReferences({ ...input, holidayCalendarId: holidays }, team.ownerId)).toBeNull();
  });

  it("rejects the team calendar itself", async () => {
    expect(await checkRotationReferences({ ...input, holidayCalendarId: team.calendarId }, team.ownerId)).toBe(
      "holidayCalendarSame"
    );
  });

  it("rejects the team calendar itself even when unchanged", async () => {
    expect(
      await checkRotationReferences({ ...input, holidayCalendarId: team.calendarId }, team.ownerId, team.calendarId)
    ).toBe("holidayCalendarSame");
  });

  it("rejects a missing calendar", async () => {
    expect(await checkRotationReferences({ ...input, holidayCalendarId: crypto.randomUUID() }, team.ownerId)).toBe(
      "holidayCalendar"
    );
  });

  it("rejects a newly chosen calendar the actor cannot view", async () => {
    const foreign = seedHolidays(createUser("Fremd"), []);
    expect(await checkRotationReferences({ ...input, holidayCalendarId: foreign }, team.ownerId, null)).toBe(
      "holidayCalendar"
    );
  });

  it("passes an unchanged calendar the actor cannot view (co-manager saves)", async () => {
    const foreign = seedHolidays(createUser("Fremd"), []);
    expect(await checkRotationReferences({ ...input, holidayCalendarId: foreign }, team.ownerId, foreign)).toBeNull();
  });
});

/** A signed-in user who sees the calendar only through a public subscription. */
function subscribePublicly(calendarId: string): string {
  const read = db
    .select()
    .from(calendarPermissionBundles)
    .where(and(eq(calendarPermissionBundles.calendarId, calendarId), eq(calendarPermissionBundles.seedKey, "read")))
    .get()!;
  db.update(calendars).set({ guestBundleId: read.id }).where(eq(calendars.id, calendarId)).run();
  const id = createUser("Abo");
  db.insert(userCalendarSubscriptions).values({ userId: id, calendarId, status: "subscribed" }).run();
  return id;
}

describe("checkRotationReferences – new Teilnehmer (SPEC 12.48)", () => {
  it("accepts the owner and people with a share", async () => {
    expect(await checkRotationReferences({ ...input, memberIds: [team.ownerId, ...team.memberIds] }, team.ownerId)).toBeNull();
  });

  it("rejects a new Teilnehmer who only subscribed to the public calendar", async () => {
    const subscriber = subscribePublicly(team.calendarId);
    expect(
      await checkRotationReferences({ ...input, memberIds: [...team.memberIds, subscriber] }, team.ownerId, null, team.memberIds)
    ).toBe("memberNotShared");
  });

  it("rejects an outsider as memberNotShared", async () => {
    expect(await checkRotationReferences({ ...input, memberIds: [...team.memberIds, createUser("Fremd")] }, team.ownerId)).toBe(
      "memberNotShared"
    );
  });

  it("keeps a stored Teilnehmer without share (existing data)", async () => {
    const subscriber = subscribePublicly(team.calendarId);
    const stored = [...team.memberIds, subscriber];
    expect(await checkRotationReferences({ ...input, memberIds: stored }, team.ownerId, null, stored)).toBeNull();
  });
});
