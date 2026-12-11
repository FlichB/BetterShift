// [fork] Outlook-Horizont in the sync (SPEC 12.47).
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { shiftSignups } from "@/lib/db/schema";
import { dayOffs } from "@/lib/dayoff/schema";
import { reconcileRotation } from "@/lib/dayoff/service";
import { dayOffKey } from "@/lib/outlook/desired";
import type { HorizonCadence } from "@/lib/outlook/horizon";
import { outlookEvents } from "@/lib/outlook/schema";
import { loadDesiredPlaces, resetBackoff, syncOutlook, type HorizonSkips } from "@/lib/outlook/sync";
import { rotationDuties, rotations } from "@/lib/rotation/schema";
import { vacations } from "@/lib/vacation/schema";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

let s: Awaited<ReturnType<typeof seedDuties>>;
let graph: FakeGraph;

// Tests in one file share a database, so every run is scoped to this test's rotation.
const run = (at: Date = now) =>
  syncOutlook(graph, at, {
    renderBody: () => "<p>b</p>",
    cancelComment: "entfällt",
    horizonCancelComment: (months) => `horizont:${months}`,
    vacationCancelComment: "urlaub", // duties must keep cancelComment (SPEC 12.52)
    rotationId: s.rotation.id,
    limit: 500,
  });
const setHorizon = (months: number | null, cadence: HorizonCadence = "daily") =>
  db.update(rotations).set({ outlookHorizonMonths: months, outlookHorizonCadence: cadence }).where(eq(rotations.id, s.rotation.id)).run();
const rowsOf = (date: string) => db.select().from(outlookEvents).where(eq(outlookEvents.shiftId, s.duty(date))).all();

beforeEach(async () => {
  s = await seedDuties(); // 8 Saturday duties, Nov 7 … Dec 26; now = Thu 2026-10-22
  graph = new FakeGraph();
  db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
});

