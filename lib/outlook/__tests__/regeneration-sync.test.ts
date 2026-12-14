// [fork] SPEC 12.54: after a rotation is regenerated, office@ cancels what BetterShift no longer has before it creates
// anything new, and ends up showing exactly what BetterShift has.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { outlookEvents } from "@/lib/outlook/schema";
import { loadDesiredPlaces, syncOutlook } from "@/lib/outlook/sync";
import { runGeneration } from "@/lib/rotation/service";
import { rotations } from "@/lib/rotation/schema";
import { setVacationTeamOutlook } from "@/lib/vacation/calendars";
import { vacations } from "@/lib/vacation/schema";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

const activeRows = () => db.select().from(outlookEvents).where(eq(outlookEvents.state, "active")).all();

/** Events office@ still shows as not cancelled. */
const liveEventIds = (graph: FakeGraph) => [...graph.events.values()].filter((e) => !e.isCancelled).map((e) => e.id).sort();

async function regeneratedSetup() {
  // The database lives per file: leave earlier tests' rotations, vacations and events out.
  db.delete(outlookEvents).run();
  db.delete(vacations).run();
  db.update(rotations).set({ outlookEnabled: false }).run();
  const s = await seedDuties();
  db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
  setVacationTeamOutlook(s.team.calendarId, true); // many invitations per entry, as in production
  const graph = new FakeGraph();
  const options = { renderBody: () => "<p>b</p>", cancelComment: "entfällt" };
  await syncOutlook(graph, now, { ...options, limit: 10_000 });
  expect(liveEventIds(graph).length).toBeGreaterThan(0);

  // m0 goes on vacation for November; the rotation is regenerated around it.
  db.insert(vacations).values({ userId: s.m0, startDate: "2026-11-01", endDate: "2026-11-30", status: "approved" }).run();
  await runGeneration(s.rotation.id, "2026-11-02", "2026-12-27", s.team.ownerId, now);
  return { s, graph, options };
}

describe("syncOutlook after a regenerated rotation", () => {
  it("cancels the events of entries that are gone before it creates new ones, nearest first", async () => {
    const { graph, options } = await regeneratedSetup();
    const wanted = new Set(loadDesiredPlaces(now).map((p) => p.key));
    const stale = activeRows().filter((r) => !wanted.has(r.eventKey) && r.startsAt > now);
    expect(stale.length).toBeGreaterThan(0);

    graph.calls = [];
    // A limit smaller than the whole wave, but enough for the cancels.
    const result = await syncOutlook(graph, now, { ...options, limit: stale.length + 1 });
    expect(result.cancelled).toBe(stale.length);
    expect(result.remaining).toBeGreaterThan(0);
    const cancelled = graph.calls.filter((c) => c.startsWith("cancel:") || c.startsWith("delete:"));
    expect(cancelled).toHaveLength(stale.length);
    expect(graph.calls.slice(0, stale.length)).toEqual(cancelled);
    // Nearest first.
    const byId = new Map(stale.map((r) => [r.eventId!, r.startsAt.getTime()]));
    const order = cancelled.map((c) => byId.get(c.slice(c.indexOf(":") + 1))!);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const row of stale) expect(graph.events.get(row.eventId!)?.isCancelled ?? true).toBe(true);
  });

  it("never lets a run's limit starve a cancel", async () => {
    const { graph, options } = await regeneratedSetup();
    const wanted = new Set(loadDesiredPlaces(now).map((p) => p.key));
    const stale = activeRows().filter((r) => !wanted.has(r.eventKey) && r.startsAt > now);
    await syncOutlook(graph, now, { ...options, limit: 1 });
    // The single call went to a cancel, not to one of the many creates and updates.
    expect(graph.calls.at(-1)).toMatch(/^(cancel|delete):/);
    expect(stale.length).toBeGreaterThan(1);
  });

  it("ends with office@ showing exactly what BetterShift has", async () => {
    const { graph, options } = await regeneratedSetup();
    for (let i = 0; i < 100; i++) {
      const result = await syncOutlook(graph, now, { ...options, limit: 30 });
      if (result.remaining === 0) break;
    }
    const places = loadDesiredPlaces(now);
    const rows = new Map(activeRows().map((r) => [r.eventKey, r]));
    const expected = places.map((p) => rows.get(p.key)?.eventId).filter(Boolean);
    expect(expected).toHaveLength(places.length);
    expect(liveEventIds(graph)).toEqual([...expected].sort());
  });
});
