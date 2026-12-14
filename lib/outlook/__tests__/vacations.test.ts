// [fork] Urlaub in Outlook (SPEC 12.43 point 9).
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { desiredVacationEvent, dutyStartsAt, fingerprint } from "@/lib/outlook/desired";
import { loadDesiredPlaces, syncOutlook } from "@/lib/outlook/sync";
import { outlookEvents } from "@/lib/outlook/schema";
import { rotations } from "@/lib/rotation/schema";
import { vacations } from "@/lib/vacation/schema";
import { vacationTitle } from "@/lib/vacation/title";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";
import { createUser } from "@/tests/helpers/seed";

describe("vacation events", () => {
  it("is one all-day free event over the whole range (SPEC 12.54)", () => {
    const e = desiredVacationEvent({ id: "v1", userId: "u1", startDate: "2026-12-07", endDate: "2026-12-11", startTime: null, endTime: null, title: "Mia Urlaub", holder: { userId: "u1", email: "Mia@x.at", name: "Mia", firstName: null, nickname: null } });
    expect(e.key).toBe("vacation:v1");
    expect(e.rotationId).toBeNull();
    expect(e.event).toMatchObject({ isAllDay: true, showAs: "free", reminder: false, subject: "Mia Urlaub" });
    expect(e.event.start.dateTime).toBe("2026-12-07T00:00:00");
    expect(e.event.end.dateTime).toBe("2026-12-12T00:00:00");
    expect(e.event.attendees).toEqual([{ address: "mia@x.at", name: "Mia" }]);
  });

  it("is a timed free event for an absence with a time of day", () => {
    const e = desiredVacationEvent({ id: "v2", userId: "u1", startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00", title: "Mia abwesend", holder: { userId: "u1", email: "mia@x.at", name: "Mia", firstName: null, nickname: null } });
    expect(e.event).toMatchObject({ isAllDay: false, showAs: "free", reminder: false, subject: "Mia abwesend" });
    expect(e.event.start.dateTime).toBe("2027-01-13T08:00:00");
    expect(e.event.end.dateTime).toBe("2027-01-13T10:00:00");
    expect(e).toMatchObject({ date: "2027-01-13", startTime: "00:00" });
  });

  it("is desired for approved, not yet ended vacations of everyone with an email, without a rotation", async () => {
    const s = await seedDuties(); // rotation stays Outlook-off
    const outsider = createUser("Büro");
    db.insert(vacations).values([
      { userId: s.m1, startDate: "2026-12-01", endDate: "2026-12-03", status: "approved", requestedBy: s.m1 },
      { userId: outsider, startDate: "2026-12-07", endDate: "2026-12-07", status: "approved", requestedBy: outsider },
      { userId: s.m2, startDate: "2026-12-01", endDate: "2026-12-03", status: "pending", requestedBy: s.m2 },
      { userId: s.m3, startDate: "2026-10-12", endDate: "2026-10-21", status: "approved", requestedBy: s.m3 }, // ended yesterday
    ]).run();
    const places = loadDesiredPlaces(now).filter((p) => p.key.startsWith("vacation:"));
    expect(places.map((p) => p.userId).sort()).toEqual([s.m1, outsider].sort());
    expect(places.every((p) => p.rotationId === null)).toBe(true);
    expect(places.find((p) => p.userId === s.m1)).toMatchObject({ date: "2026-12-03" }); // begun on its last day
    expect(loadDesiredPlaces(now, s.rotation.id).some((p) => p.key.startsWith("vacation:"))).toBe(false);
  });

  it("keeps a running vacation desired so a new end reaches Outlook (final review I3)", async () => {
    const s = await seedDuties();
    // now is 2026-10-22: started yesterday, ends in three days.
    const [v] = db.insert(vacations).values({ userId: s.m1, startDate: "2026-10-21", endDate: "2026-10-25", status: "approved", requestedBy: s.m1 }).returning().all();
    const place = () => loadDesiredPlaces(now).find((p) => p.key === `vacation:${v.id}`);
    const before = place();
    expect(before).toBeDefined();
    expect(dutyStartsAt(before!.date, before!.startTime).getTime()).toBeGreaterThan(now.getTime()); // not begun for the sync
    db.update(vacations).set({ endDate: "2026-10-27" }).where(eq(vacations.id, v.id)).run();
    const after = place();
    expect(after!.event.end.dateTime).toBe("2026-10-28T00:00:00");
    expect(fingerprint(after!.event)).not.toBe(fingerprint(before!.event));
  });

  it("titles a vacation with the first name in the mail locale's wording", () => {
    expect(vacationTitle({ name: "Mia Muster", email: null })).toBe("Mia Urlaub");
    expect(vacationTitle({ name: "Mia Muster", email: null }, "en")).toBe("Mia vacation");
  });

  it("creates a vacation event without a rotation and keeps it when a rotation is switched off", async () => {
    const s = await seedDuties();
    const graph = new FakeGraph();
    const options = { renderBody: () => "<p>b</p>", cancelComment: "entfällt", limit: 500 };
    const [v] = db.insert(vacations).values({ userId: s.m1, startDate: "2026-12-01", endDate: "2026-12-03", status: "approved", requestedBy: s.m1 }).returning().all();
    const vacationRow = () => db.select().from(outlookEvents).where(eq(outlookEvents.eventKey, `vacation:${v.id}`)).get();

    await syncOutlook(graph, now, options); // rotation is Outlook-off
    expect(vacationRow()).toMatchObject({ rotationId: null, state: "active" });
    expect(vacationRow()!.eventId).toBeTruthy();

    db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
    await syncOutlook(graph, now, options);
    db.update(rotations).set({ outlookEnabled: false }).where(eq(rotations.id, s.rotation.id)).run();
    await syncOutlook(graph, now, options);
    expect(vacationRow()).toMatchObject({ state: "active" });
  });
});
