// [fork] SPEC 12.55: "office@ abgleichen" routes – site admins only, Outlook configured, preview then confirmed start.
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import { GET as status, POST as start } from "@/app/api/admin/outlook/cleanup/route";
import { GET as preview } from "@/app/api/admin/outlook/cleanup/preview/route";
import { GRAPH_TIME_ZONE } from "@/lib/outlook/desired";
import { outlookCleanupEvents, outlookCleanupRuns } from "@/lib/outlook/schema";
import { now } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";
import { createUser, setRole } from "@/tests/helpers/seed";

const hoisted = vi.hoisted(() => ({ userId: null as string | null, graph: null as unknown }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (hoisted.userId ? { id: hoisted.userId } : null) }));
vi.mock("@/lib/outlook/graph-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/outlook/graph-client")>()),
  graphClientFor: () => hoisted.graph,
}));

const URL_BASE = "http://localhost/api/admin/outlook/cleanup";
const get = () => status(new NextRequest(URL_BASE));
const scan = () => preview(new NextRequest(`${URL_BASE}/preview`));
const post = (body: unknown) => start(new NextRequest(URL_BASE, { method: "POST", body: JSON.stringify(body) }));

const orphan = (id: string, attendeeCount = 2) => ({
  id,
  iCalUId: null,
  subject: `Alt ${id}`,
  start: { dateTime: "2026-11-21T00:00:00.0000000", timeZone: GRAPH_TIME_ZONE },
  isAllDay: true,
  isCancelled: false,
  isOrganizer: true,
  transactionId: `tx-${id}`,
  attendeeCount,
  marked: true,
  body: "",
});

describe("office@ cleanup routes", () => {
  let graph: FakeGraph;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    db.delete(outlookCleanupEvents).run();
    db.delete(outlookCleanupRuns).run();
    graph = new FakeGraph();
    hoisted.graph = graph;
    // The worker keeps its client in global state; start every test with this one.
    (globalThis as { __bettershiftOutlookWorker?: { client: unknown } }).__bettershiftOutlookWorker!.client = null;
    vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
    vi.stubEnv("OUTLOOK_DRY_RUN", "true");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("is for site admins only and needs Outlook", async () => {
    hoisted.userId = null;
    expect((await get()).status).toBe(401);
    expect((await scan()).status).toBe(401);
    expect((await post({ eventIds: ["x"] })).status).toBe(401);

    hoisted.userId = createUser("Normal");
    expect((await get()).status).toBe(403);
    expect((await scan()).status).toBe(403);
    expect((await post({ eventIds: ["x"] })).status).toBe(403);
    expect(graph.calls).toEqual([]);

    const admin = createUser("Admin");
    setRole(admin, "admin");
    hoisted.userId = admin;
    vi.stubEnv("OUTLOOK_ORGANIZER", "");
    const res = await scan();
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "outlookNotConfigured" });
    vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
    expect(await (await get()).json()).toEqual({ dryRun: true, progress: null });
  });

  it("previews, then queues only what was shown and is still an orphan, and audits the start", async () => {
    const admin = createUser("Chefin");
    setRole(admin, "superadmin");
    hoisted.userId = admin;
    graph.extraEvents.push(orphan("a"), orphan("b", 0));

    const res = await scan();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      events: [
        { id: "a", date: "2026-11-21", subject: "Alt a", attendees: 2 },
        { id: "b", date: "2026-11-21", subject: "Alt b", attendees: 0 },
      ],
    });

    expect((await post({ eventIds: [] })).status).toBe(400);
    expect((await post({ eventIds: [1] })).status).toBe(400);
    expect((await post({ eventIds: ["unknown"] })).status).toBe(409); // nothing left to cancel

    const started = await post({ eventIds: ["a", "unknown"] }); // b was not confirmed
    expect(started.status).toBe(202);
    const { runId, count } = await started.json();
    expect(count).toBe(1);
    expect(db.select().from(outlookCleanupEvents).all().map((i) => [i.eventId, i.state])).toEqual([["a", "pending"]]);
    expect((await post({ eventIds: ["b"] })).status).toBe(409); // one run at a time
    expect(await (await get()).json()).toMatchObject({ progress: { runId, total: 1, pending: 1 } });

    const log = db.select().from(auditLogs).where(eq(auditLogs.action, "admin.outlook_cleanup.start")).all().at(-1)!;
    expect(log.userId).toBe(admin);
    expect(JSON.parse(log.metadata!)).toEqual({ runId, count: 1, dropped: 1, dryRun: true });
  });
});
