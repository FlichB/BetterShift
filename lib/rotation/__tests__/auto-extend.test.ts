// [fork] SPEC 12.51: Rotationen automatisch fortschreiben.
import { and, eq, gte } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { auditLogs, calendars, shiftPresets, shiftSignups, user } from "@/lib/db/schema";
import { autoExtendDue, autoExtendInfo, autoExtendRotation } from "@/lib/rotation/auto-extend";
import { rotationDuties, rotationMembers, rotations } from "@/lib/rotation/schema";
import { createRotation, getRotation, planEnd } from "@/lib/rotation/service";
import { at, enableAutoExtend, mailsOf, seedGenerated, statusOf } from "@/lib/rotation/__tests__/auto-extend-fixtures";
import { rotationInputFor, seedTeam } from "@/tests/helpers/seed";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

afterEach(() => vi.unstubAllEnvs());

function configureMail() {
  vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
  vi.stubEnv("OUTLOOK_DRY_RUN", "true");
}

const dutiesOf = (rotationId: string) =>
  db
    .select({ date: rotationDuties.date, shiftId: rotationDuties.shiftId })
    .from(rotationDuties)
    .where(eq(rotationDuties.rotationId, rotationId))
    .all()
    .sort((a, b) => a.date.localeCompare(b.date));

describe("autoExtendRotation", () => {
  it("appends after the plan end up to the end of this month + N, as the calendar owner", async () => {
    const { team, rotation } = await seedGenerated();
    enableAutoExtend(rotation.id, 1);
    const before = dutiesOf(rotation.id);

    const outcome = await autoExtendRotation(rotation.id, at("2026-11-10"));
    expect(outcome).toMatchObject({ kind: "extended", from: "2026-11-29", to: "2026-12-31", summary: { created: 4, updated: 0, deleted: 0 } });

    const after = dutiesOf(rotation.id);
    expect(after.map((d) => d.date)).toEqual([
      "2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28",
      "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26",
    ]);
    expect(after.slice(0, 4)).toEqual(before); // existing duties untouched
    const signers = db
      .select({ signedUpBy: shiftSignups.signedUpBy })
      .from(shiftSignups)
      .innerJoin(rotationDuties, eq(rotationDuties.shiftId, shiftSignups.shiftId))
      .where(and(eq(rotationDuties.rotationId, rotation.id), gte(rotationDuties.date, "2026-12-01")))
      .all();
    expect(signers).toHaveLength(8);
    expect(signers.every((s) => s.signedUpBy === team.ownerId)).toBe(true);
    expect(statusOf(rotation.id)).toMatchObject({ checkedOn: "2026-11-10", extendedOn: "2026-11-10", extendedTo: "2026-12-31", error: null });

    await new Promise((resolve) => setTimeout(resolve, 0)); // audit entries are written in a microtask
    const audit = db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, rotation.id), eq(auditLogs.action, "rotation.auto_extended")))
      .get();
    expect(JSON.parse(audit!.metadata!)).toMatchObject({
      rotationName: "Samstagsdienst",
      calendarName: "Team",
      from: "2026-11-29",
      to: "2026-12-31",
      created: 4,
    });
  });

  it("counts days up to the last target as covered and adds whole months", async () => {
    const { rotation } = await seedGenerated();
    enableAutoExtend(rotation.id, 1);
    await autoExtendRotation(rotation.id, at("2026-11-10"));

    expect(await autoExtendRotation(rotation.id, at("2026-11-11"))).toEqual({ kind: "upToDate" });
    expect(statusOf(rotation.id)).toMatchObject({ checkedOn: "2026-11-11", extendedTo: "2026-12-31" });

    expect(await autoExtendRotation(rotation.id, at("2026-12-01"))).toMatchObject({
      kind: "extended",
      from: "2027-01-01",
      to: "2027-01-31",
      summary: { created: 5 },
    });
    expect(planEnd(db, rotation.id)).toBe("2027-01-30");
  });

  it("starts today when the plan end has passed and leaves the gap empty", async () => {
    const { rotation } = await seedGenerated();
    enableAutoExtend(rotation.id, 1);
    expect(await autoExtendRotation(rotation.id, at("2027-02-10"))).toMatchObject({
      kind: "extended",
      from: "2027-02-10",
      to: "2027-03-31",
      summary: { created: 7 },
    });
    expect(dutiesOf(rotation.id).filter((d) => d.date > "2026-11-28" && d.date < "2027-02-10")).toEqual([]);
  });

  it("does nothing while switched off", async () => {
    const { rotation } = await seedGenerated();
    expect(await autoExtendRotation(rotation.id, at("2026-11-10"))).toEqual({ kind: "skipped" });
    expect(statusOf(rotation.id)).toBeUndefined();
    expect(planEnd(db, rotation.id)).toBe("2026-11-28");
  });

  it("writes nothing on a hard error and mails once per error, again after a success", async () => {
    configureMail();
    const { team, rotation } = await seedGenerated();
    enableAutoExtend(rotation.id, 1);
    const setArchived = (archivedAt: Date | null) =>
      db.update(shiftPresets).set({ archivedAt }).where(eq(shiftPresets.id, team.presetId)).run();
    const setSignups = (signupsEnabled: boolean) =>
      db.update(calendars).set({ signupsEnabled }).where(eq(calendars.id, team.calendarId)).run();

    setArchived(new Date());
    expect(await autoExtendRotation(rotation.id, at("2026-11-10"))).toEqual({ kind: "failed", error: "presetArchived" });
    expect(planEnd(db, rotation.id)).toBe("2026-11-28");
    expect(statusOf(rotation.id)).toMatchObject({ checkedOn: "2026-11-10", error: "presetArchived", extendedTo: null });
    expect(mailsOf(rotation.id)).toEqual([{ kind: "auto_extend_failed", errorCode: "presetArchived", year: null, status: "pending" }]);

    await autoExtendRotation(rotation.id, at("2026-11-11"));
    expect(mailsOf(rotation.id)).toHaveLength(1); // same error, no second mail

    setArchived(null);
    setSignups(false);
    expect(await autoExtendRotation(rotation.id, at("2026-11-12"))).toEqual({ kind: "failed", error: "signupsDisabled" });
    expect(mailsOf(rotation.id).map((m) => m.errorCode)).toEqual(["presetArchived", "signupsDisabled"]);

    setSignups(true);
    expect((await autoExtendRotation(rotation.id, at("2026-11-13"))).kind).toBe("extended");
    expect(statusOf(rotation.id)?.error).toBeNull();

    setSignups(false);
    expect(await autoExtendRotation(rotation.id, at("2026-12-01"))).toEqual({ kind: "failed", error: "signupsDisabled" });
    expect(mailsOf(rotation.id)).toHaveLength(3); // a new error after a success mails again
  });

  it("names a calendar without owner and a rotation without Teilnehmer; nobody to mail without an owner", async () => {
    configureMail();
    const orphan = await seedGenerated();
    enableAutoExtend(orphan.rotation.id);
    db.update(calendars).set({ ownerId: null }).where(eq(calendars.id, orphan.team.calendarId)).run();
    expect(await autoExtendRotation(orphan.rotation.id, at("2026-11-10"))).toEqual({ kind: "failed", error: "noOwner" });
    expect(mailsOf(orphan.rotation.id)).toEqual([]);

    const empty = await seedGenerated();
    enableAutoExtend(empty.rotation.id);
    db.delete(rotationMembers).where(eq(rotationMembers.rotationId, empty.rotation.id)).run();
    expect(await autoExtendRotation(empty.rotation.id, at("2026-11-10"))).toEqual({ kind: "failed", error: "noMembers" });
    expect(mailsOf(empty.rotation.id)).toHaveLength(1);
  });

  it("fails with noPlan without a plan end; without mail setup only the status shows it", async () => {
    const team = seedTeam({ members: 4 });
    const rotation = createRotation(rotationInputFor(team, team.memberIds), team.ownerId, at("2026-10-21"));
    enableAutoExtend(rotation.id);
    expect(await autoExtendRotation(rotation.id, at("2026-11-10"))).toEqual({ kind: "failed", error: "noPlan" });
    expect(statusOf(rotation.id)?.error).toBe("noPlan");
    expect(mailsOf(rotation.id)).toEqual([]);
  });

  it("still extends with plan warnings and keeps them for the card", async () => {
    const { team, rotation } = await seedGenerated();
    enableAutoExtend(rotation.id, 1);
    db.update(user).set({ banned: true, banExpires: null }).where(eq(user.id, team.memberIds[0])).run();
    expect((await autoExtendRotation(rotation.id, at("2026-11-10"))).kind).toBe("extended");
    expect(statusOf(rotation.id)).toMatchObject({ bannedMembers: [{ userId: team.memberIds[0], until: null }], warnings: [] });
  });

  it("extends despite a year without Feiertage, hints at it and mails once per year", async () => {
    configureMail();
    const { rotation } = await seedGenerated({ holidays: [{ date: "2026-12-08", title: "Mariä Empfängnis" }] });
    enableAutoExtend(rotation.id, 1);

    expect(await autoExtendRotation(rotation.id, at("2026-12-01"))).toMatchObject({ kind: "extended", from: "2026-12-01", to: "2027-01-31" });
    expect(statusOf(rotation.id)?.holidayGapYears).toEqual([2027]);
    expect(mailsOf(rotation.id)).toEqual([{ kind: "auto_extend_holidays_missing", errorCode: null, year: 2027, status: "pending" }]);

    expect(await autoExtendRotation(rotation.id, at("2027-01-05"))).toMatchObject({ kind: "extended", from: "2027-02-01", to: "2027-02-28" });
    expect(statusOf(rotation.id)?.holidayGapYears).toEqual([2027]);
    expect(mailsOf(rotation.id)).toHaveLength(1);
  });
});

