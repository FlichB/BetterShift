// [fork] SPEC 12.56: vacation actions never regenerate; overlaps go through Ersatz + Rücktausch or a Diensttausch request.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { outlookEvents } from "@/lib/outlook/schema";
import { placeKey } from "@/lib/outlook/desired";
import { VacationServiceError } from "@/lib/vacation/errors";
import { previewAction } from "@/lib/vacation/replan";
import { vacations } from "@/lib/vacation/schema";
import { approveVacation, enterVacation, requestSwap, requestVacation } from "@/lib/vacation/service";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";

const SATURDAYS = ["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"];
const range = (d: string) => ({ startDate: d, endDate: d, startTime: null, endTime: null, note: null });

describe("vacation without an own duty", () => {
  it("changes no duty on approval", async () => {
    const s = await seedDuties();
    const free = SATURDAYS.find((d) => !s.holders(s.duty(d)).includes(s.m0))!;
    const before = SATURDAYS.map((d) => s.holders(s.duty(d)));
    const v = await requestVacation(s.m0, range(free), now);
    expect((await previewAction({ kind: "approve", vacationId: v.id }, now)).overlaps).toEqual([]);
    await approveVacation(v.id, s.team.ownerId, now);
    expect(SATURDAYS.map((d) => s.holders(s.duty(d)))).toEqual(before);
  });
});

describe("vacation over an own duty", () => {
  it("refuses approval without assignments", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const v = await requestVacation(s.m0, range(own), now);
    await expect(approveVacation(v.id, s.team.ownerId, now)).rejects.toMatchObject({ code: "assignmentMissing" });
  });

  it("approves with the suggested Ersatz and Rücktausch and moves only those two Plätze", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const v = await requestVacation(s.m0, range(own), now);
    const preview = await previewAction({ kind: "approve", vacationId: v.id }, now);
    const [a] = preview.assignments;
    const before = new Map(SATURDAYS.map((d) => [s.duty(d), s.holders(s.duty(d))]));
    await approveVacation(v.id, s.team.ownerId, now, { assignments: preview.assignments, confirmSent: false });
    for (const [shiftId, holders] of before) {
      if (shiftId === a.shiftId || shiftId === a.counterShiftId) continue;
      expect(s.holders(shiftId)).toEqual(holders);
    }
    expect(s.holders(a.shiftId)).toContain(a.substituteId);
    expect(s.holders(a.counterShiftId)).toContain(s.m0);
  });

  it("asks for confirmation when an already sent event changes", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const v = await requestVacation(s.m0, range(own), now);
    const { assignments } = await previewAction({ kind: "approve", vacationId: v.id }, now);
    const [a] = assignments;
    db.insert(outlookEvents).values({ eventKey: placeKey(a.counterShiftId, a.substituteId), shiftId: a.counterShiftId, userId: a.substituteId, eventId: "dry-x", state: "active", startsAt: new Date() }).run();
    const preview = await previewAction({ kind: "approve", vacationId: v.id }, now, assignments);
    expect(preview.sentAffected.map((p) => p.userId)).toEqual([a.substituteId]);
    const error = await approveVacation(v.id, s.team.ownerId, now, { assignments, confirmSent: false }).catch((e) => e);
    expect(error).toBeInstanceOf(VacationServiceError);
    expect(error.code).toBe("sentAffected");
    await approveVacation(v.id, s.team.ownerId, now, { assignments, confirmSent: true });
    expect(db.select().from(vacations).where(eq(vacations.id, v.id)).get()!.status).toBe("approved");
  });

  it("enters a vacation over a duty only with assignments", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    await expect(enterVacation(s.m0, range(own), s.team.ownerId, now)).rejects.toMatchObject({ code: "assignmentMissing" });
  });
});

describe("Diensttausch anfordern", () => {
  it("marks the request and keeps it pending; refuses without overlap", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const v = await requestVacation(s.m0, range(own), now);
    const updated = requestSwap(v.id, s.team.ownerId, now);
    expect(updated.status).toBe("pending");
    expect(updated.swapRequestedBy).toBe(s.team.ownerId);
    const free = SATURDAYS.find((d) => !s.holders(s.duty(d)).includes(s.m0))!;
    const w = await requestVacation(s.m0, range(free), now);
    expect(() => requestSwap(w.id, s.team.ownerId, now)).toThrow("noOverlap");
  });
});
