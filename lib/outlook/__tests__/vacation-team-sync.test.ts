// [fork] SPEC 12.52/12.54: who is invited to the one event of a vacation, and how the sync follows changes.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { getPreferences, setPreferences } from "@/lib/notify/preferences";
import { vacationKey } from "@/lib/outlook/desired";
import { outlookEvents } from "@/lib/outlook/schema";
import { loadDesiredPlaces, syncOutlook } from "@/lib/outlook/sync";
import { createRotation } from "@/lib/rotation/service";
import { setVacationCalendar, setVacationTeamOutlook } from "@/lib/vacation/calendars";
import { vacations } from "@/lib/vacation/schema";
import { now } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";
import { rotationInputFor, seedTeam, shareCalendar } from "@/tests/helpers/seed";

// Tests in one file share a database (and this one Graph): every assertion looks only at its own vacation's keys.
const graph = new FakeGraph();
const options = { renderBody: () => "<p>b</p>", cancelComment: "entfällt", limit: 500 };

const emailOf = (id: string) => db.select({ email: user.email }).from(user).where(eq(user.id, id)).get()!.email;
const addresses = (...ids: string[]) => ids.map(emailOf).sort();
const teamOn = (calendarId: string) => {
  setVacationCalendar(calendarId, true);
  setVacationTeamOutlook(calendarId, true);
};
const approve = (userId: string, patch: Partial<typeof vacations.$inferInsert> = {}) =>
  db.insert(vacations).values({ userId, startDate: "2026-12-07", endDate: "2026-12-11", status: "approved", requestedBy: userId, ...patch }).returning().get();
const eventOf = (vacationId: string, at: Date = now) => loadDesiredPlaces(at).find((p) => p.key === vacationKey(vacationId));
/** Invitees besides the person, who always comes first. */
const team = (vacationId: string) => eventOf(vacationId)?.event.attendees.slice(1).map((a) => a.address);
const optOut = (userId: string) => setPreferences(userId, { ...getPreferences(userId), othersVacations: false });
const rowOf = (key: string) => db.select().from(outlookEvents).where(eq(outlookEvents.eventKey, key)).get();

