// [fork] SPEC 12.55: "office@ abgleichen" – identification, orphan detection, queue and pacing.
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import {
  cleanupProgress,
  enqueueCleanup,
  findOrphans,
  isBetterShiftEvent,
  processCleanupQueue,
  scanOrphans,
  type ProtectedRefs,
} from "@/lib/outlook/cleanup";
import { GRAPH_TIME_ZONE } from "@/lib/outlook/desired";
import { GraphError, type ListedEvent } from "@/lib/outlook/graph-client";
import { outlookCleanupEvents, outlookCleanupRuns, outlookEvents } from "@/lib/outlook/schema";
import { syncOutlook } from "@/lib/outlook/sync";
import { rotations } from "@/lib/rotation/schema";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

const APP = "https://shift.firma.at";
const body = `<p>Dieser Termin wird von BetterShift verwaltet.</p><p><a href="${APP}/swaps">Zur Tauschbörse</a></p>`;

const listed = (id: string, extra: Partial<ListedEvent> = {}): ListedEvent => ({
  id,
  iCalUId: `uid-${id}`,
  subject: `Termin ${id}`,
  start: { dateTime: "2026-11-21T00:00:00.0000000", timeZone: GRAPH_TIME_ZONE },
  isAllDay: true,
  isCancelled: false,
  isOrganizer: true,
  transactionId: `tx-${id}`,
  attendeeCount: 1,
  marked: false,
  body,
  ...extra,
});
const noRefs = (): ProtectedRefs => ({ eventIds: new Set(), icalUids: new Set(), transactionIds: new Set() });

describe("isBetterShiftEvent", () => {
  it("accepts the marker, or a transaction id together with a link to this instance", () => {
    expect(isBetterShiftEvent(listed("a", { marked: true, transactionId: null, body: "" }), APP)).toBe(true);
    expect(isBetterShiftEvent(listed("b"), APP)).toBe(true);
    expect(isBetterShiftEvent(listed("c", { body: body.toUpperCase() }), APP)).toBe(true);
  });

  it("never claims foreign appointments", () => {
    expect(isBetterShiftEvent(listed("a", { transactionId: null }), APP)).toBe(false); // made in Outlook
    expect(isBetterShiftEvent(listed("b", { transactionId: "  " }), APP)).toBe(false);
    expect(isBetterShiftEvent(listed("c", { body: "<p>Teambesprechung</p>" }), APP)).toBe(false); // another app's transaction id
    expect(isBetterShiftEvent(listed("d", { body: body.replace(APP, "https://other.example") }), APP)).toBe(false);
    expect(isBetterShiftEvent(listed("e", { isOrganizer: false, marked: true }), APP)).toBe(false); // office@ only invited
    expect(isBetterShiftEvent(listed("f", { isCancelled: true, marked: true }), APP)).toBe(false);
  });
});

describe("findOrphans", () => {
  const at = new Date(2026, 10, 20, 12, 0);

  it("skips events a live row owns by id, iCalUId or pending transaction id, and begun ones", () => {
    const refs = noRefs();
    refs.eventIds.add("own-id");
    refs.icalUids.add("uid-own-uid");
    refs.transactionIds.add("tx-in-flight");
    const events = [
      listed("own-id"),
      listed("own-uid"),
      listed("in-flight"),
      listed("begun", { start: { dateTime: "2026-11-20T00:00:00.0000000", timeZone: GRAPH_TIME_ZONE } }),
      listed("later", { start: { dateTime: "2026-12-05T00:00:00.0000000", timeZone: GRAPH_TIME_ZONE }, attendeeCount: 0 }),
      listed("orphan"),
      listed("orphan"), // the same event on two pages
      listed("foreign", { transactionId: null }),
    ];
    events[2] = { ...events[2], transactionId: "tx-in-flight" };
    const orphans = findOrphans(events, refs, APP, at);
    expect(orphans.map((o) => [o.eventId, o.date, o.attendeeCount])).toEqual([
      ["orphan", "2026-11-21", 1],
      ["later", "2026-12-05", 0],
    ]);
  });
});

