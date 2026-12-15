// [fork] Urlaub workflow (SPEC 12.43 points 2–5, 10).
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { vacationChanges, vacationOutbox, vacations } from "@/lib/vacation/schema";
import {
  approveChange,
  approveVacation,
  cancelVacation,
  changeVacation,
  enterVacation,
  listBoard,
  rejectVacation,
  requestChange,
  requestVacation,
  withdrawVacation,
} from "@/lib/vacation/service";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { createRotation, runGeneration } from "@/lib/rotation/service";
import { rotations } from "@/lib/rotation/schema";
import { previewAction } from "@/lib/vacation/replan";
import type { Decision, VacationAction } from "@/lib/vacation/types";
import { setNames } from "@/lib/people/service";
import { createUser } from "@/tests/helpers/seed";

// No request scope in tests: the access resolver reads the token cookie.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

beforeEach(() => {
  vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
  vi.stubEnv("OUTLOOK_DRY_RUN", "true");
  db.delete(vacationOutbox).run();
});

/** [fork] SPEC 12.56: the Verwaltung takes the suggested Ersatz and Rücktausch for every overlapped duty. */
const suggested = async (action: VacationAction): Promise<Decision> => ({ assignments: (await previewAction(action, now)).assignments, confirmSent: false });

const kinds = () => db.select({ kind: vacationOutbox.kind }).from(vacationOutbox).all().map((r) => r.kind);

describe("requests", () => {
  it("requests, withdraws and rejects", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m1, { startDate: "2026-12-01", endDate: "2026-12-10", startTime: null, endTime: null, note: null }, now);
    expect(v.status).toBe("pending");
    expect(kinds()).toEqual(["vacation_requested"]);
    await expect(withdrawVacation(v.id, s.m2, now)).rejects.toMatchObject({ code: "forbidden" });
    expect((await withdrawVacation(v.id, s.m1, now)).status).toBe("withdrawn");

    const w = await requestVacation(s.m1, { startDate: "2026-12-01", endDate: "2026-12-10", startTime: null, endTime: null, note: null }, now);
    expect((await rejectVacation(w.id, s.team.ownerId, "Inventur", now)).decisionNote).toBe("Inventur");
    expect(kinds()).toContain("vacation_rejected");
  });

  it("refuses non-members, overlaps and begun days", async () => {
    const s = await seedDuties();
    await requestVacation(s.m1, { startDate: "2026-12-01", endDate: "2026-12-10", startTime: null, endTime: null, note: null }, now);
    await expect(requestVacation(s.m1, { startDate: "2026-12-10", endDate: "2026-12-12", startTime: null, endTime: null, note: null }, now)).rejects.toMatchObject({ code: "overlap" });
    await expect(requestVacation(s.m1, { startDate: "2026-10-22", endDate: "2026-10-23", startTime: null, endTime: null, note: null }, now)).rejects.toMatchObject({ code: "begun" });
    await expect(requestVacation(createUser("Fremd"), { startDate: "2026-12-01", endDate: "2026-12-02", startTime: null, endTime: null, note: null }, now)).rejects.toMatchObject({ code: "notEligible" });
  });
});

describe("approve and enter with Ersatz and Rücktausch (SPEC 12.56)", () => {
  it("approving takes the person off their duties", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m0, { startDate: "2026-11-05", endDate: "2026-11-09", startTime: null, endTime: null, note: null }, now);
    const approved = await approveVacation(v.id, s.team.ownerId, now, await suggested({ kind: "approve", vacationId: v.id }));
    expect(approved.status).toBe("approved");
    expect(s.holders(s.duty("2026-11-07"))).not.toContain(s.m0);
    expect(kinds()).toContain("vacation_approved");
  });

  it("entering, changing and cancelling keep the person off the vacation days", async () => {
    const s = await seedDuties();
    const first = { startDate: "2026-11-05", endDate: "2026-11-09", startTime: null, endTime: null };
    const v = await enterVacation(s.m0, { ...first, note: null }, s.team.ownerId, now, await suggested({ kind: "enter", userId: s.m0, ...first }));
    expect(v.status).toBe("approved");
    const next = { startDate: "2026-11-20", endDate: "2026-11-22", startTime: null, endTime: null };
    await changeVacation(v.id, next, s.team.ownerId, now, await suggested({ kind: "change", vacationId: v.id, ...next }));
    const holders1107 = s.holders(s.duty("2026-11-07"));
    expect(s.holders(s.duty("2026-11-21"))).not.toContain(s.m0);
    await cancelVacation(v.id, s.team.ownerId, now);
    expect(db.select().from(vacations).where(eq(vacations.id, v.id)).get()?.status).toBe("cancelled");
    expect(holders1107.length).toBe(2);
    expect(kinds()).toEqual(["vacation_entered", "vacation_changed", "vacation_cancelled"]);
  });
});

