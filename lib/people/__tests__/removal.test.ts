// [fork] SPEC 12.50: removal blockers and handing over rows an account authored for others.
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { parseLocalDate } from "@/lib/date-utils";
import { db } from "@/lib/db";
import {
  calendarAccessTokens,
  calendarNotes,
  calendarPermissionBundles,
  calendarShares,
  calendars,
  shiftPresets,
  shiftSignups,
  shifts,
  user,
} from "@/lib/db/schema";
import { accountRemovalBlockers, releaseAuthoredRows, rotationsInCalendarOf } from "@/lib/people/removal";
import { calendarList, hasRemovalBlockers, rotationList } from "@/lib/people/removal-types";
import { createRotation, runGeneration } from "@/lib/rotation/service";
import { createUser, insertShift, rotationInputFor, seedTeam, shareCalendar } from "@/tests/helpers/seed";

const now = new Date(2026, 9, 21, 12, 0); // 2026-10-21 12:00

function signupsOf(calendarId: string) {
  return db
    .select({ userId: shiftSignups.userId, signedUpBy: shiftSignups.signedUpBy })
    .from(shiftSignups)
    .innerJoin(shifts, eq(shifts.id, shiftSignups.shiftId))
    .where(eq(shifts.calendarId, calendarId))
    .all();
}

const sharedByOf = (calendarId: string, userId: string) =>
  db
    .select({ sharedBy: calendarShares.sharedBy })
    .from(calendarShares)
    .where(and(eq(calendarShares.calendarId, calendarId), eq(calendarShares.userId, userId)))
    .get()?.sharedBy;

/** A share link to the calendar's Read bundle, created by createdBy; returns its id. */
function insertAccessToken(calendarId: string, createdBy: string): string {
  const bundle = db
    .select({ id: calendarPermissionBundles.id })
    .from(calendarPermissionBundles)
    .where(and(eq(calendarPermissionBundles.calendarId, calendarId), eq(calendarPermissionBundles.seedKey, "read")))
    .get()!;
  return db
    .insert(calendarAccessTokens)
    .values({ calendarId, token: crypto.randomUUID(), bundleId: bundle.id, createdBy })
    .returning({ id: calendarAccessTokens.id })
    .get().id;
}

const linkCreatorOf = (tokenId: string) =>
  db
    .select({ createdBy: calendarAccessTokens.createdBy })
    .from(calendarAccessTokens)
    .where(eq(calendarAccessTokens.id, tokenId))
    .get()?.createdBy;

describe("accountRemovalBlockers", () => {
  it("names rotations with their calendar, and owned calendars", () => {
    const team = seedTeam({ members: 3 });
    const rotation = createRotation(rotationInputFor(team, team.memberIds.slice(0, 2)), team.ownerId);

    const participant = accountRemovalBlockers(team.memberIds[0]);
    expect(participant).toEqual({
      rotations: [{ id: rotation.id, name: "Samstagsdienst", calendarId: team.calendarId, calendarName: "Team" }],
      calendars: [],
    });
    expect(rotationList(participant)).toBe("Samstagsdienst (Team)");
    expect(hasRemovalBlockers(participant)).toBe(true);

    const owner = accountRemovalBlockers(team.ownerId);
    expect(owner).toEqual({ rotations: [], calendars: [{ id: team.calendarId, name: "Team" }] });
    expect(calendarList(owner)).toBe("Team");

    expect(hasRemovalBlockers(accountRemovalBlockers(team.memberIds[2]))).toBe(false);
  });
});

describe("rotationsInCalendarOf", () => {
  it("only counts rotations of that calendar", () => {
    const team = seedTeam({ members: 2 });
    const other = seedTeam({ members: 0 });
    const rotation = createRotation(rotationInputFor(team, team.memberIds), team.ownerId);
    expect(rotationsInCalendarOf(team.calendarId, team.memberIds[0])).toEqual([{ id: rotation.id, name: "Samstagsdienst" }]);
    expect(rotationsInCalendarOf(other.calendarId, team.memberIds[0])).toEqual([]);
  });
});

