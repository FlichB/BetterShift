// [fork] Abwesenheit mit Uhrzeit (SPEC 12.46): information only, no effect on planning.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { dayOffEntries, vacationIndexEntries } from "@/lib/rotation/places";
import { absenceTitle } from "@/lib/vacation/title";
import { isOnVacation, vacationDateSet } from "@/lib/vacation/dates";
import { previewAction } from "@/lib/vacation/replan";
import { vacationOutbox } from "@/lib/vacation/schema";
import { approveVacation, cancelVacation, changeVacation, enterVacation, requestVacation } from "@/lib/vacation/service";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
beforeEach(() => {
  db.delete(vacationOutbox).run();
});

// Duty 11-14 is held by m2 and m3 (see fixtures).
const timed = { startDate: "2026-11-14", endDate: "2026-11-14", startTime: "08:00", endTime: "10:00", note: null };

describe("timed absences", () => {
  it("leaves duties alone and does not count as a vacation day", async () => {
    const s = await seedDuties();
    const shiftId = s.duty("2026-11-14");
    const before = s.holders(shiftId);
    const v = await requestVacation(s.m2, timed, now);
    expect(v).toMatchObject({ startTime: "08:00", endTime: "10:00", status: "pending" });
    expect((await previewAction({ kind: "approve", vacationId: v.id }, now)).overlaps).toEqual([]);
    await approveVacation(v.id, s.team.ownerId, now);
    expect(s.holders(shiftId)).toEqual(before);
    expect(isOnVacation(db, s.m2, "2026-11-14")).toBe(false);
    expect(vacationDateSet(db, s.m2, "2026-11-01").has("2026-11-14")).toBe(false);
  });

  it("allows two timed absences on one day that do not overlap, refuses overlapping ones", async () => {
    const s = await seedDuties();
    await enterVacation(s.m4, timed, s.team.ownerId, now);
    await enterVacation(s.m4, { ...timed, startTime: "14:00", endTime: "16:00" }, s.team.ownerId, now);
    await expect(enterVacation(s.m4, { ...timed, startTime: "09:00", endTime: "15:00" }, s.team.ownerId, now)).rejects.toMatchObject({ code: "overlap" });
    await expect(enterVacation(s.m4, { ...timed, startTime: null, endTime: null }, s.team.ownerId, now)).rejects.toMatchObject({ code: "overlap" });
  });

  // [fork] SPEC 12.56: the overlapped duty goes to an Ersatz instead of a regeneration.
  it("needs an Ersatz when a timed absence becomes a whole day", async () => {
    const s = await seedDuties();
    const shiftId = s.duty("2026-11-14");
    const v = await enterVacation(s.m3, timed, s.team.ownerId, now);
    expect(s.holders(shiftId)).toContain(s.m3);
    const whole = { startDate: "2026-11-14", endDate: "2026-11-14", startTime: null, endTime: null };
    await expect(changeVacation(v.id, whole, s.team.ownerId, now)).rejects.toMatchObject({ code: "assignmentMissing" });
    const { assignments } = await previewAction({ kind: "change", vacationId: v.id, ...whole }, now);
    await changeVacation(v.id, whole, s.team.ownerId, now, { assignments, confirmSent: false });
    expect(s.holders(shiftId)).not.toContain(s.m3);
  });

  it("keeps the Ersatz when a whole day becomes a timed absence", async () => {
    const s = await seedDuties();
    const shiftId = s.duty("2026-11-14");
    expect(s.holders(shiftId)).toContain(s.m3);
    const whole = { startDate: "2026-11-14", endDate: "2026-11-14", startTime: null, endTime: null };
    const { assignments } = await previewAction({ kind: "enter", userId: s.m3, ...whole }, now);
    const v = await enterVacation(s.m3, { ...whole, note: null }, s.team.ownerId, now, { assignments, confirmSent: false });
    const withErsatz = s.holders(shiftId);
    expect(withErsatz).not.toContain(s.m3);
    // No regeneration gives the duty back; a timed absence needs no assignment.
    await changeVacation(v.id, { startDate: "2026-11-14", endDate: "2026-11-14", startTime: "08:00", endTime: "10:00" }, s.team.ownerId, now);
    expect(s.holders(shiftId)).toEqual(withErsatz);
  });

  it("cancelling a timed absence changes no duty", async () => {
    const s = await seedDuties();
    const shiftId = s.duty("2026-11-14");
    const v = await enterVacation(s.m3, timed, s.team.ownerId, now);
    const before = s.holders(shiftId);
    await cancelVacation(v.id, s.team.ownerId, now);
    expect(s.holders(shiftId)).toEqual(before);
  });
});

describe("display", () => {
  it("titles and places a timed absence with its times", () => {
    expect(absenceTitle({ name: "Mia Muster", email: null })).toBe("Mia abwesend");
    const index = vacationIndexEntries(
      [{ id: "v1", startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00", name: "Mia", email: null }],
      "cal",
      (name, timed) => (timed ? `${name} abwesend` : `${name} Urlaub`)
    );
    const [entry] = dayOffEntries("2027-01-13", null, { templates: new Map(), dayOffs: index });
    expect(entry).toMatchObject({ title: "Mia abwesend", isAllDay: false, startTime: "08:00", endTime: "10:00" });
  });
});
