// [fork] SPEC 12.54: one office@ event per entry for holder and team – pure builders.
import { describe, expect, it } from "vitest";
import {
  desiredDayOffEvent,
  desiredEvents,
  desiredVacationEvent,
  fingerprint,
  isTeamKey,
  teamInvitees,
  withTeam,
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
const addresses = (p: { event: { attendees: { address: string }[] } }) => p.event.attendees.map((a) => a.address);
const vacation = { id: "v1", userId: "anna", startDate: "2027-01-04", endDate: "2027-01-08", startTime: null, endTime: null, title: "anna Urlaub", holder: person("anna") };

describe("legacy team keys", () => {
  it("are recognised so their rows can be cancelled once", () => {
    for (const key of ["duty-team:s:u", "dayoff-team:d:u", "closed-team:s", "vacation-team:v"]) expect(isTeamKey(key)).toBe(true);
    for (const key of ["s:u", "s", "dayoff:d:u", "vacation:v"]) expect(isTeamKey(key)).toBe(false);
  });
});

describe("every event is free without reminder", () => {
  it("for Plätze, Schließtage, Dienstfreie, Urlaub and Abwesenheit", () => {
    const closed = duty({ kind: "closed", holders: [], title: "HKW geschlossen (Stefanitag)", isAllDay: true });
    const timed = desiredVacationEvent({ ...vacation, startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00" });
    const events = [
      ...desiredEvents(duty()),
      ...desiredEvents(closed),
      desiredDayOffEvent({ id: "d1", shiftId: "s1", rotationId: "r1", userId: "anna", date: "2027-01-04", title: "anna dienstfrei", holder: person("anna") }),
      desiredVacationEvent(vacation),
      timed,
    ];
    for (const place of events) expect(place.event).toMatchObject({ showAs: "free", reminder: false });
    expect(timed.event).toMatchObject({ subject: "anna Urlaub", isAllDay: false });
  });

  it("keeps the holder event's key and title", () => {
    const [anna] = desiredEvents(duty());
    expect(anna.key).toBe("s1:anna");
    expect(anna.event.subject).toBe("anna Dienst");
    expect(desiredVacationEvent(vacation).key).toBe("vacation:v1");
  });
});

describe("teamInvitees and withTeam", () => {
  it("invite the holder first, then the others sorted – the partner included, never the holder twice", () => {
    const [anna] = desiredEvents(duty());
    const team = teamInvitees(anna, ["c1"], audienceOf("zoe", "anna", "ben", "chef"));
    expect(team.map((a) => a.address)).toEqual(["ben@x.at", "chef@x.at", "zoe@x.at"]);
    expect(addresses(withTeam(anna, team))).toEqual(["anna@x.at", "ben@x.at", "chef@x.at", "zoe@x.at"]);
  });

  it("leave out the holder's mailbox also under another account", () => {
    const [anna] = desiredEvents(duty());
    const audience: TeamAudience = new Map([["c1", new Map([["alias", { address: "anna@x.at", name: "Anna 2" }]])]]);
    expect(teamInvitees(anna, ["c1"], audience)).toEqual([]);
  });

  it("invite everybody to a Schließtag, which has no holder", () => {
    const [closed] = desiredEvents(duty({ kind: "closed", holders: [], title: "HKW geschlossen", isAllDay: true }));
    expect(addresses(withTeam(closed, teamInvitees(closed, ["c1"], audienceOf("chef", "anna"))))).toEqual(["anna@x.at", "chef@x.at"]);
  });

  it("merge several calendars into one invitation per mailbox", () => {
    const own = desiredVacationEvent(vacation);
    const audience: TeamAudience = new Map([
      ["c1", new Map([["ben", { address: "ben@x.at", name: "Ben" }]])],
      ["c2", new Map([["ben", { address: "ben@x.at", name: "Ben" }], ["cora", { address: "cora@x.at", name: "Cora" }]])],
    ]);
    expect(addresses(withTeam(own, teamInvitees(own, ["c1", "c2"], audience)))).toEqual(["anna@x.at", "ben@x.at", "cora@x.at"]);
  });

  it("leave an event without team as it was", () => {
    const own = desiredVacationEvent(vacation);
    expect(withTeam(own, [])).toBe(own);
    expect(teamInvitees(own, ["c9"], audienceOf("ben"))).toEqual([]);
  });

  it("change the fingerprint with the team, not with the order it was collected in", () => {
    const own = desiredVacationEvent(vacation);
    const a = withTeam(own, teamInvitees(own, ["c1"], audienceOf("zoe", "ben"))).event;
    const b = withTeam(own, teamInvitees(own, ["c1"], audienceOf("ben", "zoe"))).event;
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint(a)).not.toBe(fingerprint(own.event));
    expect(fingerprint({ ...a, reminder: true })).toBe(fingerprint(a));
  });
});