describe("the team on a vacation's event", () => {
  it("invites the person first, then owner and shares of all the person's team calendars, each address once", () => {
    const a = seedTeam({ members: 2 });
    const b = seedTeam({ members: 1 });
    const [holder, colleague] = a.memberIds;
    shareCalendar(b.calendarId, holder, "read", b.ownerId);
    shareCalendar(b.calendarId, colleague, "read", b.ownerId);
    teamOn(a.calendarId);
    teamOn(b.calendarId);
    const v = approve(holder);
    expect(eventOf(v.id)!.event.attendees[0].address).toBe(emailOf(holder));
    expect(team(v.id)).toEqual(addresses(a.ownerId, colleague, b.ownerId, b.memberIds[0]));
    expect(eventOf(v.id)).toMatchObject({ userId: holder, shiftId: v.id, rotationId: null, date: "2026-12-11" });
    expect(eventOf(v.id)!.event).toMatchObject({ subject: "M1 Urlaub", isAllDay: true, showAs: "free", reminder: false });
  });

  it("leaves out banned accounts, accounts without e-mail and who switched it off – never the person", () => {
    const t = seedTeam({ members: 5 });
    const [holder, banned, expired, noMail, optedOut] = t.memberIds;
    db.update(user).set({ banned: true }).where(eq(user.id, banned)).run();
    db.update(user).set({ banned: true, banExpires: new Date(2026, 9, 1) }).where(eq(user.id, expired)).run(); // ended before now
    db.update(user).set({ email: "" }).where(eq(user.id, noMail)).run();
    optOut(optedOut);
    optOut(holder); // the person's own opt-out never removes them from their own event
    teamOn(t.calendarId);
    const v = approve(holder);
    expect(eventOf(v.id)!.event.attendees[0].address).toBe(emailOf(holder));
    expect(team(v.id)).toEqual(addresses(t.ownerId, expired));
  });

  it("invites only the person with the switch off, outside an Urlaubskalender or with nobody left", () => {
    const t = seedTeam({ members: 1 });
    const holder = t.memberIds[0];
    setVacationCalendar(t.calendarId, true);
    const v = approve(holder);
    expect(team(v.id)).toEqual([]); // team switch off
    setVacationCalendar(t.calendarId, false);
    setVacationTeamOutlook(t.calendarId, true);
    expect(team(v.id)).toEqual([]); // the calendar is no Urlaubskalender of the person
    setVacationCalendar(t.calendarId, true);
    expect(team(v.id)).toEqual(addresses(t.ownerId));
    const request = approve(holder, { startDate: "2027-01-04", endDate: "2027-01-08", status: "pending" });
    expect(eventOf(request.id)).toBeUndefined();
    optOut(t.ownerId);
    expect(team(v.id)).toEqual([]); // nobody left
  });

  it("keeps the time of an absence with a time of day", () => {
    const t = seedTeam({ members: 1 });
    teamOn(t.calendarId);
    const v = approve(t.memberIds[0], { startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00" });
    const e = eventOf(v.id)!.event;
    expect(e).toMatchObject({ subject: "M1 abwesend", isAllDay: false, showAs: "free" });
    expect([e.start.dateTime, e.end.dateTime]).toEqual(["2027-01-13T08:00:00", "2027-01-13T10:00:00"]);
    expect(team(v.id)).toEqual(addresses(t.ownerId));
  });

  it("counts a rotation calendar without the explicit Urlaub switch for its Teilnehmer", () => {
    const t = seedTeam({ members: 3 });
    createRotation(rotationInputFor(t, t.memberIds.slice(0, 2)), t.ownerId);
    setVacationTeamOutlook(t.calendarId, true);
    const v = approve(t.memberIds[0]);
    expect(team(v.id)).toEqual(addresses(t.ownerId, t.memberIds[1], t.memberIds[2]));
  });

  it("is part of every full run, not of a run for one rotation", () => {
    const t = seedTeam({ members: 1 });
    teamOn(t.calendarId);
    const v = approve(t.memberIds[0]);
    expect(eventOf(v.id)).toBeDefined();
    expect(loadDesiredPlaces(now, crypto.randomUUID())).toEqual([]);
  });
});

describe("a vacation's event in the sync", () => {
  it("is one event, patched when the team changes and when the switch goes off", async () => {
    const t = seedTeam({ members: 3 });
    const [holder, stays, leaves] = t.memberIds;
    teamOn(t.calendarId);
    const v = approve(holder);
    await syncOutlook(graph, now, options);
    const row = rowOf(vacationKey(v.id))!;
    expect(row).toMatchObject({ state: "active", userId: holder, shiftId: v.id, rotationId: null });
    expect(graph.attendeesOf(row.eventId!).sort()).toEqual(addresses(holder, t.ownerId, stays, leaves));
    expect(rowOf(`vacation-team:${v.id}`)).toBeUndefined();

    optOut(leaves);
    await syncOutlook(graph, now, options);
    expect(graph.calls).toContain(`update:${row.eventId}`);
    expect(graph.attendeesOf(row.eventId!).sort()).toEqual(addresses(holder, t.ownerId, stays));

    setVacationTeamOutlook(t.calendarId, false);
    await syncOutlook(graph, now, options);
    expect(graph.attendeesOf(row.eventId!)).toEqual([emailOf(holder)]);
    expect(rowOf(vacationKey(v.id))).toMatchObject({ state: "active", eventId: row.eventId });
  });

  it("is cancelled with the vacation text when the vacation is cancelled", async () => {
    const t = seedTeam({ members: 2 });
    teamOn(t.calendarId);
    const v = approve(t.memberIds[0]);
    await syncOutlook(graph, now, { ...options, vacationCancelComment: "urlaub-entfaellt" });
    const eventId = rowOf(vacationKey(v.id))!.eventId!;
    db.update(vacations).set({ status: "cancelled" }).where(eq(vacations.id, v.id)).run();
    await syncOutlook(graph, now, { ...options, vacationCancelComment: "urlaub-entfaellt" });
    expect(graph.cancelComments.get(eventId)).toBe("urlaub-entfaellt");
    expect(rowOf(vacationKey(v.id))).toMatchObject({ state: "cancelled" });
  });

  it("touches a sent event no more from the last vacation day on, but still sends a new one", async () => {
    const t = seedTeam({ members: 2 });
    const [holder, colleague] = t.memberIds;
    teamOn(t.calendarId);
    const earlier = new Date(2026, 9, 20, 12, 0);
    const v = approve(holder, { startDate: "2026-10-19", endDate: "2026-10-22" }); // ends on `now`
    await syncOutlook(graph, earlier, options);
    const eventId = rowOf(vacationKey(v.id))!.eventId!;

    const touched = (before: number) => graph.calls.slice(before).filter((c) => c.endsWith(`:${eventId}`));
    optOut(colleague); // a changed invitee list is not patched any more …
    let before = graph.calls.length;
    await syncOutlook(graph, now, options);
    expect(touched(before)).toEqual([]);
    setVacationTeamOutlook(t.calendarId, false); // … and neither a switched-off team
    before = graph.calls.length;
    await syncOutlook(graph, now, options);
    expect(touched(before)).toEqual([]);

    // An absence approved for today still reaches Outlook.
    const today = approve(holder, { startDate: "2026-10-22", endDate: "2026-10-22", startTime: "14:00", endTime: "16:00" });
    await syncOutlook(graph, now, options);
    expect(rowOf(vacationKey(today.id))).toMatchObject({ state: "active" });
    expect(rowOf(vacationKey(today.id))!.eventId).not.toBeNull();
  });

  it("extends a vacation on its last day", async () => {
    const t = seedTeam({ members: 1 });
    teamOn(t.calendarId);
    const v = approve(t.memberIds[0], { startDate: "2026-10-19", endDate: "2026-10-22" });
    await syncOutlook(graph, new Date(2026, 9, 20, 12, 0), options);
    const eventId = rowOf(vacationKey(v.id))!.eventId!;
    db.update(vacations).set({ endDate: "2026-10-23" }).where(eq(vacations.id, v.id)).run();
    await syncOutlook(graph, now, options);
    expect(graph.events.get(eventId)!.end.dateTime).toBe("2026-10-24T00:00:00");
  });
});
