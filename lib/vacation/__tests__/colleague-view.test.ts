// [fork] SPEC 12.58
import { describe, expect, it } from "vitest";
import { colleagueView } from "@/lib/vacation/colleague";

describe("colleagueView", () => {
  it("fills the fields staff never get with empty values", () => {
    const v = colleagueView({
      id: "v1",
      user: { id: "u1", name: "Anna Muster", nickname: null },
      startDate: "2026-12-01",
      endDate: "2026-12-03",
      startTime: null,
      endTime: null,
      status: "pending",
    });
    expect(v).toEqual({
      id: "v1",
      user: { id: "u1", name: "Anna Muster", nickname: null },
      startDate: "2026-12-01",
      endDate: "2026-12-03",
      startTime: null,
      endTime: null,
      status: "pending",
      note: null,
      decisionNote: null,
      direct: false,
      pendingChange: null,
      overlaps: [],
      swapRequested: false,
    });
  });
});
