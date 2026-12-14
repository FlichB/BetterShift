// [fork] SPEC 12.56: duties of the person inside a vacation.
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { overlapsOf } from "@/lib/vacation/overlap";
import { seedDuties } from "@/lib/swap/__tests__/fixtures";

const SATURDAYS = ["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"];

describe("overlapsOf", () => {
  it("lists the person's own duties in the range only", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.filter((d) => s.holders(s.duty(d)).includes(s.m0));
    const found = overlapsOf(db, s.m0, { from: "2026-11-01", to: "2026-12-31" }, "2026-10-22");
    expect(found.map((o) => o.date)).toEqual(own);
    expect(found[0]).toMatchObject({ rotationId: s.rotation.id, rotationName: "Samstagsdienst", shiftId: s.duty(own[0]) });
  });

  it("ignores days without an own duty and duties up to today", async () => {
    const s = await seedDuties();
    const free = SATURDAYS.find((d) => !s.holders(s.duty(d)).includes(s.m0))!;
    expect(overlapsOf(db, s.m0, { from: free, to: free }, "2026-10-22")).toEqual([]);
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    expect(overlapsOf(db, s.m0, { from: own, to: own }, own)).toEqual([]);
  });
});
