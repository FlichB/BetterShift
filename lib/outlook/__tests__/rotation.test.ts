import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { outlookEvents } from "@/lib/outlook/schema";
import { horizonCancelCount, outlookStatus, setOutlookEnabled, setOutlookHorizon } from "@/lib/outlook/rotation";
import { syncOutlook } from "@/lib/outlook/sync";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

let s: Awaited<ReturnType<typeof seedDuties>>;
beforeEach(async () => {
  vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
  vi.stubEnv("OUTLOOK_DRY_RUN", "true");
  s = await seedDuties();
});
afterEach(() => vi.unstubAllEnvs());

describe("outlookStatus", () => {
  it("counts pending, synced and failed events (one per Platz)", async () => {
    expect(setOutlookEnabled(s.rotation.id, true)).toBe(true);
    expect(outlookStatus(s.rotation.id, true, now)).toMatchObject({ configured: true, enabled: true, total: 16, synced: 0, pending: 16, failed: 0 });

    const graph = new FakeGraph();
    graph.failures.push(new Error("boom"));
    await syncOutlook(graph, now, { renderBody: () => "", cancelComment: "", rotationId: s.rotation.id });
    const status = outlookStatus(s.rotation.id, true, now);
    expect(status).toMatchObject({ total: 16, synced: 15, failed: 1, pending: 0 });
    expect(status.errors).toEqual([{ shiftId: s.duty("2026-11-07"), date: "2026-11-07", message: "boom" }]);
    expect(status.lastSyncedAt).toBe(now.toISOString());
  });

  it("lists a duty once when both of its Plätze fail", async () => {
    setOutlookEnabled(s.rotation.id, true);
    const graph = new FakeGraph();
    graph.failures.push(new Error("outage"), new Error("outage"));
    await syncOutlook(graph, now, { renderBody: () => "", cancelComment: "", rotationId: s.rotation.id });
    const status = outlookStatus(s.rotation.id, true, now);
    expect(status.failed).toBe(2); // events, not duties
    expect(status.errors).toEqual([{ shiftId: s.duty("2026-11-07"), date: "2026-11-07", message: "outage" }]);
  });

  it("reports an unknown rotation as not updated", () => {
    expect(setOutlookEnabled("nope", true)).toBe(false);
  });

  it("is unconfigured without env", () => {
    vi.unstubAllEnvs();
    expect(outlookStatus(s.rotation.id, false, now).configured).toBe(false);
    expect(db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, s.rotation.id)).all()).toEqual([]);
  });
});

describe("Outlook horizon of a rotation (SPEC 12.47)", () => {
  it("reports the limit and counts the invitations a smaller horizon cancels", async () => {
    setOutlookEnabled(s.rotation.id, true);
    expect(outlookStatus(s.rotation.id, true, now)).toMatchObject({ horizonMonths: 3, horizonCadence: "daily", horizonEnd: "2027-01-22", total: 16 });

    await syncOutlook(new FakeGraph(), now, { renderBody: () => "", cancelComment: "", rotationId: s.rotation.id });
    expect(horizonCancelCount(s.rotation.id, { months: 1, cadence: "daily" }, now)).toBe(10); // after 2026-11-22: 5 duties × 2
    expect(horizonCancelCount(s.rotation.id, { months: 1, cadence: "monthly" }, now)).toBe(8); // December: 4 duties × 2
    expect(horizonCancelCount(s.rotation.id, { months: 3, cadence: "daily" }, now)).toBe(0);
    expect(horizonCancelCount(s.rotation.id, { months: null, cadence: "daily" }, now)).toBe(0);

    // Rows without an event id or transaction id (reset by verifyOutlook, never created) cause no cancellation mail.
    db.update(outlookEvents).set({ eventId: null, transactionId: null }).where(eq(outlookEvents.shiftId, s.duty("2026-12-26"))).run();
    expect(horizonCancelCount(s.rotation.id, { months: 1, cadence: "daily" }, now)).toBe(8);

    expect(setOutlookHorizon(s.rotation.id, { months: 1, cadence: "monthly" })).toBe(true);
    expect(outlookStatus(s.rotation.id, true, now)).toMatchObject({ horizonMonths: 1, horizonCadence: "monthly", horizonEnd: "2026-11-30", total: 8 });
    expect(setOutlookHorizon(s.rotation.id, { months: null, cadence: "daily" })).toBe(true);
    expect(outlookStatus(s.rotation.id, true, now).horizonEnd).toBeNull();
    expect(setOutlookHorizon("nope", { months: 1, cadence: "daily" })).toBe(false);
  });
});
