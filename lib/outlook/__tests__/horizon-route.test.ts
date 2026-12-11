// [fork] Outlook-Horizont route (SPEC 12.47).
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import { GET, PUT } from "@/app/api/rotations/[id]/outlook/horizon/route";
import { outlookEvents } from "@/lib/outlook/schema";
import { rotations } from "@/lib/rotation/schema";
import { getRotation } from "@/lib/rotation/service";
import { seedDuties } from "@/lib/swap/__tests__/fixtures";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const url = (id: string, query = "") => `http://localhost/api/rotations/${id}/outlook/horizon${query}`;
const put = (id: string, body: unknown) => PUT(new NextRequest(url(id), { method: "PUT", body: JSON.stringify(body) }), ctx(id));
const get = (id: string, query: string) => GET(new NextRequest(url(id, query)), ctx(id));
const enable = (id: string) => db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, id)).run();
const DAY_MS = 86_400_000;

describe("Outlook horizon route", () => {
  it("saves months and cadence for a manager while Outlook is on and audits each change", async () => {
    const s = await seedDuties();
    session.userId = s.team.ownerId;
    expect((await put(s.rotation.id, { months: 2, cadence: "weekly" })).status).toBe(409); // Outlook still off
    enable(s.rotation.id);
    const res = await put(s.rotation.id, { months: 2, cadence: "weekly" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ horizonMonths: 2, horizonCadence: "weekly" });
    expect(getRotation(s.rotation.id)).toMatchObject({ outlookHorizonMonths: 2, outlookHorizonCadence: "weekly" });
    expect((await put(s.rotation.id, { months: null, cadence: "daily" })).status).toBe(200);
    expect(getRotation(s.rotation.id)?.outlookHorizonMonths).toBeNull();

    const logs = db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, s.rotation.id), eq(auditLogs.action, "outlook.horizon_changed")))
      .all();
    const base = { rotationName: "Samstagsdienst", calendarId: s.team.calendarId, calendarName: "Team", cancelCount: 0 };
    expect(logs.map((l) => ({ userId: l.userId, resourceType: l.resourceType, ...JSON.parse(l.metadata!) }))).toEqual([
      { userId: s.team.ownerId, resourceType: "rotation", ...base, months: 2, cadence: "weekly", previousMonths: 3, previousCadence: "daily" },
      { userId: s.team.ownerId, resourceType: "rotation", ...base, months: null, cadence: "daily", previousMonths: 2, previousCadence: "weekly" },
    ]);
  });

  it("rejects invalid values and anyone without the right", async () => {
    const s = await seedDuties();
    enable(s.rotation.id);
    session.userId = s.team.ownerId;
    const invalid = [{ months: 0, cadence: "daily" }, { months: 25, cadence: "daily" }, { months: 1.5, cadence: "daily" }, { months: "3", cadence: "daily" }, { months: 3, cadence: "yearly" }, { months: 3 }];
    for (const body of invalid) expect((await put(s.rotation.id, body)).status).toBe(400);
    expect((await get(s.rotation.id, "?months=0&cadence=daily")).status).toBe(400);
    expect((await get(s.rotation.id, "?cadence=daily")).status).toBe(400);
    expect((await put(crypto.randomUUID(), { months: 3, cadence: "daily" })).status).toBe(404);

    session.userId = s.team.memberIds[0];
    expect((await put(s.rotation.id, { months: 3, cadence: "daily" })).status).toBe(403);
    expect((await get(s.rotation.id, "?months=1&cadence=daily")).status).toBe(403);
    session.userId = null;
    expect((await put(crypto.randomUUID(), { months: 3, cadence: "daily" })).status).toBe(403); // session before existence
  });

  describe("preview", () => {
    // The route calls new Date(); only Date is faked so timers and the DB stay real.
    const NOW = new Date(2026, 5, 15, 12, 0, 0);
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
    });
    afterEach(() => vi.useRealTimers());

    it("previews how many invitations a horizon cancels", async () => {
      const s = await seedDuties();
      enable(s.rotation.id);
      session.userId = s.team.ownerId;
      const add = (key: string, days: number, extra: Partial<typeof outlookEvents.$inferInsert> = {}) =>
        db
          .insert(outlookEvents)
          .values({ eventKey: key, shiftId: key, userId: s.m0, rotationId: s.rotation.id, eventId: `ev-${key}`, state: "active", startsAt: new Date(Date.now() + days * DAY_MS), ...extra })
          .run();
      const k = crypto.randomUUID();
      add(`${k}-a`, 10);
      add(`${k}-b`, 100);
      add(`${k}-c`, 400);
      add(`${k}-d`, 400, { state: "cancelled" });
      add(`${k}-e`, 400, { userId: null }); // Schließtermin: deleted without a mail
      const preview = async (query: string) => (await get(s.rotation.id, query)).json();
      expect(await preview("?months=1&cadence=daily")).toMatchObject({ cancelCount: 2 });
      expect(await preview("?months=12&cadence=daily")).toMatchObject({ cancelCount: 1 });
      expect(await preview("?months=unlimited&cadence=daily")).toEqual({ horizonEnd: null, cancelCount: 0 });
    });
  });
});
