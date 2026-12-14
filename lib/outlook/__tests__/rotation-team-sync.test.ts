// [fork] SPEC 12.54: one office@ event per rotation entry, the team invited to it; the former team copies go once.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { reconcileRotation } from "@/lib/dayoff/service";
import { getPreferences, setPreferences } from "@/lib/notify/preferences";
import { horizonCancelCount, outlookStatus } from "@/lib/outlook/rotation";
import { outlookEvents } from "@/lib/outlook/schema";
import { loadDesiredPlaces, syncOutlook } from "@/lib/outlook/sync";
import { rotations } from "@/lib/rotation/schema";
import { setVacationTeamOutlook } from "@/lib/vacation/calendars";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

const emailOf = (id: string) => db.select({ email: user.email }).from(user).where(eq(user.id, id)).get()!.email;
const rowsOf = (rotationId: string) => db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, rotationId)).all();

async function setup({ dayOff = false } = {}) {
  const s = await seedDuties();
  db.update(rotations).set({ outlookEnabled: true, dayOffEnabled: dayOff }).where(eq(rotations.id, s.rotation.id)).run();
  if (dayOff) db.transaction((tx) => reconcileRotation(tx, s.rotation.id, now));
  return s;
}

describe("loadDesiredPlaces with the team switch", () => {
  it("invites only the holder while the switch is off", async () => {
    const s = await setup();
    for (const place of loadDesiredPlaces(now, s.rotation.id)) expect(place.event.attendees.length).toBeLessThanOrEqual(1);
  });

  it("invites the holder first, then owner and members, in one event per Platz", async () => {
    const s = await setup();
    const before = loadDesiredPlaces(now, s.rotation.id).map((p) => p.key);
    setVacationTeamOutlook(s.team.calendarId, true);
    const places = loadDesiredPlaces(now, s.rotation.id);
    expect(places.map((p) => p.key)).toEqual(before); // no extra events, same keys
    for (const place of places.filter((p) => p.userId)) {
      const invited = place.event.attendees.map((a) => a.address);
      expect(invited[0]).toBe(emailOf(place.userId!));
      expect(invited.filter((a) => a === invited[0])).toHaveLength(1);
      expect(invited).toContain(emailOf(s.team.ownerId));
      expect(invited).toHaveLength(s.team.memberIds.length + 1);
      expect(place.event).toMatchObject({ showAs: "free", reminder: false });
    }
  });

  it("invites the team to a Dienstfrei, leaving out who switched it off but never the holder", async () => {
    const s = await setup({ dayOff: true });
    setVacationTeamOutlook(s.team.calendarId, true);
    const out = s.team.memberIds[0];
    setPreferences(out, { ...getPreferences(out), othersVacations: false });
    const places = loadDesiredPlaces(now, s.rotation.id);
    const dayOffs = places.filter((p) => p.key.startsWith("dayoff:"));
    expect(dayOffs.length).toBeGreaterThan(0);
    for (const place of dayOffs) expect(place.event.attendees.length).toBeGreaterThan(1);
    for (const place of places) {
      const invited = place.event.attendees.map((a) => a.address);
      if (place.userId === out) expect(invited[0]).toBe(emailOf(out));
      else expect(invited).not.toContain(emailOf(out));
    }
  });

  it("wants nothing for a rotation without Outlook", async () => {
    const s = await setup();
    setVacationTeamOutlook(s.team.calendarId, true);
    db.update(rotations).set({ outlookEnabled: false }).where(eq(rotations.id, s.rotation.id)).run();
    expect(loadDesiredPlaces(now, s.rotation.id)).toEqual([]);
  });
});