describe("office@ cleanup with the sync", () => {
  let s: Awaited<ReturnType<typeof seedDuties>>;
  let graph: FakeGraph;
  const texts = { renderBody: () => body, cancelComment: "entfällt" };
  const sync = (limit?: number, at: Date = now) =>
    syncOutlook(graph, at, { ...texts, limit, afterCancels: (budget) => processCleanupQueue(graph, at, budget, "gibt es nicht mehr") });

  beforeEach(async () => {
    db.delete(outlookCleanupEvents).run();
    db.delete(outlookCleanupRuns).run();
    // Earlier tests' rows would be cancelled by this test's sync runs: start every test without them.
    db.delete(outlookEvents).run();
    db.update(rotations).set({ outlookEnabled: false }).run();
    s = await seedDuties();
    db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
    graph = new FakeGraph();
    expect((await sync(100)).created).toBe(16);
  });

  it("finds stale, duplicate and lost-row events and leaves everything else alone", async () => {
    const shiftId = s.duty("2026-11-14");
    const lostRow = db.select().from(outlookEvents).where(eq(outlookEvents.shiftId, shiftId)).all()[0];
    // The row was marked cancelled, but the event survived in office@.
    db.update(outlookEvents).set({ state: "cancelled" }).where(eq(outlookEvents.eventKey, lostRow.eventKey)).run();
    graph.extraEvents.push(
      listed("old-duty"), // from before the regeneration, unmarked
      listed("duplicate", { marked: true, transactionId: "tx-dup", start: { dateTime: "2026-11-07T00:00:00.0000000", timeZone: GRAPH_TIME_ZONE } }),
      listed("closure", { attendeeCount: 0, start: { dateTime: "2026-11-28T00:00:00.0000000", timeZone: GRAPH_TIME_ZONE } }),
      listed("meeting", { transactionId: null }), // somebody's own appointment in office@
      listed("invited", { isOrganizer: false, marked: true })
    );

    const { orphans, scanned } = await scanOrphans(graph, now, APP);
    expect(scanned).toBe(21);
    expect(orphans.map((o) => o.eventId)).toEqual(["duplicate", lostRow.eventId, "old-duty", "closure"]);
  });

  it("cancels the queue within the sync's call limit, after the sync's own cancels, and logs the result", async () => {
    graph.extraEvents.push(listed("a"), listed("b"), listed("closure", { attendeeCount: 0 }));
    // One cancel of the sync itself: an active row nothing wants any more.
    const stale = db.select().from(outlookEvents).where(eq(outlookEvents.shiftId, s.duty("2026-12-26"))).all()[0];
    const { orphans } = await scanOrphans(graph, now, APP);
    expect(orphans.map((o) => o.eventId).sort()).toEqual(["a", "b", "closure"]); // the stale row stays with the sync
    db.update(outlookEvents).set({ eventKey: `${stale.eventKey}-gone` }).where(eq(outlookEvents.eventKey, stale.eventKey)).run();

    const runId = enqueueCleanup(orphans, null, now);
    graph.calls = [];
    await sync(2);
    expect(graph.calls).toEqual([`cancel:${stale.eventId}`, "cancel:a"]);
    expect(cleanupProgress()).toMatchObject({ runId, total: 3, pending: 2, cancelled: 1, finishedAt: null });

    graph.calls = [];
    await sync(2);
    expect(graph.calls).toEqual(["cancel:b", "cancel:closure", "delete:closure"]); // no attendees: deleted
    expect(graph.cancelComments.get("a")).toBe("gibt es nicht mehr");
    const progress = cleanupProgress()!;
    expect(progress).toMatchObject({ total: 3, pending: 0, cancelled: 3, failed: 0 });
    expect(progress.finishedAt).not.toBeNull();
    const logs = db.select().from(auditLogs).where(eq(auditLogs.resourceId, runId)).all();
    expect(logs.map((l) => [l.action, JSON.parse(l.metadata!)])).toEqual([
      ["outlook.cleanup_finished", { runId, total: 3, cancelled: 3, skipped: 0, failed: 0 }],
    ]);
  });

  it("waits for Retry-After when throttled, stops on a rejected login and skips what is already gone", async () => {
    graph.extraEvents.push(listed("a"), listed("b"));
    const { orphans } = await scanOrphans(graph, now, APP);
    enqueueCleanup([...orphans, { ...orphans[0], eventId: "gone" }], null, now);

    graph.failures.push(new GraphError(429, "429 throttled", 120_000));
    expect(await processCleanupQueue(graph, now, 30, "x")).toEqual({ used: 1, authError: null });
    const throttled = db.select().from(outlookCleanupEvents).where(eq(outlookCleanupEvents.state, "pending")).all();
    expect(throttled).toHaveLength(3);
    expect(throttled.find((i) => i.nextAttemptAt)?.nextAttemptAt?.getTime()).toBe(now.getTime() + 120_000);

    graph.failures.push(new GraphError(401, "401 bad"));
    const later = new Date(now.getTime() + 60_000);
    expect(await processCleanupQueue(graph, later, 30, "x")).toEqual({ used: 1, authError: "401 bad" });

    const muchLater = new Date(now.getTime() + 180_000);
    expect((await processCleanupQueue(graph, muchLater, 30, "x")).used).toBe(3);
    expect(cleanupProgress()).toMatchObject({ cancelled: 2, skipped: 1, pending: 0 });
  });

  it("gives up after repeated errors and keeps the last one", async () => {
    graph.extraEvents.push(listed("a"));
    const { orphans } = await scanOrphans(graph, now, APP);
    enqueueCleanup(orphans, null, now);
    let at = now;
    for (let i = 0; i < 5; i++) {
      graph.failures.push(new GraphError(500, "500 boom"));
      await processCleanupQueue(graph, at, 30, "x");
      at = new Date(at.getTime() + 2 * 60 * 60_000);
    }
    expect(cleanupProgress()).toMatchObject({ failed: 1, pending: 0 });
    expect(db.select().from(outlookCleanupEvents).get()?.lastError).toBe("500 boom");
  });
});
