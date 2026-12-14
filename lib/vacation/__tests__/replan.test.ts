// [fork] Urlaub: permissions and the preview of an action (SPEC 12.43 points 3, 7; SPEC 12.56).
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { vacations } from "@/lib/vacation/schema";
import { isManagerOf, canRequestVacation, managedUserIds } from "@/lib/vacation/permissions";
import { previewAction } from "@/lib/vacation/replan";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { createUser } from "@/tests/helpers/seed";

describe("permissions", () => {
  it("knows Teilnehmer and their Verwaltung", async () => {
    const s = await seedDuties();
    expect(canRequestVacation(s.m1)).toBe(true);
    expect(canRequestVacation(createUser("Fremd"))).toBe(false);
    expect(await isManagerOf(s.team.ownerId, s.m1)).toBe(true);
    expect(await isManagerOf(s.m2, s.m1)).toBe(false);
    expect((await managedUserIds(s.team.ownerId)).has(s.m1)).toBe(true);
  });
});

describe("previewAction", () => {
  const SATURDAYS = ["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"];

  it("shows the overlap and a suggestion, without writing", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const preview = await previewAction({ kind: "enter", userId: s.m0, startDate: own, endDate: own, startTime: null, endTime: null }, now);
    expect(preview.overlaps.map((o) => o.date)).toEqual([own]);
    expect(preview.overlaps[0].suggestion).not.toBeNull();
    expect(preview.assignments).toEqual([{ shiftId: s.duty(own), ...preview.overlaps[0].suggestion! }]);
    expect(s.holders(s.duty(own))).toContain(s.m0);
    expect(db.select().from(vacations).where(eq(vacations.userId, s.m0)).all()).toEqual([]);
  });

  it("changes nothing for a vacation on which the person holds no duty", async () => {
    const s = await seedDuties();
    const free = SATURDAYS.find((d) => !s.holders(s.duty(d)).includes(s.m0))!;
    const preview = await previewAction({ kind: "enter", userId: s.m0, startDate: free, endDate: free, startTime: null, endTime: null }, now);
    expect(preview.overlaps).toEqual([]);
    expect(preview.assignments).toEqual([]);
    expect(preview.sentAffected).toEqual([]);
  });
});