describe("change requests", () => {
  it("one open request, approved", async () => {
    const s = await seedDuties();
    const range = { startDate: "2026-11-12", endDate: "2026-11-16", startTime: null, endTime: null };
    const v = await enterVacation(s.m3, { ...range, note: null }, s.team.ownerId, now, await suggested({ kind: "enter", userId: s.m3, ...range }));
    const c = await requestChange(v.id, s.m3, { kind: "cancel", note: "doch nicht" }, now);
    await expect(requestChange(v.id, s.m3, { kind: "cancel", note: null }, now)).rejects.toMatchObject({ code: "changePending" });
    await approveChange(c.id, s.team.ownerId, now);
    expect(db.select().from(vacations).where(eq(vacations.id, v.id)).get()?.status).toBe("cancelled");
    expect(db.select().from(vacationChanges).where(eq(vacationChanges.id, c.id)).get()?.status).toBe("approved");
    expect(kinds()).toContain("vacation_change_requested");
    expect(kinds()).toContain("vacation_cancelled"); // an approved cancel request mails as a cancellation
  });
});

describe("listBoard", () => {
  it("shows own vacations to the person and requests to the Verwaltung", async () => {
    const s = await seedDuties();
    await requestVacation(s.m1, { startDate: "2026-12-01", endDate: "2026-12-03", startTime: null, endTime: null, note: "Familie" }, now);
    const mine = await listBoard(s.m1, 2026, now);
    expect(mine.mine).toHaveLength(1);
    expect(mine.isManager).toBe(false);
    expect(mine.requests).toEqual([]);
    const boss = await listBoard(s.team.ownerId, 2026, now);
    expect(boss.isManager).toBe(true);
    expect(boss.requests.map((r) => r.user.id)).toEqual([s.m1]);
    expect(boss.people.map((p) => p.id)).toContain(s.m1);
  });
});

describe("listBoard people (SPEC 12.49)", () => {
  it("carries the nickname on the vacation user and on the managed people, sorted by first name", async () => {
    const s = await seedDuties();
    setNames(s.m1, { firstName: "Zacharias", lastName: "Aaber", nickname: "Zac" });
    setNames(s.m2, { firstName: "Anna", lastName: "Zeller", nickname: null });
    await requestVacation(s.m1, { startDate: "2026-12-01", endDate: "2026-12-03", startTime: null, endTime: null, note: null }, now);
    const boss = await listBoard(s.team.ownerId, 2026, now);
    expect(boss.requests[0].user).toEqual({ id: s.m1, name: "Zacharias Aaber", nickname: "Zac" });
    const ids = boss.people.map((p) => p.id);
    expect(ids.indexOf(s.m2)).toBeLessThan(ids.indexOf(s.m1));
    expect(boss.people.find((p) => p.id === s.m1)).toEqual({ id: s.m1, name: "Zacharias Aaber", nickname: "Zac" });
    expect(boss.people.find((p) => p.id === s.m2)?.nickname).toBeNull();
  });
});

describe("write-time guards", () => {
  it("lets exactly one of two concurrent approvals through", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m0, { startDate: "2026-11-05", endDate: "2026-11-09", startTime: null, endTime: null, note: null }, now);
    const decision = await suggested({ kind: "approve", vacationId: v.id });
    const results = await Promise.allSettled([approveVacation(v.id, s.team.ownerId, now, decision), approveVacation(v.id, s.team.ownerId, now, decision)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ code: "wrongStatus" });
    expect(kinds().filter((k) => k === "vacation_approved")).toHaveLength(1);
  });

  it("refuses to approve a withdrawn request", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m1, { startDate: "2026-12-01", endDate: "2026-12-03", startTime: null, endTime: null, note: null }, now);
    db.update(vacations).set({ status: "withdrawn" }).where(eq(vacations.id, v.id)).run();
    await expect(approveVacation(v.id, s.team.ownerId, now)).rejects.toMatchObject({ code: "wrongStatus" });
  });
});

