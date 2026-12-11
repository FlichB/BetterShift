// [fork] SPEC 12.52: who is invited to the team event of a vacation, and how the sync follows changes.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { getPreferences, setPreferences } from "@/lib/notify/preferences";
import { vacationKey, vacationTeamKey } from "@/lib/outlook/desired";
import { outlookEvents } from "@/lib/outlook/schema";
import { loadDesiredPlaces, loadDesiredVacationTeamEvents, syncOutlook } from "@/lib/outlook/sync";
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
const teamEvent = (vacationId: string) => loadDesiredVacationTeamEvents(now).find((p) => p.key === vacationTeamKey(vacationId));
const invited = (vacationId: string) => teamEvent(vacationId)?.event.attendees.map((a) => a.address);
const optOut = (userId: string) => setPreferences(userId, { ...getPreferences(userId), othersVacations: false });
const rowOf = (key: string) => db.select().from(outlookEvents).where(eq(outlookEvents.eventKey, key)).get();

describe("loadDesiredVacationTeamEvents", () => {
  it("invites owner and shares of all the person's team calendars, each address once", () => {
    const a = seedTeam({ members: 2 });
    const b = seedTeam({ members: 1 });
    const [holder, colleague] = a.memberIds;
    shareCalendar(b.calendarId, holder, "read", b.ownerId);
    shareCalendar(b.calendarId, colleague, "read", b.ownerId);
    teamOn(a.calendarId);
    teamOn(b.calendarId);
    const v = approve(holder);
    expect(invited(v.id)).toEqual(addresses(a.ownerId, colleague, b.ownerId, b.memberIds[0]));
    expect(teamEvent(v.id)).toMatchObject({ userId: holder, shiftId: v.id, rotationId: null, date: "2026-12-11" });
    expect(teamEvent(v.id)!.event).toMatchObject({ subject: "M1 frei", isAllDay: true, showAs: "free", reminder: false });
  });

  it("leaves out the person, banned accounts, accounts without e-mail and who switched it off", () => {
    const t = seedTeam({ members: 5 });
    const [holder, banned, expired, noMail, optedOut] = t.memberIds;
    db.update(user).set({ banned: true }).where(eq(user.id, banned)).run();
    db.update(user).set({ banned: true, banExpires: new Date(2026, 9, 1) }).where(eq(user.id, expired)).run(); // ended before now
    db.update(user).set({ email: "" }).where(eq(user.id, noMail)).run();
    optOut(optedOut);
    teamOn(t.calendarId);
    const v = approve(holder);
    expect(invited(v.id)).toEqual(addresses(t.ownerId, expired));
  });

  it("wants no team event with the switch off, outside an Urlaubskalender, for a request or with nobody left", () => {
    const t = seedTeam({ members: 1 });
    const holder = t.memberIds[0];
    setVacationCalendar(t.calendarId, true);
    const v = approve(holder);
    expect(teamEvent(v.id)).toBeUndefined(); // team switch off
    setVacationCalendar(t.calendarId, false);
    setVacationTeamOutlook(t.calendarId, true);
    expect(teamEvent(v.id)).toBeUndefined(); // the calendar is no Urlaubskalender of the person
    setVacationCalendar(t.calendarId, true);
    expect(invited(v.id)).toEqual(addresses(t.ownerId));
    const request = approve(holder, { startDate: "2027-01-04", endDate: "2027-01-08", status: "pending" });
    expect(teamEvent(request.id)).toBeUndefined();
    optOut(t.ownerId);
    expect(teamEvent(v.id)).toBeUndefined(); // nobody left
  });

  it("is a timed event for an absence with a time of day", () => {
    const t = seedTeam({ members: 1 });
    teamOn(t.calendarId);
    const v = approve(t.memberIds[0], { startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00" });
    const e = teamEvent(v.id)!.event;
    expect(e).toMatchObject({ subject: "M1 frei", isAllDay: false, showAs: "free" });
    expect([e.start.dateTime, e.end.dateTime]).toEqual(["2027-01-13T08:00:00", "2027-01-13T10:00:00"]);
  });

  it("counts a rotation calendar without the explicit Urlaub switch for its Teilnehmer", () => {
    const t = seedTeam({ members: 3 });
    createRotation(rotationInputFor(t, t.memberIds.slice(0, 2)), t.ownerId);
    setVacationTeamOutlook(t.calendarId, true);
    const v = approve(t.memberIds[0]);
    expect(invited(v.id)).toEqual(addresses(t.ownerId, t.memberIds[1], t.memberIds[2]));
  });

  it("is part of every full run, not of a run for one rotation, and ends with the last vacation day", () => {
    const t = seedTeam({ members: 1 });
    teamOn(t.calendarId);
    const v = approve(t.memberIds[0]);
    expect(loadDesiredPlaces(now).some((p) => p.key === vacationTeamKey(v.id))).toBe(true);
    expect(loadDesiredVacationTeamEvents(now, crypto.randomUUID())).toEqual([]);
    const ended = approve(t.memberIds[0], { startDate: "2026-10-12", endDate: "2026-10-21" });
    expect(teamEvent(ended.id)).toBeUndefined();
  });
});

describe("team events in the sync", () => {
  it("invites, patches a changed invitee list and cancels when the switch goes off", async () => {
    const t = seedTeam({ members: 3 });
    const [holder, stays, leaves] = t.memberIds;
    teamOn(t.calendarId);
    const v = approve(holder);
    await syncOutlook(graph, now, options);
    const row = rowOf(vacationTeamKey(v.id))!;
    expect(row).toMatchObject({ state: "active", userId: holder, shiftId: v.id, rotationId: null });
    expect(graph.attendeesOf(row.eventId!)).toEqual(addresses(t.ownerId, stays, leaves));

    optOut(leaves);
    await syncOutlook(graph, now, options);
    expect(graph.calls).toContain(`update:${row.eventId}`);
    expect(graph.attendeesOf(row.eventId!)).toEqual(addresses(t.ownerId, stays));

    setVacationTeamOutlook(t.calendarId, false);
    await syncOutlook(graph, now, options);
    expect(graph.calls).toContain(`cancel:${row.eventId}`);
    expect(graph.cancelComments.get(row.eventId!)).toBe("entfällt");
    expect(rowOf(vacationTeamKey(v.id))).toMatchObject({ state: "cancelled" });
    expect(rowOf(vacationKey(v.id))).toMatchObject({ state: "active" }); // the person's own event stays
  });

  it("passes the vacation cancel text for vacation and team events, the duty text for duties", async () => {
    const t = seedTeam({ members: 2 });
    teamOn(t.calendarId);
    const v = approve(t.memberIds[0]);
    await syncOutlook(graph, now, { ...options, vacationCancelComment: "urlaub-entfaellt" });
    const teamId = rowOf(vacationTeamKey(v.id))!.eventId!;
    const ownId = rowOf(vacationKey(v.id))!.eventId!;
    db.update(vacations).set({ status: "cancelled" }).where(eq(vacations.id, v.id)).run();
    await syncOutlook(graph, now, { ...options, vacationCancelComment: "urlaub-entfaellt" });
    expect(graph.cancelComments.get(teamId)).toBe("urlaub-entfaellt");
    expect(graph.cancelComments.get(ownId)).toBe("urlaub-entfaellt");
    // Without the option the vacation events fall back to cancelComment.
    const w = approve(t.memberIds[0], { startDate: "2026-12-14", endDate: "2026-12-18" });
    await syncOutlook(graph, now, options);
    const fallbackId = rowOf(vacationTeamKey(w.id))!.eventId!;
    db.update(vacations).set({ status: "cancelled" }).where(eq(vacations.id, w.id)).run();
    await syncOutlook(graph, now, options);
    expect(graph.cancelComments.get(fallbackId)).toBe("entfällt");
  });

  it("touches the team event no more on the last vacation day", async () => {
    const t = seedTeam({ members: 2 });
    const [holder, colleague] = t.memberIds;
    teamOn(t.calendarId);
    const earlier = new Date(2026, 9, 20, 12, 0);
    const v = approve(holder, { startDate: "2026-10-19", endDate: "2026-10-22" }); // ends on `now`
    await syncOutlook(graph, earlier, options);
    const eventId = rowOf(vacationTeamKey(v.id))!.eventId!;
    expect(rowOf(vacationTeamKey(v.id))).toMatchObject({ state: "active" });

    const touched = (before: number) => graph.calls.slice(before).filter((c) => c.endsWith(`:${eventId}`));
    optOut(colleague); // a changed invitee list is not patched any more …
    let before = graph.calls.length;
    await syncOutlook(graph, now, options);
    expect(touched(before)).toEqual([]);
    setVacationTeamOutlook(t.calendarId, false); // … and a switched-off team is not cancelled
    before = graph.calls.length;
    await syncOutlook(graph, now, options);
    expect(touched(before)).toEqual([]);
    expect(rowOf(vacationTeamKey(v.id))).toMatchObject({ state: "active" });
  });

  it("cancels the team event when the vacation is cancelled", async () => {
    const t = seedTeam({ members: 1 });
    teamOn(t.calendarId);
    const v = approve(t.memberIds[0]);
    await syncOutlook(graph, now, options);
    const eventId = rowOf(vacationTeamKey(v.id))!.eventId!;
    db.update(vacations).set({ status: "cancelled" }).where(eq(vacations.id, v.id)).run();
    await syncOutlook(graph, now, options);
    expect(graph.calls).toContain(`cancel:${eventId}`);
    expect(rowOf(vacationTeamKey(v.id))).toMatchObject({ state: "cancelled" });
  });
});
