// [fork] Kalender-Schalter Urlaub (SPEC 12.45).
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import { GET, PUT } from "@/app/api/calendars/[id]/vacation-settings/route";
import { isVacationCalendar } from "@/lib/vacation/calendars";
import { seedTeam } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const put = (id: string, body: unknown) =>
  PUT(new NextRequest(`http://localhost/api/calendars/${id}/vacation-settings`, { method: "PUT", body: JSON.stringify(body) }), ctx(id));

describe("calendar vacation setting route", () => {
  it("lets the owner switch Urlaub on and reads it back", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 1 });
    session.userId = ownerId;
    const res = await put(calendarId, { enabled: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: true, hasRotation: false });
    expect(isVacationCalendar(calendarId)).toBe(true);
    const read = await GET(new NextRequest(`http://localhost/api/calendars/${calendarId}/vacation-settings`), ctx(calendarId));
    expect(await read.json()).toEqual({ enabled: true, hasRotation: false });
  });

  it("refuses a member without calendar settings rights and rejects a bad body", async () => {
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 1 });
    session.userId = memberIds[0];
    expect((await put(calendarId, { enabled: true })).status).toBe(403);
    session.userId = ownerId;
    expect((await put(calendarId, { enabled: "yes" })).status).toBe(400);
    expect((await put(crypto.randomUUID(), { enabled: true })).status).toBe(404);
  });

  it("checks the session before telling whether a calendar exists", async () => {
    session.userId = null;
    expect((await put(crypto.randomUUID(), { enabled: true })).status).toBe(403);
    const read = await GET(new NextRequest("http://localhost/api/calendars/x/vacation-settings"), ctx(crypto.randomUUID()));
    expect(read.status).toBe(403);
  });

  it("writes an audit entry for each switch", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 0 });
    session.userId = ownerId;
    await put(calendarId, { enabled: true });
    await put(calendarId, { enabled: false });
    const logs = db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, calendarId), eq(auditLogs.action, "calendar.vacation_toggled")))
      .all();
    expect(logs.map((l) => ({ userId: l.userId, resourceType: l.resourceType, ...JSON.parse(l.metadata!) }))).toEqual([
      { userId: ownerId, resourceType: "calendar", calendarId, calendarName: "Team", enabled: true },
      { userId: ownerId, resourceType: "calendar", calendarId, calendarName: "Team", enabled: false },
    ]);
  });
});