describe("Outlook horizon in the sync", () => {
  it("sends only the events up to the limit (1 month daily: until 2026-11-22)", async () => {
    setHorizon(1);
    expect(await run()).toMatchObject({ created: 6, cancelled: 0 }); // Nov 7, 14, 21 × 2 Plätze
    expect(rowsOf("2026-11-21")).toHaveLength(2);
    expect(rowsOf("2026-11-28")).toHaveLength(0);
  });

  it("keeps everything with the default of 3 months and with an unlimited horizon", async () => {
    expect(await run()).toMatchObject({ created: 16 });
    setHorizon(null);
    expect(await run()).toMatchObject({ created: 0, updated: 0, cancelled: 0 });
  });

  it("cancels sent events beyond a smaller horizon with the horizon text and invites them again later", async () => {
    await run(); // 16 events with the default of 3 months
    const late = rowsOf("2026-11-28").map((r) => r.eventId!);
    setHorizon(1);
    expect(await run()).toMatchObject({ created: 0, updated: 0, cancelled: 10 }); // Nov 28 … Dec 26: 5 duties × 2
    for (const id of late) expect(graph.cancelComments.get(id)).toBe("horizont:1");
    expect(rowsOf("2026-11-21").every((r) => r.state === "active")).toBe(true);

    // 2026-11-01: the limit is 2026-12-01, so Nov 28 comes back with fresh events.
    expect(await run(new Date(2026, 10, 1, 12, 0))).toMatchObject({ created: 2, cancelled: 0 });
    expect(rowsOf("2026-11-28").every((r) => r.state === "active" && !late.includes(r.eventId!))).toBe(true);
  });

  it("uses the normal text when an event drops for another reason", async () => {
    setHorizon(1);
    await run();
    const shiftId = s.duty("2026-11-07");
    const [, h1] = s.holders(shiftId);
    const oldEvent = db.select().from(outlookEvents).where(eq(outlookEvents.eventKey, `${shiftId}:${h1}`)).get()!.eventId!;
    db.update(shiftSignups).set({ userId: s.m4 }).where(and(eq(shiftSignups.shiftId, shiftId), eq(shiftSignups.userId, h1))).run();
    await run();
    expect(graph.cancelComments.get(oldEvent)).toBe("entfällt");
  });

  it("uses the normal text for an event beyond the limit that drops for another reason", async () => {
    await run(); // default of 3 months: every event exists
    const shiftId = s.duty("2026-12-05");
    const [h0, h1] = s.holders(shiftId);
    const eventOf = (userId: string) => db.select().from(outlookEvents).where(eq(outlookEvents.eventKey, `${shiftId}:${userId}`)).get()!.eventId!;
    const oldEvent = eventOf(h1);
    const otherEvent = eventOf(h0);
    setHorizon(1); // 2026-12-05 is beyond the limit of 2026-11-22
    db.update(shiftSignups).set({ userId: s.m4 }).where(and(eq(shiftSignups.shiftId, shiftId), eq(shiftSignups.userId, h1))).run();
    await run();
    expect(graph.cancelComments.get(oldEvent)).toBe("entfällt");
    expect(graph.cancelComments.get(otherEvent)).toBe("horizont:1");
  });

  it("clears the failure of a failed horizon cancel when the event comes back unchanged", async () => {
    await run();
    setHorizon(1);
    graph.failures.push(new Error("boom"));
    await run(); // one of the cancels fails and keeps its row active with the error
    const failed = db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, s.rotation.id)).all().filter((r) => r.lastError);
    expect(failed).toHaveLength(1);
    setHorizon(3);
    resetBackoff(s.rotation.id);
    expect(await run()).toMatchObject({ updated: 1, created: 9, cancelled: 0 }); // the failed row is re-upserted, the 9 cancelled ones are created again
    const row = db.select().from(outlookEvents).where(eq(outlookEvents.eventKey, failed[0].eventKey)).get()!;
    expect(row).toMatchObject({ state: "active", lastError: null, attempts: 0, nextAttemptAt: null });
  });

  it("moves the limit only on Mondays (weekly) and on the 1st (monthly)", async () => {
    setHorizon(1, "weekly"); // Monday 2026-10-19 + 1 month = 2026-11-19
    expect(await run()).toMatchObject({ created: 4 }); // Nov 7, 14
    setHorizon(1, "monthly"); // end of November
    expect(await run()).toMatchObject({ created: 4, cancelled: 0 }); // Nov 21, 28
  });

  it("applies to Schließeinträge and Dienstfreie by their own date, not to vacations", async () => {
    db.update(rotations).set({ dayOffEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
    db.transaction((tx) => reconcileRotation(tx, s.rotation.id, now));
    const closedShift = s.duty("2026-12-05");
    db.update(rotationDuties).set({ kind: "closed" }).where(eq(rotationDuties.shiftId, closedShift)).run();
    const [v] = db
      .insert(vacations)
      .values({ userId: s.m1, startDate: "2027-06-01", endDate: "2027-06-04", status: "approved", requestedBy: s.m1 })
      .returning()
      .all();
    setHorizon(1);

    const skipped: HorizonSkips = new Map();
    const places = loadDesiredPlaces(now, s.rotation.id, skipped);
    expect(places.every((p) => p.date <= "2026-11-22")).toBe(true);
    expect(places.some((p) => p.key.startsWith("dayoff:"))).toBe(true);
    expect(skipped.get(closedShift)).toBe(1);
    const lateDayOffs = db
      .select()
      .from(dayOffs)
      .where(eq(dayOffs.rotationId, s.rotation.id))
      .all()
      .filter((d) => d.shiftId && d.date && d.date > "2026-11-22" && ["standard", "moved", "agreed"].includes(d.status));
    expect(lateDayOffs.length).toBeGreaterThan(0);
    for (const d of lateDayOffs) expect(skipped.get(dayOffKey(d.id, d.userId))).toBe(1);
    expect(loadDesiredPlaces(now).some((p) => p.key === `vacation:${v.id}`)).toBe(true);
  });
});
