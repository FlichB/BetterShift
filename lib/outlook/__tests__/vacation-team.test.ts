// [fork] SPEC 12.52: the team's event of a vacation.
import { describe, expect, it } from "vitest";
import { desiredEvents, desiredVacationEvent, desiredVacationTeamEvent, fingerprint, vacationTeamKey, type VacationForSync } from "@/lib/outlook/desired";
import { teamFreeTitle } from "@/lib/vacation/title";

const holder = { userId: "u1", email: "mia@x.at", name: "Mia Muster", firstName: "Mia", nickname: null };
const vacation = (patch: Partial<VacationForSync> = {}): VacationForSync => ({
  id: "v1",
  userId: "u1",
  startDate: "2026-12-07",
  endDate: "2026-12-11",
  startTime: null,
  endTime: null,
  title: "Mia Urlaub",
  holder,
  ...patch,
});
const team = [
  { address: "zoe@x.at", name: "Zoe" },
  { address: "anna@x.at", name: "Anna" },
];

describe("desiredVacationTeamEvent", () => {
  it("is one free all-day event over the whole vacation without reminder, invitees sorted by address", () => {
    const e = desiredVacationTeamEvent(vacation(), team, "Mia frei");
    expect(e.key).toBe("vacation-team:v1");
    expect(e.key).toBe(vacationTeamKey("v1"));
    expect(e).toMatchObject({ shiftId: "v1", userId: "u1", rotationId: null, date: "2026-12-11", startTime: "00:00" });
    expect(e.event).toEqual({
      subject: "Mia frei",
      start: { dateTime: "2026-12-07T00:00:00", timeZone: "W. Europe Standard Time" },
      end: { dateTime: "2026-12-12T00:00:00", timeZone: "W. Europe Standard Time" },
      isAllDay: true,
      showAs: "free",
      reminder: false,
      attendees: [
        { address: "anna@x.at", name: "Anna" },
        { address: "zoe@x.at", name: "Zoe" },
      ],
      details: { time: null, partners: [] },
    });
  });

  it("is a timed event for an absence with a time of day", () => {
    const e = desiredVacationTeamEvent(vacation({ startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00" }), team, "Mia frei");
    expect(e.event).toMatchObject({ subject: "Mia frei", isAllDay: false, showAs: "free", reminder: false });
    expect([e.event.start.dateTime, e.event.end.dateTime]).toEqual(["2027-01-13T08:00:00", "2027-01-13T10:00:00"]);
    expect(e).toMatchObject({ date: "2027-01-13", startTime: "00:00" });
  });

  it("leaves the person's own event as it was, with reminder", () => {
    const own = desiredVacationEvent(vacation());
    expect(own.key).toBe("vacation:v1");
    expect(own.event).toMatchObject({ subject: "Mia Urlaub", showAs: "oof", reminder: true, attendees: [{ address: "mia@x.at", name: "Mia Muster" }] });
  });

  it("keeps the reminder on every other event", () => {
    const [place] = desiredEvents({
      shiftId: "s1",
      rotationId: "r1",
      kind: "duty",
      date: "2026-11-07",
      startTime: "09:30",
      endTime: "15:00",
      isAllDay: false,
      title: "Samstagsdienst",
      entryTitle: "{Nickname} Dienst",
      holders: [holder],
    });
    expect(place.event.reminder).toBe(true);
  });

  it("fingerprint follows the invitees but not the reminder", () => {
    const e = desiredVacationTeamEvent(vacation(), team, "Mia frei").event;
    expect(fingerprint(desiredVacationTeamEvent(vacation(), [team[1], team[0]], "Mia frei").event)).toBe(fingerprint(e));
    expect(fingerprint(desiredVacationTeamEvent(vacation(), [team[0]], "Mia frei").event)).not.toBe(fingerprint(e));
    expect(fingerprint({ ...e, reminder: true })).toBe(fingerprint(e));
  });
});

describe("teamFreeTitle", () => {
  it("is \"{Nickname} frei\" in the instance language", () => {
    expect(teamFreeTitle(holder)).toBe("Mia frei");
    expect(teamFreeTitle({ ...holder, nickname: "Mimi" })).toBe("Mimi frei");
    expect(teamFreeTitle(holder, "en")).toBe("Mia off");
    expect(teamFreeTitle(holder, "xx")).toBe("Mia frei");
  });
});
