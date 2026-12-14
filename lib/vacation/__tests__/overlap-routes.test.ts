// [fork] SPEC 12.56: routes for Diensttausch requests and Ersatz/Rücktausch decisions.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { outlookEvents } from "@/lib/outlook/schema";
import { placeKey } from "@/lib/outlook/desired";
import { POST as approveRoute } from "@/app/api/vacations/[id]/approve/route";
import { POST as requestSwapRoute } from "@/app/api/vacations/[id]/request-swap/route";
import { previewAction } from "@/lib/vacation/replan";
import { requestVacation } from "@/lib/vacation/service";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
const SATURDAYS = ["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05"];

async function pendingOverOwnDuty() {
  const s = await seedDuties();
  const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
  const v = await requestVacation(s.m0, { startDate: own, endDate: own, startTime: null, endTime: null, note: null }, now);
  return { s, v };
}

describe("overlap routes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  it("request-swap: only the Verwaltung of the person", async () => {
    const { s, v } = await pendingOverOwnDuty();
    session.userId = s.m0;
    expect((await requestSwapRoute(post(`/api/vacations/${v.id}/request-swap`), ctx(v.id))).status).toBe(403);
    session.userId = s.team.ownerId;
    const res = await requestSwapRoute(post(`/api/vacations/${v.id}/request-swap`), ctx(v.id));
    expect(res.status).toBe(200);
    expect((await res.json()).swapRequestedBy).toBe(s.team.ownerId);
  });

  it("approve answers 409 sentAffected with the names, then approves with confirmSent", async () => {
    const { s, v } = await pendingOverOwnDuty();
    const { assignments } = await previewAction({ kind: "approve", vacationId: v.id }, now);
    const [a] = assignments;
    db.insert(outlookEvents)
      .values({ eventKey: placeKey(a.counterShiftId, a.substituteId), shiftId: a.counterShiftId, userId: a.substituteId, eventId: "dry-x", state: "active", startsAt: new Date() })
      .run();
    session.userId = s.team.ownerId;
    const refused = await approveRoute(post(`/api/vacations/${v.id}/approve`, { assignments }), ctx(v.id));
    expect(refused.status).toBe(409);
    const body = await refused.json();
    expect(body.error).toBe("sentAffected");
    expect(body.details[0].userId).toBe(a.substituteId);
    const ok = await approveRoute(post(`/api/vacations/${v.id}/approve`, { assignments, confirmSent: true }), ctx(v.id));
    expect(ok.status).toBe(200);
    expect((await ok.json()).status).toBe("approved");
  });
});
