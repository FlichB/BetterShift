// [fork] SPEC 12.52: the team switch lives beside the Urlaub switch; each changes only its own column.
import { describe, expect, it } from "vitest";
import {
  isVacationSwitchOn,
  isVacationTeamOutlookOn,
  setVacationCalendar,
  setVacationTeamOutlook,
  teamOutlookCalendarIds,
} from "@/lib/vacation/calendars";
import { seedTeam } from "@/tests/helpers/seed";

describe("team Outlook switch of a calendar", () => {
  it("is off without a row and changes independently of the Urlaub switch", () => {
    const { calendarId } = seedTeam({ members: 0 });
    expect(isVacationTeamOutlookOn(calendarId)).toBe(false);
    setVacationTeamOutlook(calendarId, true);
    expect(isVacationTeamOutlookOn(calendarId)).toBe(true);
    expect(isVacationSwitchOn(calendarId)).toBe(false);
    setVacationCalendar(calendarId, true);
    expect(isVacationTeamOutlookOn(calendarId)).toBe(true);
    setVacationTeamOutlook(calendarId, false);
    expect(isVacationSwitchOn(calendarId)).toBe(true);
    expect(isVacationTeamOutlookOn(calendarId)).toBe(false);
  });

  it("starts off when only the Urlaub switch creates the row and lists only switched-on calendars", () => {
    const a = seedTeam({ members: 0 });
    const b = seedTeam({ members: 0 });
    setVacationCalendar(a.calendarId, true);
    expect(isVacationTeamOutlookOn(a.calendarId)).toBe(false);
    setVacationTeamOutlook(b.calendarId, true);
    expect(teamOutlookCalendarIds()).toContain(b.calendarId);
    expect(teamOutlookCalendarIds()).not.toContain(a.calendarId);
  });
});
