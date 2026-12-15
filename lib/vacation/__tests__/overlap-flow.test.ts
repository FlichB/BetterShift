// [fork] SPEC 12.56: vacation actions never regenerate; overlaps go through Ersatz + Rücktausch or a Diensttausch request.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { outlookEvents } from "@/lib/outlook/schema";
import { placeKey } from "@/lib/outlook/desired";
import { VacationServiceError } from "@/lib/vacation/errors";
import { previewAction } from "@/lib/vacation/replan";
import { vacations } from "@/lib/vacation/schema";
import { approveVacation, enterVacation, listBoard, requestSwap, requestVacation } from "@/lib/vacation/service";
import type { SentAffected } from "@/lib/vacation/types";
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

  it("offers the request again once the resolution was mailed (F7)", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const v = await requestVacation(s.m0, range(own), now);
    requestSwap(v.id, s.team.ownerId, now);
    const flag = async () => (await listBoard(s.team.ownerId, 2026, now)).requests.find((r) => r.id === v.id)!.swapRequested;
    expect(await flag()).toBe(true);
    db.update(vacations).set({ swapResolvedNotifiedAt: now }).where(eq(vacations.id, v.id)).run();
    expect(await flag()).toBe(false);
    requestSwap(v.id, s.team.ownerId, now);
    expect(await flag()).toBe(true);
  });
});

// [fork] Final review of SPEC 12.56.
describe("vacation over two own duties (F1)", () => {
  // m0 holds 2026-11-07 and 2026-12-12.
  const span = { startDate: "2026-11-07", endDate: "2026-12-12", startTime: null, endTime: null, note: null };

  it("suggests distinct Ersatz/Rücktausch pairs that approve and move exactly four Plätze", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m0, span, now);
    const preview = await previewAction({ kind: "approve", vacationId: v.id }, now);
    expect(preview.overlaps.map((o) => o.date)).toEqual(["2026-11-07", "2026-12-12"]);
    expect(preview.assignments).toHaveLength(2);
    expect(preview.invalid).toBe(false);
    const [a, b] = preview.assignments;
    expect(a.counterShiftId).not.toBe(b.counterShiftId);
    const dateOf = (shiftId: string) => SATURDAYS.find((d) => s.duty(d) === shiftId);
    expect(dateOf(a.counterShiftId)).not.toBe(dateOf(b.counterShiftId));
    const before = new Map(SATURDAYS.map((d) => [s.duty(d), s.holders(s.duty(d))]));
    await approveVacation(v.id, s.team.ownerId, now, { assignments: preview.assignments, confirmSent: false });
    const moved = [...before].filter(([shiftId, holders]) => JSON.stringify(s.holders(shiftId)) !== JSON.stringify(holders));
    expect(moved).toHaveLength(4);
    expect(s.holders(s.duty("2026-11-07"))).not.toContain(s.m0);
    expect(s.holders(s.duty("2026-12-12"))).not.toContain(s.m0);
  });

  it("refuses the same Rücktausch twice in a decision and marks such a preview invalid", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m0, span, now);
    const { overlaps } = await previewAction({ kind: "approve", vacationId: v.id }, now);
    const [first, second] = overlaps;
    // One Ersatz who could take either duty with the same Rücktausch.
    const shared = first.options
      .flatMap((o) => o.counters.map((c) => ({ userId: o.userId, shiftId: c.shiftId })))
      .find((c) => second.options.some((o) => o.userId === c.userId && o.counters.some((k) => k.shiftId === c.shiftId)))!;
    expect(shared).toBeDefined();
    const duplicate = [
      { shiftId: first.shiftId, substituteId: shared.userId, counterShiftId: shared.shiftId },
      { shiftId: second.shiftId, substituteId: shared.userId, counterShiftId: shared.shiftId },
    ];
    expect((await previewAction({ kind: "approve", vacationId: v.id }, now, duplicate)).invalid).toBe(true);
    await expect(approveVacation(v.id, s.team.ownerId, now, { assignments: duplicate, confirmSent: true })).rejects.toMatchObject({ code: "assignmentInvalid" });
    expect(db.select().from(vacations).where(eq(vacations.id, v.id)).get()!.status).toBe("pending");
  });
});

describe("server-side check of the chosen assignments (F2)", () => {
  it("refuses a Rücktausch before the vacation", async () => {
    const s = await seedDuties();
    // m0 holds 2026-12-12 with m3; m1 holds 2026-12-05, a week before the vacation.
    const v = await requestVacation(s.m0, range("2026-12-12"), now);
    const assignments = [{ shiftId: s.duty("2026-12-12"), substituteId: s.m1, counterShiftId: s.duty("2026-12-05") }];
    await expect(approveVacation(v.id, s.team.ownerId, now, { assignments, confirmSent: true })).rejects.toMatchObject({ code: "assignmentInvalid" });
    expect(s.holders(s.duty("2026-12-12"))).toContain(s.m0);
  });

  it("refuses an Ersatz who is on vacation that day", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m0, range("2026-12-12"), now);
    db.insert(vacations).values({ userId: s.m4, startDate: "2026-12-12", endDate: "2026-12-12", status: "approved", requestedBy: s.m4 }).run();
    const preview = await previewAction({ kind: "approve", vacationId: v.id }, now);
    expect(preview.overlaps[0].options.map((o) => o.userId)).not.toContain(s.m4);
    // m4 holds 2026-12-26, a valid Rücktausch date.
    const assignments = [{ shiftId: s.duty("2026-12-12"), substituteId: s.m4, counterShiftId: s.duty("2026-12-26") }];
    await expect(approveVacation(v.id, s.team.ownerId, now, { assignments, confirmSent: true })).rejects.toMatchObject({ code: "assignmentInvalid" });
    expect(s.holders(s.duty("2026-12-12"))).toContain(s.m0);
  });
});

describe("audit list of changed sent events (F5)", () => {
  it("hands out who was affected when approved with confirmSent", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const v = await requestVacation(s.m0, range(own), now);
    const { assignments } = await previewAction({ kind: "approve", vacationId: v.id }, now);
    const [a] = assignments;
    db.insert(outlookEvents).values({ eventKey: placeKey(a.counterShiftId, a.substituteId), shiftId: a.counterShiftId, userId: a.substituteId, eventId: "dry-y", state: "active", startsAt: new Date() }).run();
    const outcome = { sentAffected: [] as SentAffected[] };
    await approveVacation(v.id, s.team.ownerId, now, { assignments, confirmSent: true }, outcome);
    expect(outcome.sentAffected.map((p) => p.userId)).toEqual([a.substituteId]);
  });
});
