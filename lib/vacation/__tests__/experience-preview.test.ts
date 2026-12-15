// [fork] SPEC 12.57: the preview names duties the Ersatz/Rücktausch leave without an experienced person.
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { overlapsOf } from "@/lib/vacation/overlap";
import { previewAction } from "@/lib/vacation/replan";
import { overlapOptions, sentKeys } from "@/lib/vacation/substitute";
import { markExperienced, now, seedDuties } from "@/lib/swap/__tests__/fixtures";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

describe("previewAction noExperienced", () => {
  it("lists the overlapped duty when the chosen Ersatz is not experienced", async () => {
    const s = await seedDuties();
    const range = { from: "2026-11-07", to: "2026-11-07" };
    const [overlap] = overlapsOf(db, s.m0, range, "2026-10-22");
    const plain = overlapOptions(db, s.m0, overlap, range, sentKeys(db));
    const weak = plain.options.find((o) => o.counters.length > 0)!;
    const strong = plain.options.find((o) => o.userId !== weak.userId && o.counters.length > 0)!;
    markExperienced(s, [s.m0, strong.userId]);
    const action = { kind: "enter" as const, userId: s.m0, startDate: "2026-11-07", endDate: "2026-11-07", startTime: null, endTime: null };

    const withWeak = await previewAction(action, now, [{ shiftId: overlap.shiftId, substituteId: weak.userId, counterShiftId: weak.counters[0].shiftId }]);
    expect(withWeak.noExperienced).toContain("2026-11-07");

    const withStrong = await previewAction(action, now, [{ shiftId: overlap.shiftId, substituteId: strong.userId, counterShiftId: strong.counters[0].shiftId }]);
    expect(withStrong.noExperienced).not.toContain("2026-11-07");
  });

  it("is empty without the rule", async () => {
    const s = await seedDuties();
    const action = { kind: "enter" as const, userId: s.m0, startDate: "2026-11-07", endDate: "2026-11-07", startTime: null, endTime: null };
    expect((await previewAction(action, now)).noExperienced).toEqual([]);
  });
});
