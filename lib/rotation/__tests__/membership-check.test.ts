// [fork] SPEC 12.48: read-only report on existing rotations and Urlaub switches.
import { describe, expect, it } from "vitest";
import { checkRotationMembership } from "@/lib/rotation/membership-check";
import { createRotation } from "@/lib/rotation/service";
import type { RotationInput } from "@/lib/rotation/validate";
import { setVacationCalendar } from "@/lib/vacation/calendars";
import { createUser, seedTeam, setRole } from "@/tests/helpers/seed";

function inputFor(team: ReturnType<typeof seedTeam>, memberIds: string[] = team.memberIds): RotationInput {
  return {
    name: "Samstagsdienst",
    calendarId: team.calendarId,
    presetId: team.presetId,
    memberIds,
    perShift: 1,
    period: "week",
    periodDays: null,
    startDate: "2026-11-02",
    startOffset: 0,
    weekdays: [6],
    skipDates: [],
    closedTitle: "Geschlossen",
    holidayCalendarId: null,
    holidayOpenDates: [],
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
  };
}

describe("checkRotationMembership", () => {
  it("lists Teilnehmer who neither own the calendar nor have a share", () => {
    const team = seedTeam({ members: 2 });
    setRole(team.ownerId, "admin");
    const outsider = createUser("Fremd");
    const rotation = createRotation(inputFor(team, [...team.memberIds, team.ownerId, outsider]), team.ownerId);
    const report = checkRotationMembership();
    expect(report.membersWithoutShare.filter((m) => m.rotationId === rotation.id)).toEqual([
      { rotationId: rotation.id, rotationName: "Samstagsdienst", calendarId: team.calendarId, calendarName: "Team", userId: outsider, userName: "Fremd" },
    ]);
    expect(report.calendarsWithoutAdminOwner.some((c) => c.calendarId === team.calendarId)).toBe(false);
  });

  it("lists calendars with a rotation or the switch on whose owner is no admin", () => {
    const withRotation = seedTeam({ members: 1 });
    createRotation(inputFor(withRotation), withRotation.ownerId);
    const withSwitch = seedTeam({ members: 1 });
    setVacationCalendar(withSwitch.calendarId, true);
    const switchedOff = seedTeam({ members: 1 });
    setVacationCalendar(switchedOff.calendarId, false);
    const superOwned = seedTeam({ members: 1 });
    setRole(superOwned.ownerId, "superadmin");
    setVacationCalendar(superOwned.calendarId, true);

    const ids = [withRotation, withSwitch, switchedOff, superOwned].map((t) => t.calendarId);
    const found = checkRotationMembership().calendarsWithoutAdminOwner.filter((c) => ids.includes(c.calendarId));
    expect(found).toEqual(
      expect.arrayContaining([
        { calendarId: withRotation.calendarId, calendarName: "Team", ownerName: "Chef", rotationNames: ["Samstagsdienst"], vacationSwitchOn: false },
        { calendarId: withSwitch.calendarId, calendarName: "Team", ownerName: "Chef", rotationNames: [], vacationSwitchOn: true },
      ])
    );
    expect(found).toHaveLength(2);
  });
});
