// [fork] Kalender-Schalter Urlaub (SPEC 12.45).
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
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
});