// [fork] SPEC 12.56: no regeneration, so a rotation without a template no longer blocks a vacation (was final review I1).
describe("rotations that cannot be planned", () => {
  const second = async (s: Awaited<ReturnType<typeof seedDuties>>) => {
    const r = createRotation(
      {
        name: "Zweite",
        calendarId: s.team.calendarId,
        presetId: s.team.presetId,
        memberIds: [s.m1, s.m2],
        perShift: 1,
        period: "week",
        periodDays: null,
        startDate: "2026-11-02",
        startOffset: 0,
        weekdays: [5],
        skipDates: [],
        closedTitle: "Geschlossen",
        entryTitle: "{Nickname} Dienst",
        dayOffEnabled: false,
        dayOffTitle: "{Nickname} dienstfrei",
        dayOffTiming: "after",
        dayOffExcludedIds: [],
        yearlyFairness: false,
        minPresent: null,
        requireExperienced: false,
        experiencedIds: [],
        reinforcedDates: [],
        holidayCalendarId: null,
        holidayOpenDates: [],
      },
      s.team.ownerId
    );
    await runGeneration(r.id, "2026-11-02", "2026-12-27", s.team.ownerId, now);
    db.update(rotations).set({ presetId: null }).where(eq(rotations.id, r.id)).run(); // the preset was deleted
    return r;
  };

  it("enters a vacation although a rotation has no preset", async () => {
    const s = await seedDuties();
    await second(s);
    // A Tuesday: no duty of m1 in either rotation, but both rotations still reconcile their Dienstfreie.
    const v = await enterVacation(s.m1, { startDate: "2026-11-10", endDate: "2026-11-10", startTime: null, endTime: null, note: null }, s.team.ownerId, now);
    expect(v.status).toBe("approved");
  });
});

describe("change approval and approve-time guards (final review M4)", () => {
  it("approving a change request moves the dates and mails the approval", async () => {
    const s = await seedDuties();
    const range = { startDate: "2026-11-12", endDate: "2026-11-16", startTime: null, endTime: null };
    const v = await enterVacation(s.m3, { ...range, note: null }, s.team.ownerId, now, await suggested({ kind: "enter", userId: s.m3, ...range }));
    const ersatz = s.holders(s.duty("2026-11-14"));
    const c = await requestChange(v.id, s.m3, { kind: "change", startDate: "2026-12-10", endDate: "2026-12-14", note: null }, now);
    const approved = await approveChange(c.id, s.team.ownerId, now, await suggested({ kind: "approveChange", changeId: c.id }));
    expect(approved.status).toBe("approved");
    const row = db.select().from(vacations).where(eq(vacations.id, v.id)).get();
    expect(row).toMatchObject({ status: "approved", startDate: "2026-12-10", endDate: "2026-12-14" });
    expect(kinds()).toContain("vacation_change_approved");
    expect(s.holders(s.duty("2026-11-14"))).toEqual(ersatz); // SPEC 12.56: no regeneration, the Ersatz keeps the duty
    expect(s.holders(s.duty("2026-12-12"))).not.toContain(s.m3);
  });

  it("refuses to approve a request that overlaps a vacation approved meanwhile", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m1, { startDate: "2026-12-01", endDate: "2026-12-03", startTime: null, endTime: null, note: null }, now);
    // Approved meanwhile, e.g. entered by another Verwaltung in a second tab.
    db.insert(vacations).values({ userId: s.m1, startDate: "2026-12-03", endDate: "2026-12-05", status: "approved", requestedBy: s.team.ownerId }).run();
    await expect(approveVacation(v.id, s.team.ownerId, now)).rejects.toMatchObject({ code: "overlap" });
    expect(db.select().from(vacations).where(eq(vacations.id, v.id)).get()?.status).toBe("pending");
  });
});
