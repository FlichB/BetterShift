// [fork] SPEC 12.58: the Urlaubskalender for staff.
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { setVacationCalendar } from "@/lib/vacation/calendars";
import { vacationChanges, vacations } from "@/lib/vacation/schema";
import { listBoard } from "@/lib/vacation/service";
import { now } from "@/lib/swap/__tests__/fixtures";
import { seedTeam } from "@/tests/helpers/seed";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

function vacation(userId: string, status: string, startDate = "2026-12-01", endDate = "2026-12-03", note: string | null = "privat") {
  const id = crypto.randomUUID();
  db.insert(vacations)
    .values({ id, userId, startDate, endDate, status: status as "approved", requestedBy: userId, note, decisionNote: status === "approved" ? "ok" : null })
    .run();
  return id;
}

describe("colleagues on the board (SPEC 12.58)", () => {
  it("shows approved and pending vacations of people sharing a vacation calendar, without private fields", async () => {
    const { calendarId, memberIds } = seedTeam({ members: 3 });
    setVacationCalendar(calendarId, true);
    const [me, a, b] = memberIds;
    const approved = vacation(a, "approved");
    const pending = vacation(b, "pending", "2026-12-10", "2026-12-11");
    vacation(b, "rejected", "2026-12-20", "2026-12-21");
    vacation(a, "withdrawn", "2026-11-02", "2026-11-03");
    db.insert(vacationChanges).values({ vacationId: approved, kind: "cancel", status: "pending", requestedBy: a }).run();

    const board = await listBoard(me, 2026, now);
    expect(board.isManager).toBe(false);
    expect(board.colleagues.map((c) => c.id).sort()).toEqual([approved, pending].sort());
    for (const c of board.colleagues) {
      expect(Object.keys(c).sort()).toEqual(["endDate", "endTime", "id", "startDate", "startTime", "status", "user"]);
    }
    expect(board.colleagues.find((c) => c.id === pending)).toMatchObject({ status: "pending", user: { id: b } });
    expect(board.calendarPeople.map((p) => p.id)).toEqual(expect.arrayContaining([me, a, b]));
    expect(board.team).toEqual([]);
    expect(board.people).toEqual([]);
  });

  it("leaves out people of vacation calendars the caller is not in, and the caller's own entries", async () => {
    const mine = seedTeam({ members: 1 });
    const other = seedTeam({ members: 1 });
    setVacationCalendar(mine.calendarId, true);
    setVacationCalendar(other.calendarId, true);
    const me = mine.memberIds[0];
    vacation(me, "approved");
    vacation(other.memberIds[0], "approved");

    const board = await listBoard(me, 2026, now);
    expect(board.colleagues).toEqual([]);
    expect(board.calendarPeople.map((p) => p.id).sort()).toEqual([me, mine.ownerId].sort());
    expect(board.mine).toHaveLength(1);
  });

  it("limits colleagues to the requested year", async () => {
    const { calendarId, memberIds } = seedTeam({ members: 2 });
    setVacationCalendar(calendarId, true);
    vacation(memberIds[1], "approved", "2027-02-01", "2027-02-02");
    expect((await listBoard(memberIds[0], 2026, now)).colleagues).toEqual([]);
    expect((await listBoard(memberIds[0], 2027, now)).colleagues).toHaveLength(1);
  });

  it("gives a manager colleagues they do not manage, but not the ones they manage", async () => {
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 1 });
    setVacationCalendar(calendarId, true);
    vacation(memberIds[0], "approved");
    const board = await listBoard(ownerId, 2026, now);
    expect(board.isManager).toBe(true);
    expect(board.team).toHaveLength(1);
    expect(board.colleagues).toEqual([]);
    expect(board.calendarPeople.map((p) => p.id)).toEqual(expect.arrayContaining([ownerId, memberIds[0]]));
  });

  it("has an empty calendar for someone without a vacation calendar", async () => {
    const { memberIds } = seedTeam({ members: 1 });
    const board = await listBoard(memberIds[0], 2026, now);
    expect(board.colleagues).toEqual([]);
    expect(board.calendarPeople).toEqual([]);
  });
});
