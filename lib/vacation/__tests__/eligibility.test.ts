// [fork] Urlaub für alle Teamkalender (SPEC 12.45).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resolveVacationRecipients } from "@/lib/vacation/recipients";
import { canRequestVacation, isManagerOf, managedUserIds } from "@/lib/vacation/permissions";
import { setVacationCalendar } from "@/lib/vacation/calendars";
import { outlookEvents } from "@/lib/outlook/schema";
import { vacationOutbox, vacations } from "@/lib/vacation/schema";
import { calendarState } from "@/lib/swap/service";
import { approveVacation, listBoard, requestVacation } from "@/lib/vacation/service";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { createUser, seedTeam, shareCalendar } from "@/tests/helpers/seed";
import { calendars } from "@/lib/db/schema";
import { seedPermissionBundles } from "@/lib/auth/permissions";
import { defaultBundleDefinitionsForNewCalendar } from "@/lib/permission-bundles";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

beforeEach(() => {
  db.delete(vacationOutbox).run();
});

const range = { startDate: "2026-12-01", endDate: "2026-12-03", startTime: null, endTime: null, note: null };

describe("vacation without a rotation", () => {
  it("lets a share member of a vacation calendar request, and the calendar owner approve", async () => {
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 1 });
    const [m] = memberIds;
    expect(canRequestVacation(m)).toBe(false);
    await expect(requestVacation(m, range, now)).rejects.toMatchObject({ code: "notEligible" });

    setVacationCalendar(calendarId, true);
    expect(canRequestVacation(m)).toBe(true);
    const v = await requestVacation(m, range, now);
    expect(await isManagerOf(ownerId, m)).toBe(true);
    expect(await isManagerOf(m, ownerId)).toBe(false);
    expect((await managedUserIds(ownerId)).has(m)).toBe(true);
    const approved = await approveVacation(v.id, ownerId, now);
    expect(approved.status).toBe("approved");
  });

  it("sends requests to the calendar's managers", async () => {
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 1 });
    setVacationCalendar(calendarId, true);
    const v = await requestVacation(memberIds[0], range, now);
    const to = await resolveVacationRecipients("vacation_requested", v, memberIds[0]);
    expect(to.map((r) => r.id)).toEqual([ownerId]);
  });

  it("shows the board to requester and manager", async () => {
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 1 });
    setVacationCalendar(calendarId, true);
    await requestVacation(memberIds[0], range, now);
    const mine = await listBoard(memberIds[0], 2026, now);
    expect(mine.canRequest).toBe(true);
    expect(mine.isManager).toBe(false);
    const manager = await listBoard(ownerId, 2026, now);
    expect(manager.isManager).toBe(true);
    expect(manager.people.map((p) => p.id)).toContain(memberIds[0]);
    expect(manager.requests).toHaveLength(1);
  });

  it("gives nothing to someone outside every vacation calendar", async () => {
    const stranger = createUser("Fremd");
    const board = await listBoard(stranger, 2026, now);
    expect(board).toMatchObject({ canRequest: false, isManager: false });
  });
});

describe("team calendar", () => {
  it("shows an approved vacation in every vacation calendar of the person, not elsewhere", () => {
    const a = seedTeam({ members: 1 });
    const b = seedTeam({ members: 0 });
    const m = a.memberIds[0];
    setVacationCalendar(a.calendarId, true);
    db.insert(vacations).values({ userId: m, startDate: "2026-12-01", endDate: "2026-12-03", status: "approved", requestedBy: m }).run();
    expect(calendarState(a.calendarId, now).vacations.map((v) => v.userId)).toEqual([m]);
    expect(calendarState(b.calendarId, now).vacations).toEqual([]);
    setVacationCalendar(a.calendarId, false);
    expect(calendarState(a.calendarId, now).vacations).toEqual([]);
  });
});

describe("outlook issues", () => {
  it("reports failing vacation events of managed people to the manager only", async () => {
    vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
    vi.stubEnv("OUTLOOK_DRY_RUN", "true");
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 1 });
    setVacationCalendar(calendarId, true);
    const m = memberIds[0];
    const [v] = db.insert(vacations).values({ userId: m, startDate: "2026-12-01", endDate: "2026-12-03", status: "approved", requestedBy: m }).returning().all();
    db.insert(outlookEvents).values({ eventKey: `vacation:${v.id}`, shiftId: v.id, userId: m, rotationId: null, state: "active", startsAt: new Date(2026, 11, 3), lastError: "ErrorInvalidRecipients" }).run();
    expect((await listBoard(ownerId, 2026, now)).outlookIssues).toEqual({ failed: 1, message: "ErrorInvalidRecipients" });
    expect((await listBoard(m, 2026, now)).outlookIssues).toBeNull();
    vi.unstubAllEnvs();
  });
});

describe("Verwaltung nur über Rotationskalender", () => {
  /** A calendar of the user's own with the Urlaub switch on. */
  function ownVacationCalendar(userId: string): string {
    const id = crypto.randomUUID();
    db.insert(calendars).values({ id, name: "Privat", color: "#10b981", ownerId: userId }).run();
    seedPermissionBundles(id, defaultBundleDefinitionsForNewCalendar());
    setVacationCalendar(id, true);
    return id;
  }

  it("(a) a calendar of one's own does not make a rotation member their own Verwaltung", async () => {
    const s = await seedDuties();
    ownVacationCalendar(s.m1);
    expect(await isManagerOf(s.m1, s.m1)).toBe(false);
    expect((await managedUserIds(s.m1)).has(s.m1)).toBe(false);
  });

  it("(b) sharing a calendar of one's own does not make anyone the Verwaltung of a rotation member", async () => {
    const s = await seedDuties();
    const a = createUser("Kollege");
    const c = ownVacationCalendar(a);
    shareCalendar(c, s.m1, "read", a);
    expect(await isManagerOf(a, s.m1)).toBe(false);
    expect((await managedUserIds(a)).has(s.m1)).toBe(false);
  });

  it("(c) the owner of the rotation calendar stays the Verwaltung", async () => {
    const s = await seedDuties();
    const a = createUser("Kollege");
    shareCalendar(ownVacationCalendar(a), s.m1, "read", a);
    expect(await isManagerOf(s.team.ownerId, s.m1)).toBe(true);
    expect((await managedUserIds(s.team.ownerId)).has(s.m1)).toBe(true);
  });

  it("(d) a person without a rotation is managed through their Urlaubskalender", async () => {
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 1 });
    setVacationCalendar(calendarId, true);
    expect(await isManagerOf(ownerId, memberIds[0])).toBe(true);
    expect((await managedUserIds(ownerId)).has(memberIds[0])).toBe(true);
  });

  it("(e) sends a rotation member's request to the rotation calendar's Verwaltung only", async () => {
    const s = await seedDuties();
    const a = createUser("Kollege");
    shareCalendar(ownVacationCalendar(a), s.m1, "read", a);
    const v = await requestVacation(s.m1, range, now);
    const to = (await resolveVacationRecipients("vacation_requested", v, s.m1)).map((r) => r.id);
    expect(to).toContain(s.team.ownerId);
    expect(to).not.toContain(a);
  });
});
