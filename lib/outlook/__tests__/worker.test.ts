import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import { GraphError } from "@/lib/outlook/graph-client";
import { getMailTranslator } from "@/lib/notify/translator";
import { isFullRunDue, outlookWorker, syncTexts } from "@/lib/outlook/worker";
import { rotations } from "@/lib/rotation/schema";
import { seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

// The worker builds its client through graphClientFor; hand it the shared FakeGraph instead.
const hoisted = vi.hoisted(() => ({ graph: null as unknown, syncRuns: 0 }));
vi.mock("@/lib/outlook/graph-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/outlook/graph-client")>()),
  graphClientFor: () => hoisted.graph,
}));

// Every run reports that the call limit cut it short; the worker must not answer with an immediate rerun.
vi.mock("@/lib/outlook/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/outlook/sync")>()),
  syncOutlook: async (...args: Parameters<typeof import("@/lib/outlook/sync").syncOutlook>) => {
    hoisted.syncRuns += 1;
    const result = await (await importOriginal<typeof import("@/lib/outlook/sync")>()).syncOutlook(...args);
    return { ...result, remaining: 5 };
  },
}));

describe("isFullRunDue", () => {
  it("runs once per day from 03:00 local time", () => {
    expect(isFullRunDue(null, new Date(2026, 10, 7, 2, 59))).toBe(false);
    expect(isFullRunDue(null, new Date(2026, 10, 7, 3, 0))).toBe(true);
    expect(isFullRunDue("2026-11-07", new Date(2026, 10, 7, 23, 0))).toBe(false);
    expect(isFullRunDue("2026-11-06", new Date(2026, 10, 7, 4, 0))).toBe(true);
  });
});

describe("outlookWorker", () => {
  afterEach(() => {
    outlookWorker.stop();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("does not start and ignores kicks without configuration", () => {
    expect(() => {
      outlookWorker.start();
      outlookWorker.kick();
      outlookWorker.stop();
    }).not.toThrow();
  });

  it("pauses after a rejected login and ignores kicks during the pause", async () => {
    const s = await seedDuties();
    db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
    const graph = new FakeGraph();
    graph.failures.push(new GraphError(401, "bad"));
    hoisted.graph = graph;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
    vi.stubEnv("OUTLOOK_DRY_RUN", "true");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });

    const authRows = () => db.select().from(auditLogs).where(eq(auditLogs.action, "outlook.auth_failed")).all();
    outlookWorker.start();
    await vi.waitFor(() => expect(authRows()).toHaveLength(1));
    expect(graph.calls).toHaveLength(1);

    // Paused: the debounced run starts but must not reach Graph.
    const callsBefore = [...graph.calls];
    outlookWorker.kick();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(graph.calls).toEqual(callsBefore);
    expect(authRows()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1); // the kick timer fired; only the interval is left
  });
});

describe("outlookWorker pacing", () => {
  afterEach(() => {
    outlookWorker.stop();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("leaves what a limited run did not reach to the next interval tick", async () => {
    hoisted.graph = new FakeGraph();
    hoisted.syncRuns = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
    vi.stubEnv("OUTLOOK_DRY_RUN", "true");
    vi.stubEnv("OUTLOOK_SYNC_INTERVAL_SECONDS", "60");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    // The pause of the previous test lives in the shared worker state.
    (globalThis as { __bettershiftOutlookWorker?: { pausedUntil: number } }).__bettershiftOutlookWorker!.pausedUntil = 0;

    outlookWorker.start();
    await vi.waitFor(() => expect(hoisted.syncRuns).toBe(1));
    await vi.advanceTimersByTimeAsync(50_000); // far beyond the kick debounce, still inside the interval
    expect(hoisted.syncRuns).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000); // the tick at 60 s
    await vi.waitFor(() => expect(hoisted.syncRuns).toBe(2));
  });
});

describe("syncTexts", () => {
  it("names the horizon in the cancel text of an event beyond it (SPEC 12.47)", async () => {
    const { t } = await getMailTranslator();
    const texts = syncTexts(t, "https://bettershift.example");
    expect(texts.horizonCancelComment!(1)).toBe(
      "Dieser Termin wird automatisch neu eingeladen, sobald er weniger als 1 Monat entfernt ist. Bis dahin findest du ihn im BetterShift-Kalender und im Kalender-Feed."
    );
    expect(texts.horizonCancelComment!(3)).toContain("weniger als 3 Monate entfernt");
    expect(texts.cancelComment).toBe("Dieser Termin entfällt für dich – der Platz wurde getauscht, umbesetzt oder der Dienst gestrichen.");
  });
});
