// [fork] SPEC 12.53: the team's copies of duties, Dienstfreie and Schließtage – pure builders.
import { describe, expect, it } from "vitest";
import {
  buildRotationTeamEvents,
  closedTeamKey,
  dayOffTeamKey,
  desiredDayOffEvent,
  desiredEvents,
  desiredVacationEvent,
  desiredVacationTeamEvent,
  dutyTeamKey,
  fingerprint,
  isTeamKey,
  teamCopy,
  teamKeyOf,
  type DutyForSync,
  type TeamAudience,
} from "@/lib/outlook/desired";

const person = (userId: string, email: string | null = `${userId}@x.at`) => ({ userId, email, name: `${userId} Test`, firstName: userId, nickname: null });
const duty = (patch: Partial<DutyForSync> = {}): DutyForSync => ({
  shiftId: "s1",
  rotationId: "r1",
  kind: "duty",
  date: "2027-01-09",
  startTime: "09:30",
  endTime: "15:00",
  isAllDay: false,
  title: "Samstagsdienst",
  entryTitle: "{Nickname} Dienst",
  holders: [person("anna"), person("ben")],
  ...patch,
});
const audienceOf = (...ids: string[]): TeamAudience =>
  new Map([["c1", new Map(ids.map((id) => [id, { address: `${id}@x.at`, name: `${id} Test` }]))]]);
const calendarOf = new Map([["r1", "c1"]]);
const addresses = (p: { event: { attendees: { address: string }[] } }) => p.event.attendees.map((a) => a.address);

describe("team keys", () => {
  it("map holder keys to team keys and recognise them", () => {
    expect(teamKeyOf("s1:anna")).toBe(dutyTeamKey("s1", "anna"));
    expect(teamKeyOf("dayoff:d1:anna")).toBe(dayOffTeamKey("d1", "anna"));
    expect(teamKeyOf("s1")).toBe(closedTeamKey("s1"));
    for (const key of ["duty-team:s:u", "dayoff-team:d:u", "closed-team:s", "vacation-team:v"]) expect(isTeamKey(key)).toBe(true);
    for (const key of ["s:u", "s", "dayoff:d:u", "vacation:v"]) expect(isTeamKey(key)).toBe(false);
  });
});

describe("teamCopy", () => {
  it("keeps span and subject, is free without reminder, with sorted attendees", () => {
    const own = desiredEvents(duty())[0];
    const copy = teamCopy(own, "duty-team:s1:anna", [{ address: "z@x.at", name: null }, { address: "a@x.at", name: null }]);
    expect(copy).toMatchObject({ key: "duty-team:s1:anna", shiftId: "s1", userId: "anna", rotationId: "r1", date: "2027-01-09", startTime: "09:30" });
    expect(copy.event).toMatchObject({ subject: own.event.subject, start: own.event.start, end: own.event.end, isAllDay: true, showAs: "free", reminder: false, details: own.event.details });
    expect(addresses(copy)).toEqual(["a@x.at", "z@x.at"]);
  });

  it("leaves the vacation team event's fingerprint as it was before the refactor", () => {
    const v = { id: "v1", userId: "anna", startDate: "2027-01-04", endDate: "2027-01-08", startTime: null, endTime: null, title: "anna Urlaub", holder: person("anna") };
    const team = desiredVacationTeamEvent(v, [{ address: "ben@x.at", name: "ben Test" }], "anna frei");
    const own = desiredVacationEvent(v);
    const expected = { ...own.event, subject: "anna frei", showAs: "free" as const, reminder: false, attendees: [{ address: "ben@x.at", name: "ben Test" }] };
    expect(team.key).toBe("vacation-team:v1");
    expect(fingerprint(team.event)).toBe(fingerprint(expected));
  });
});

describe("buildRotationTeamEvents", () => {
  it("gives every Platz a copy for the others, the partner included, never its holder", () => {
    const events = buildRotationTeamEvents([duty()], [], calendarOf, audienceOf("chef", "anna", "ben", "cora"));
    expect(events.map((e) => e.key)).toEqual([dutyTeamKey("s1", "anna"), dutyTeamKey("s1", "ben")]);
    expect(addresses(events[0])).toEqual(["ben@x.at", "chef@x.at", "cora@x.at"]);
    expect(addresses(events[1])).toEqual(["anna@x.at", "chef@x.at", "cora@x.at"]);
    expect(events[0].event.subject).toBe("anna Dienst");
  });

  it("copies a Platz whose holder has no e-mail", () => {
    const events = buildRotationTeamEvents([duty({ holders: [person("anna", null)] })], [], calendarOf, audienceOf("chef"));
    expect(events.map((e) => e.key)).toEqual([dutyTeamKey("s1", "anna")]);
    expect(events[0].event.subject).toBe("anna Dienst");
  });

  it("invites everybody to a Schließtag", () => {
    const closed = duty({ kind: "closed", holders: [], title: "HKW geschlossen (Stefanitag)", isAllDay: true });
    const events = buildRotationTeamEvents([closed], [], calendarOf, audienceOf("chef", "anna"));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ key: closedTeamKey("s1"), userId: null });
    expect(events[0].event).toMatchObject({ subject: "HKW geschlossen (Stefanitag)", showAs: "free", reminder: false });
    expect(addresses(events[0])).toEqual(["anna@x.at", "chef@x.at"]);
  });

  it("copies a Dienstfrei without its holder", () => {
    const own = desiredDayOffEvent({ id: "d1", shiftId: "s1", rotationId: "r1", userId: "anna", date: "2027-01-04", title: "anna dienstfrei", holder: person("anna") });
    const events = buildRotationTeamEvents([], [own], calendarOf, audienceOf("chef", "anna"));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ key: dayOffTeamKey("d1", "anna"), date: "2027-01-04" });
    expect(events[0].event).toMatchObject({ subject: "anna dienstfrei", showAs: "free", reminder: false });
    expect(addresses(events[0])).toEqual(["chef@x.at"]);
  });

  it("makes nothing for a rotation outside a team calendar or with nobody left", () => {
    expect(buildRotationTeamEvents([duty()], [], new Map(), audienceOf("chef"))).toEqual([]);
    expect(buildRotationTeamEvents([duty({ holders: [person("anna")] })], [], calendarOf, audienceOf("anna"))).toEqual([]);
  });
});
