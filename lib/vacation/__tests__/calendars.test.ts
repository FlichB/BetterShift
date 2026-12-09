// [fork] Urlaubskalender (SPEC 12.45).
import { describe, expect, it } from "vitest";
import { calendarHasRotation, isVacationCalendar, setVacationCalendar, vacationCalendarIds, vacationMemberIds } from "@/lib/vacation/calendars";
import { seedDuties } from "@/lib/swap/__tests__/fixtures";
import { createUser, seedTeam, shareCalendar } from "@/tests/helpers/seed";

describe("vacation calendars", () => {
  it("is off by default and follows the switch", () => {
    const { calendarId, memberIds } = seedTeam({ members: 1 });
    expect(isVacationCalendar(calendarId)).toBe(false);
    expect(vacationCalendarIds(memberIds[0])).toEqual([]);
    expect(vacationMemberIds(calendarId)).toEqual([]);
    setVacationCalendar(calendarId, true);
    expect(isVacationCalendar(calendarId)).toBe(true);
    setVacationCalendar(calendarId, false);
    expect(isVacationCalendar(calendarId)).toBe(false);
  });

  it("counts owner and shares of a switched-on calendar", () => {
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 2 });
    setVacationCalendar(calendarId, true);
    expect(vacationCalendarIds(memberIds[0])).toEqual([calendarId]);
    expect(vacationCalendarIds(ownerId)).toEqual([calendarId]);
    expect(new Set(vacationMemberIds(calendarId))).toEqual(new Set([ownerId, ...memberIds]));
    expect(vacationCalendarIds(createUser("Fremd"))).toEqual([]);
  });

  it("treats a calendar with a rotation as a vacation calendar without the switch", async () => {
    const s = await seedDuties();
    expect(calendarHasRotation(s.team.calendarId)).toBe(true);
    expect(isVacationCalendar(s.team.calendarId)).toBe(true);
    setVacationCalendar(s.team.calendarId, false);
    expect(isVacationCalendar(s.team.calendarId)).toBe(true);
    const roland = createUser("Roland");
    shareCalendar(s.team.calendarId, roland, "read", s.team.ownerId);
    expect(vacationMemberIds(s.team.calendarId)).toContain(roland);
  });

  it("does not count an unknown calendar", () => {
    expect(isVacationCalendar(crypto.randomUUID())).toBe(false);
    expect(vacationMemberIds(crypto.randomUUID())).toEqual([]);
  });
});