describe("releaseAuthoredRows", () => {
  it("without it, deleting the author takes every Platz they generated (the bug)", async () => {
    const team = seedTeam({ members: 4 });
    const admin = createUser("Ada", "admin");
    const rotation = createRotation(rotationInputFor(team, team.memberIds), team.ownerId);
    await runGeneration(rotation.id, "2026-11-02", "2026-11-30", admin, now);
    expect(signupsOf(team.calendarId).length).toBeGreaterThan(0);
    // Only the creator marks are cleared (migration 0022 left them NO ACTION), so the signup cascade is what remains.
    db.update(shifts).set({ createdBy: null }).where(eq(shifts.calendarId, team.calendarId)).run();
    db.delete(user).where(eq(user.id, admin)).run();
    expect(signupsOf(team.calendarId)).toHaveLength(0);
  });

  it("hands Plätze of others to the calendar owner, so they survive the delete", async () => {
    const team = seedTeam({ members: 4 });
    const admin = createUser("Ada", "admin");
    const rotation = createRotation(rotationInputFor(team, team.memberIds), team.ownerId);
    await runGeneration(rotation.id, "2026-11-02", "2026-11-30", admin, now);
    const before = signupsOf(team.calendarId);
    expect(before.every((s) => s.signedUpBy === admin)).toBe(true);

    expect(db.transaction((tx) => releaseAuthoredRows(tx, admin))).toEqual({ signups: before.length, shares: 0, links: 0 });
    db.delete(user).where(eq(user.id, admin)).run();

    const after = signupsOf(team.calendarId);
    expect(after).toHaveLength(before.length);
    expect(after.every((s) => s.signedUpBy === team.ownerId)).toBe(true);
  });

  it("leaves the person's own Plätze alone", () => {
    const team = seedTeam({ members: 2 });
    const [m1, m2] = team.memberIds;
    const shiftId = insertShift(team.calendarId);
    db.insert(shiftSignups).values([
      { shiftId, userId: m1, signedUpBy: m1 },
      { shiftId, userId: m2, signedUpBy: m1 },
    ]).run();
    expect(releaseAuthoredRows(db, m1)).toEqual({ signups: 1, shares: 0, links: 0 });
    expect(signupsOf(team.calendarId)).toEqual(
      expect.arrayContaining([
        { userId: m1, signedUpBy: m1 },
        { userId: m2, signedUpBy: team.ownerId },
      ])
    );
  });

  it("falls back to the holder when the calendar has no owner", () => {
    const team = seedTeam({ members: 1 });
    const admin = createUser("Ada", "admin");
    const shiftId = insertShift(team.calendarId);
    db.insert(shiftSignups).values({ shiftId, userId: team.memberIds[0], signedUpBy: admin }).run();
    db.update(calendars).set({ ownerId: null }).where(eq(calendars.id, team.calendarId)).run();
    releaseAuthoredRows(db, admin);
    expect(signupsOf(team.calendarId)).toEqual([{ userId: team.memberIds[0], signedUpBy: team.memberIds[0] }]);
  });

  it("clears creator marks on shifts, presets and notes so the account can be deleted", () => {
    const team = seedTeam({ members: 0 });
    const admin = createUser("Ada", "admin");
    const shiftId = db
      .insert(shifts)
      .values({ calendarId: team.calendarId, date: parseLocalDate("2026-11-07"), startTime: "09:30", endTime: "15:00", title: "Dienst", createdBy: admin })
      .returning({ id: shifts.id })
      .get().id;
    const presetId = db
      .insert(shiftPresets)
      .values({ calendarId: team.calendarId, title: "P", startTime: "08:00", endTime: "12:00", createdBy: admin })
      .returning({ id: shiftPresets.id })
      .get().id;
    const noteId = db
      .insert(calendarNotes)
      .values({ calendarId: team.calendarId, date: parseLocalDate("2026-11-07"), note: "N", createdBy: admin })
      .returning({ id: calendarNotes.id })
      .get().id;

    releaseAuthoredRows(db, admin);
    db.delete(user).where(eq(user.id, admin)).run();

    expect(db.select({ c: shifts.createdBy }).from(shifts).where(eq(shifts.id, shiftId)).get()).toEqual({ c: null });
    expect(db.select({ c: shiftPresets.createdBy }).from(shiftPresets).where(eq(shiftPresets.id, presetId)).get()).toEqual({ c: null });
    expect(db.select({ c: calendarNotes.createdBy }).from(calendarNotes).where(eq(calendarNotes.id, noteId)).get()).toEqual({ c: null });
  });

  it("hands shares the person created to the calendar owner", () => {
    const team = seedTeam({ members: 0 });
    const admin = createUser("Ada", "admin");
    const guest = createUser("Gast");
    shareCalendar(team.calendarId, guest, "read", admin);
    expect(releaseAuthoredRows(db, admin)).toEqual({ signups: 0, shares: 1, links: 0 });
    db.delete(user).where(eq(user.id, admin)).run();
    expect(sharedByOf(team.calendarId, guest)).toBe(team.ownerId);
  });

  it("hands share links to the calendar owner; without an owner they go with the account", () => {
    const team = seedTeam({ members: 0 });
    const orphan = seedTeam({ members: 0 });
    const admin = createUser("Ada", "admin");
    const teamLink = insertAccessToken(team.calendarId, admin);
    const orphanLink = insertAccessToken(orphan.calendarId, admin);
    db.update(calendars).set({ ownerId: null }).where(eq(calendars.id, orphan.calendarId)).run();

    expect(releaseAuthoredRows(db, admin)).toEqual({ signups: 0, shares: 0, links: 1 });
    db.delete(user).where(eq(user.id, admin)).run();

    expect(linkCreatorOf(teamLink)).toBe(team.ownerId);
    expect(linkCreatorOf(orphanLink)).toBeUndefined();
  });
});
