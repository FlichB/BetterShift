// [fork] Urlaubskalender (SPEC 12.45).
import { describe, expect, it } from "vitest";
import { calendarHasRotation, decidingCalendarIds, isVacationCalendar, setVacationCalendar, vacationCalendarIds, vacationMemberIds } from "@/lib/vacation/calendars";
import { canRequestVacation } from "@/lib/vacation/permissions";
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

  it("lets only a switched-on calendar decide for someone in no rotation (SPEC 12.48)", async () => {
    const s = await seedDuties();
    const outsider = createUser("Neun");
    shareCalendar(s.team.calendarId, outsider, "read", s.team.ownerId);
    // A rotation makes the calendar a vacation calendar, but not a deciding one for non-members.
    expect(vacationCalendarIds(outsider)).toEqual([s.team.calendarId]);
    expect(decidingCalendarIds(outsider)).toEqual([]);
    expect(canRequestVacation(outsider)).toBe(false);
    setVacationCalendar(s.team.calendarId, true);
    expect(decidingCalendarIds(outsider)).toEqual([s.team.calendarId]);
    expect(canRequestVacation(outsider)).toBe(true);
  });

  it("keeps the rotation calendars deciding for rotation members regardless of the switch", async () => {
    const s = await seedDuties();
    const member = s.team.memberIds[0];
    expect(decidingCalendarIds(member)).toEqual([s.team.calendarId]);
    expect(canRequestVacation(member)).toBe(true);
  });
});
