// [fork] SPEC 12.57: staff-facing payloads never mention the experience rule.
import { describe, expect, it } from "vitest";
import { calendarState, createOffer, listBoard, listDuties } from "@/lib/swap/service";
import { markExperienced, now, seedDuties } from "@/lib/swap/__tests__/fixtures";

describe("experience stays internal", () => {
  it("is not in the swap board, the duty list or the calendar state", async () => {
    const s = await seedDuties();
    markExperienced(s, [s.m0]);
    createOffer(
      { shiftId: s.duty("2026-11-07"), type: "exchange", targetUserId: null, requestedShiftId: null, note: "Urlaub" },
      s.m0,
      now
    );
    const cal = s.team.calendarId;
    const payloads = [
      calendarState(cal, now),
      listDuties(cal, s.m1, now),
      listBoard(s.m1, [cal], now, false),
      listBoard(s.m0, [cal], now, false),
    ];
    for (const p of payloads) expect(JSON.stringify(p)).not.toMatch(/experienced/i);
  });
});
