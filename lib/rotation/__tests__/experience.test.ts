// [fork] SPEC 12.57
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { activeExperienced, dutiesWithoutExperienced, experienceStatus, lacksExperienced } from "@/lib/rotation/experience";
import { markExperienced, seedDuties } from "@/lib/swap/__tests__/fixtures";

const TODAY = "2026-10-22";

describe("experience status", () => {
  it("is inactive without the switch or without anyone marked", async () => {
    const s = await seedDuties();
    expect(activeExperienced(db, s.rotation.id)).toBeNull();
    markExperienced(s, [], true);
    expect(activeExperienced(db, s.rotation.id)).toBeNull();
    markExperienced(s, [s.m0], false);
    expect(activeExperienced(db, s.rotation.id)).toBeNull();
    expect(dutiesWithoutExperienced(db, s.rotation.id, TODAY)).toEqual([]);
  });

  it("lists upcoming duties whose holders include nobody experienced", async () => {
    const s = await seedDuties();
    markExperienced(s, [s.m0]); // m0 holds 11-07 and 12-12
    expect([...activeExperienced(db, s.rotation.id)!]).toEqual([s.m0]);
    expect(dutiesWithoutExperienced(db, s.rotation.id, TODAY).map((d) => d.date)).toEqual([
      "2026-11-14",
      "2026-11-21",
      "2026-11-28",
      "2026-12-05",
      "2026-12-19",
      "2026-12-26",
    ]);
    expect(lacksExperienced(db, s.duty("2026-11-07"), TODAY)).toBe(false);
    expect(lacksExperienced(db, s.duty("2026-11-14"), TODAY)).toBe(true);
    // Begun days are not "upcoming".
    expect(lacksExperienced(db, s.duty("2026-11-14"), "2026-11-15")).toBe(false);
    expect(experienceStatus(db, s.rotation.id, "2026-12-13")).toEqual({
      required: true,
      marked: 1,
      duties: [
        { shiftId: s.duty("2026-12-19"), date: "2026-12-19", holderIds: expect.any(Array) },
        { shiftId: s.duty("2026-12-26"), date: "2026-12-26", holderIds: expect.any(Array) },
      ],
    });
  });
});
