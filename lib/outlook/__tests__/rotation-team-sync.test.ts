// [fork] SPEC 12.53: team copies of a rotation's entries, loaded and synced.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { reconcileRotation } from "@/lib/dayoff/service";
import { getPreferences, setPreferences } from "@/lib/notify/preferences";
import { isTeamKey } from "@/lib/outlook/desired";
import { horizonCancelCount, outlookStatus } from "@/lib/outlook/rotation";
import { outlookEvents } from "@/lib/outlook/schema";
import { loadDesiredPlaces, syncOutlook } from "@/lib/outlook/sync";
import { rotations } from "@/lib/rotation/schema";
import { setVacationTeamOutlook } from "@/lib/vacation/calendars";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

const emailOf = (id: string) => db.select({ email: user.email }).from(user).where(eq(user.id, id)).get()!.email;
const teamPlaces = (rotationId: string) => loadDesiredPlaces(now, rotationId).filter((p) => isTeamKey(p.key));

async function setup({ dayOff = false } = {}) {
  const s = await seedDuties();
  db.update(rotations).set({ outlookEnabled: true, dayOffEnabled: dayOff }).where(eq(rotations.id, s.rotation.id)).run();
  if (dayOff) db.transaction((tx) => reconcileRotation(tx, s.rotation.id, now));
  return s;
}

describe("loadDesiredPlaces with team copies", () => {
  it("wants nothing while the calendar's team switch is off", async () => {
    const s = await setup();
    expect(teamPlaces(s.rotation.id)).toEqual([]);
  });

  it("copies every Platz to owner and members, never to its holder", async () => {
    const s = await setup();
    setVacationTeamOutlook(s.team.calendarId, true);
    const own = loadDesiredPlaces(now, s.rotation.id).filter((p) => !isTeamKey(p.key) && p.userId);
    const team = teamPlaces(s.rotation.id).filter((p) => p.key.startsWith("duty-team:"));
    expect(team).toHaveLength(own.length);
    for (const copy of team) {
      const invited = copy.event.attendees.map((a) => a.address);
      expect(invited).not.toContain(emailOf(copy.userId!));
      expect(invited).toContain(emailOf(s.team.ownerId));
      expect(copy.event).toMatchObject({ showAs: "free", reminder: false });
    }
  });

  it("copies Dienstfreie and leaves out who switched it off", async () => {
    const s = await setup({ dayOff: true });
    setVacationTeamOutlook(s.team.calendarId, true);
    const out = s.team.memberIds[0];
    setPreferences(out, { ...getPreferences(out), othersVacations: false });
    const team = teamPlaces(s.rotation.id);
    expect(team.some((p) => p.key.startsWith("dayoff-team:"))).toBe(true);
    for (const copy of team) expect(copy.event.attendees.map((a) => a.address)).not.toContain(emailOf(out));
  });

  it("wants nothing for a rotation without Outlook", async () => {
    const s = await setup();
    setVacationTeamOutlook(s.team.calendarId, true);
    db.update(rotations).set({ outlookEnabled: false }).where(eq(rotations.id, s.rotation.id)).run();
    expect(teamPlaces(s.rotation.id)).toEqual([]);
  });

  it("invites with the switch on and cancels with it off", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "entfällt", rotationId: s.rotation.id, limit: 1000 };
    setVacationTeamOutlook(s.team.calendarId, true);
    await syncOutlook(graph, now, options);
    const rows = () => db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, s.rotation.id)).all().filter((r) => isTeamKey(r.eventKey));
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().every((r) => r.state === "active")).toBe(true);
    setVacationTeamOutlook(s.team.calendarId, false);
    await syncOutlook(graph, now, options);
    expect(rows().every((r) => r.state === "cancelled")).toBe(true);
  });
});

describe("cancelling and counting team copies", () => {
  it("says the team text when a team copy is cancelled, the duty text for the holder's own event", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "Platz", teamCancelComment: "Team", rotationId: s.rotation.id, limit: 1000 };
    setVacationTeamOutlook(s.team.calendarId, true);
    await syncOutlook(graph, now, options);
    const team = db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, s.rotation.id)).all().find((r) => r.eventKey.startsWith("duty-team:"))!;
    setVacationTeamOutlook(s.team.calendarId, false);
    await syncOutlook(graph, now, options);
    expect(graph.cancelComments.get(team.eventId!)).toBe("Team");
  });

  it("gives a team copy cancelled only by the horizon the team horizon text", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "Platz", teamCancelComment: "Team", horizonCancelComment: (m: number) => `own:${m}`, teamHorizonCancelComment: (m: number) => `team:${m}`, rotationId: s.rotation.id, limit: 1000 };
    setVacationTeamOutlook(s.team.calendarId, true);
    await syncOutlook(graph, now, options);
    const teamRows = () => db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, s.rotation.id)).all().filter((r) => r.eventKey.startsWith("duty-team:"));
    const ownRows = () => db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, s.rotation.id)).all().filter((r) => !isTeamKey(r.eventKey));
    const before = [...teamRows(), ...ownRows()].map((r) => r.eventId!);
    db.update(rotations).set({ outlookHorizonMonths: 1, outlookHorizonCadence: "daily" }).where(eq(rotations.id, s.rotation.id)).run();
    await syncOutlook(graph, now, options);
    const cancelledTeam = teamRows().filter((r) => r.state === "cancelled");
    const cancelledOwn = ownRows().filter((r) => r.state === "cancelled");
    expect(cancelledTeam.length).toBeGreaterThan(0);
    expect(cancelledOwn.length).toBeGreaterThan(0);
    for (const r of cancelledTeam) expect(graph.cancelComments.get(r.eventId!)).toBe("team:1");
    for (const r of cancelledOwn) expect(graph.cancelComments.get(r.eventId!)).toBe("own:1");
    expect(before.length).toBeGreaterThan(0);
  });

  it("counts team copies, Schließtag copies included, for a smaller horizon but keeps the status on the holder events", async () => {
    const s = await setup();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "x", rotationId: s.rotation.id, limit: 1000 };
    await syncOutlook(graph, now, options);
    const before = outlookStatus(s.rotation.id, true, now);
    const ownCount = horizonCancelCount(s.rotation.id, { months: 1, cadence: "monthly" }, now);
    setVacationTeamOutlook(s.team.calendarId, true);
    await syncOutlook(graph, now, options);
    expect(outlookStatus(s.rotation.id, true, now).total).toBe(before.total);
    expect(horizonCancelCount(s.rotation.id, { months: 1, cadence: "monthly" }, now)).toBeGreaterThan(ownCount);
  });
});
