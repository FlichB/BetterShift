// [fork] SPEC 12.53: team copies of a rotation's entries, loaded and synced.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { reconcileRotation } from "@/lib/dayoff/service";
import { getPreferences, setPreferences } from "@/lib/notify/preferences";
import { isTeamKey } from "@/lib/outlook/desired";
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