describe("the team in the sync", () => {
  it("updates the existing events instead of sending copies, and takes the team off with the switch", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "entfällt", rotationId: s.rotation.id, limit: 1000 };
    await syncOutlook(graph, now, options);
    const ids = new Map(rowsOf(s.rotation.id).map((r) => [r.eventKey, r.eventId]));
    setVacationTeamOutlook(s.team.calendarId, true);
    const result = await syncOutlook(graph, now, options);
    expect(result.created).toBe(0);
    expect(result.cancelled).toBe(0);
    expect(new Map(rowsOf(s.rotation.id).map((r) => [r.eventKey, r.eventId]))).toEqual(ids);
    const platz = rowsOf(s.rotation.id).find((r) => r.userId)!;
    expect(graph.attendeesOf(platz.eventId!)).toHaveLength(s.team.memberIds.length + 1);
    const closure = rowsOf(s.rotation.id).find((r) => r.userId === null);
    if (closure) expect(graph.attendeesOf(closure.eventId!)).toHaveLength(s.team.memberIds.length + 1);

    setVacationTeamOutlook(s.team.calendarId, false);
    await syncOutlook(graph, now, options);
    expect(graph.attendeesOf(platz.eventId!)).toEqual([emailOf(platz.userId!)]);
    expect(rowsOf(s.rotation.id).every((r) => r.state === "active")).toBe(true);
  });

  it("cancels with the team text while the team is invited, with the holder text otherwise", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "Platz", teamCancelComment: "Team", rotationId: s.rotation.id, limit: 1000 };
    setVacationTeamOutlook(s.team.calendarId, true);
    await syncOutlook(graph, now, options);
    db.update(rotations).set({ outlookEnabled: false }).where(eq(rotations.id, s.rotation.id)).run();
    await syncOutlook(graph, now, options);
    const rows = rowsOf(s.rotation.id).filter((r) => r.userId);
    expect(rows.every((r) => r.state === "cancelled")).toBe(true);
    for (const r of rows) expect(graph.cancelComments.get(r.eventId!)).toBe("Team");

    const t = await setup();
    const own = { ...options, rotationId: t.rotation.id };
    await syncOutlook(graph, now, own);
    db.update(rotations).set({ outlookEnabled: false }).where(eq(rotations.id, t.rotation.id)).run();
    await syncOutlook(graph, now, own);
    for (const r of rowsOf(t.rotation.id).filter((r) => r.userId)) expect(graph.cancelComments.get(r.eventId!)).toBe("Platz");
  });

  it("gives an event the team got and that only left the horizon the team horizon text", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "Platz", teamCancelComment: "Team", horizonCancelComment: (m: number) => `own:${m}`, teamHorizonCancelComment: (m: number) => `team:${m}`, rotationId: s.rotation.id, limit: 1000 };
    setVacationTeamOutlook(s.team.calendarId, true);
    await syncOutlook(graph, now, options);
    db.update(rotations).set({ outlookHorizonMonths: 1, outlookHorizonCadence: "daily" }).where(eq(rotations.id, s.rotation.id)).run();
    await syncOutlook(graph, now, options);
    const cancelled = rowsOf(s.rotation.id).filter((r) => r.state === "cancelled");
    expect(cancelled.length).toBeGreaterThan(0);
    for (const r of cancelled) expect(graph.cancelComments.get(r.eventId!)).toBe("team:1");
  });

  it("counts Schließtage for a smaller horizon only while they invite the team, and keeps the status per entry", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "x", rotationId: s.rotation.id, limit: 1000 };
    await syncOutlook(graph, now, options);
    const before = outlookStatus(s.rotation.id, true, now);
    const horizon = { months: 1, cadence: "monthly" as const };
    const ownCount = horizonCancelCount(s.rotation.id, horizon, now);
    setVacationTeamOutlook(s.team.calendarId, true);
    await syncOutlook(graph, now, options);
    const after = outlookStatus(s.rotation.id, true, now);
    expect(after.total).toBe(before.total);
    expect(after.synced).toBe(after.total);
    const closuresBeyond = rowsOf(s.rotation.id).filter((r) => r.userId === null && r.startsAt.getTime() > new Date(2026, 11, 1).getTime()).length;
    expect(horizonCancelCount(s.rotation.id, horizon, now)).toBe(ownCount + closuresBeyond);
  });
});

describe("the former team copies (SPEC 12.53)", () => {
  it("are cancelled once with the team text, while the holder events keep their keys and get the team", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "Platz", teamCancelComment: "Team", vacationCancelComment: "Urlaub", rotationId: s.rotation.id, limit: 1000 };
    await syncOutlook(graph, now, options);
    const own = rowsOf(s.rotation.id);
    // Rows as SPEC 12.53 left them: one team copy per holder event, each with its own office@ event.
    for (const row of own) {
      const key = row.userId ? `duty-team:${row.eventKey}` : `closed-team:${row.eventKey}`;
      const { id } = await graph.createEvent({ subject: "copy", start: { dateTime: "x", timeZone: "x" }, end: { dateTime: "x", timeZone: "x" }, isAllDay: true, showAs: "free", reminder: false, attendees: [{ address: "team@x.at", name: null }], details: { time: null, partners: [] }, bodyHtml: "" }, crypto.randomUUID());
      db.insert(outlookEvents).values({ ...row, eventKey: key, eventId: id, transactionId: null, fingerprint: "old" }).run();
    }
    setVacationTeamOutlook(s.team.calendarId, true);
    const result = await syncOutlook(graph, now, options);
    expect(result.cancelled).toBe(own.length);
    expect(result.created).toBe(0);
    expect(result.updated).toBe(own.length);
    const copies = rowsOf(s.rotation.id).filter((r) => r.eventKey.includes("-team:"));
    for (const copy of copies) {
      expect(copy.state).toBe("cancelled");
      expect(graph.cancelComments.get(copy.eventId!)).toBe("Team");
    }
    // Nothing more to do afterwards, and the status ignores the old rows.
    expect((await syncOutlook(graph, now, options)).cancelled).toBe(0);
    const status = outlookStatus(s.rotation.id, true, now);
    expect(status.synced).toBe(status.total);
    expect(status.total).toBe(own.length);
  });
});