describe("autoExtendDue", () => {
  it("checks every switched-on rotation once a day", async () => {
    db.update(rotations).set({ autoExtendEnabled: false }).run(); // rotations of earlier tests in this file
    const a = await seedGenerated();
    const b = await seedGenerated();
    const off = await seedGenerated();
    enableAutoExtend(a.rotation.id);
    enableAutoExtend(b.rotation.id);

    expect(await autoExtendDue(at("2026-11-10"))).toBe(2);
    expect(await autoExtendDue(at("2026-11-10", 15))).toBe(0);
    expect(statusOf(off.rotation.id)).toBeUndefined();
    expect(planEnd(db, a.rotation.id)).toBe("2026-12-26");
  });
});

describe("autoExtendInfo", () => {
  it("reports switch, lead, plan end, target and an empty status before the first run", async () => {
    const { rotation } = await seedGenerated();
    enableAutoExtend(rotation.id, 3);
    expect(autoExtendInfo(getRotation(rotation.id)!, at("2026-11-10"))).toEqual({
      enabled: true,
      months: 3,
      planEnd: "2026-11-28",
      target: "2027-02-28",
      status: { checkedOn: null, extendedOn: null, extendedTo: null, error: null, warnings: [], bannedMembers: [], holidayGapYears: [] },
    });
  });
});
