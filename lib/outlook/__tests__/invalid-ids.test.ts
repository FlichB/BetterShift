// [fork] Self-healing of stored event ids Graph cannot use: malformed ids (400 ErrorInvalidIdMalformed) and
// "dry-…" ids left over from OUTLOOK_DRY_RUN=true once the real client runs.
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { OutlookConfig } from "@/lib/outlook/config";
import { createDryRunClient, createGraphClient, GraphError, usableEventId } from "@/lib/outlook/graph-client";
import { outlookEvents } from "@/lib/outlook/schema";
import { syncOutlook, verifyOutlook } from "@/lib/outlook/sync";
import { rotations } from "@/lib/rotation/schema";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

const invalidId = () => new GraphError(400, "400 ErrorInvalidIdMalformed The Id is invalid.", null, "ErrorInvalidIdMalformed");

describe("GraphError", () => {
  it("reads Graph's error code and treats a malformed id as gone", async () => {
    const config: OutlookConfig = { tenantId: "t", clientId: "c", clientSecret: "s", organizer: "office@firma.at", intervalMs: 60_000, dryRun: false, appUrl: "https://x" };
    const responses = [
      new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 }),
      new Response(JSON.stringify({ error: { code: "ErrorInvalidIdMalformed", message: "Id is malformed." } }), { status: 400 }),
    ];
    const client = createGraphClient(config, (async () => responses.shift()!) as typeof fetch);
    expect(client.isDryRun).toBe(false);
    expect(await client.getEvent("broken")).toBeNull();

    expect(invalidId()).toMatchObject({ isInvalidId: true, isGone: true, isNotFound: false });
    expect(new GraphError(400, "400 ErrorInvalidRequest", null, "ErrorInvalidRequest").isGone).toBe(false);
    expect(new GraphError(404, "404").isGone).toBe(true);
  });

  it("tells dry-run ids apart per client", () => {
    expect(usableEventId({ isDryRun: false }, "dry-abc")).toBeNull();
    expect(usableEventId({ isDryRun: true }, "dry-abc")).toBe("dry-abc");
    expect(usableEventId({ isDryRun: false }, "AAMk")).toBe("AAMk");
    expect(usableEventId({ isDryRun: false }, null)).toBeNull();
    expect(createDryRunClient(() => {}).isDryRun).toBe(true);
  });
});

describe("sync and verify with unusable ids", () => {
  let s: Awaited<ReturnType<typeof seedDuties>>;
  let graph: FakeGraph;
  const run = () => syncOutlook(graph, now, { renderBody: () => "<p>b</p>", cancelComment: "entfällt", rotationId: s.rotation.id, limit: 100 });
  const rowsOf = () => db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, s.rotation.id)).all();
  const row = (key: string) => db.select().from(outlookEvents).where(eq(outlookEvents.eventKey, key)).get()!;

  beforeEach(async () => {
    s = await seedDuties();
    db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
    graph = new FakeGraph();
    expect((await run()).created).toBe(16);
  });

  it("verify clears a malformed id and the next sync creates the event again", async () => {
    const target = rowsOf()[0];
    graph.failures.push(invalidId()); // the first getEvent of the verify
    const rotationRows = new Set(rowsOf().map((r) => r.eventKey));
    const verified = await verifyOutlook(graph, now, s.rotation.id);
    expect(verified.authError).toBeNull();
    const cleared = rowsOf().filter((r) => r.eventId === null);
    expect(cleared).toHaveLength(1);
    expect(rotationRows.has(cleared[0].eventKey)).toBe(true);

    graph.calls = [];
    expect(await run()).toMatchObject({ created: 1, failures: [] });
    expect(row(cleared[0].eventKey).eventId).toMatch(/^ev-/);
    expect(target).toBeDefined();
  });

  it("an update with a malformed id creates a fresh event", async () => {
    const target = rowsOf()[0];
    db.update(outlookEvents).set({ fingerprint: "changed" }).where(eq(outlookEvents.eventKey, target.eventKey)).run();
    graph.failures.push(invalidId());
    graph.calls = [];
    expect(await run()).toMatchObject({ created: 1, updated: 0, failures: [] });
    expect(graph.calls[0]).toBe(`update:${target.eventId}`);
    expect(row(target.eventKey)).toMatchObject({ state: "active", lastError: null });
    expect(row(target.eventKey).eventId).not.toBe(target.eventId);
  });

  it("a cancel with a malformed id marks the row cancelled", async () => {
    const target = rowsOf()[0];
    db.update(outlookEvents).set({ eventKey: `${target.eventKey}-gone` }).where(eq(outlookEvents.eventKey, target.eventKey)).run();
    graph.failures.push(invalidId());
    const result = await run();
    expect(result.failures).toEqual([]);
    expect(row(`${target.eventKey}-gone`)).toMatchObject({ state: "cancelled", lastError: null });
    expect(graph.calls).not.toContain(`delete:${target.eventId}`);
  });

  it("dry-run ids count as no event under the real client", async () => {
    const [a, b] = rowsOf();
    db.update(outlookEvents).set({ eventId: "dry-a" }).where(eq(outlookEvents.eventKey, a.eventKey)).run();
    db.update(outlookEvents).set({ eventId: "dry-b", eventKey: `${b.eventKey}-gone` }).where(eq(outlookEvents.eventKey, b.eventKey)).run();

    graph.calls = [];
    const result = await run();
    // a: a fresh real event although its fingerprint still matches; b's dry event: no Graph call, only marked cancelled.
    expect(result).toMatchObject({ created: 2, cancelled: 1, failures: [] }); // b's key is wanted again too
    expect(graph.calls.some((c) => c.includes("dry-"))).toBe(false);
    expect(row(a.eventKey).eventId).toMatch(/^ev-/);
    expect(row(`${b.eventKey}-gone`).state).toBe("cancelled");

    // Verify forgets a dry id without asking Graph.
    db.update(outlookEvents).set({ eventId: "dry-c" }).where(eq(outlookEvents.eventKey, a.eventKey)).run();
    graph.calls = [];
    expect((await verifyOutlook(graph, now, s.rotation.id)).drifted).toBe(1);
    expect(graph.calls).not.toContain("get:dry-c");
    expect(row(a.eventKey).eventId).toBeNull();
  });

  it("the dry-run client keeps its own ids", async () => {
    const dry = createDryRunClient(() => {});
    db.update(outlookEvents).set({ eventId: "dry-x" }).where(eq(outlookEvents.rotationId, s.rotation.id)).run();
    // getEvent finds nothing in memory, so verify clears – but through the client, not by the id's spelling.
    const verified = await verifyOutlook(dry, now, s.rotation.id);
    expect(verified.drifted).toBe(16);
  });
});
