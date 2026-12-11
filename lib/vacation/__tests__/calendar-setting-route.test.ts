// [fork] Kalender-Schalter Urlaub (SPEC 12.45), only by admins (SPEC 12.48).
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import { GET, PUT } from "@/app/api/calendars/[id]/vacation-settings/route";
import { createRotation } from "@/lib/rotation/service";
import { decidingCalendarIds, isVacationCalendar, isVacationTeamOutlookOn, setVacationCalendar } from "@/lib/vacation/calendars";
import { createUser, rotationInputFor, seedTeam, setRole } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const put = (id: string, body: unknown) =>
  PUT(new NextRequest(`http://localhost/api/calendars/${id}/vacation-settings`, { method: "PUT", body: JSON.stringify(body) }), ctx(id));
const get = (id: string, query = "") => GET(new NextRequest(`http://localhost/api/calendars/${id}/vacation-settings${query}`), ctx(id));

describe("calendar vacation setting route", () => {
  it("lets an admin owner switch Urlaub on and reads it back", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 1 });
    setRole(ownerId, "admin");
    session.userId = ownerId;
    const res = await put(calendarId, { enabled: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: true, hasRotation: false, canToggle: true, teamOutlook: false, outlookConfigured: false });
    expect(isVacationCalendar(calendarId)).toBe(true);
    expect(await (await get(calendarId)).json()).toEqual({ enabled: true, hasRotation: false, canToggle: true, teamOutlook: false, outlookConfigured: false });
  });

  it("shows the explicit switch in a rotation calendar and lets an admin turn it on for members outside the rotation", async () => {
    const team = seedTeam({ members: 3 });
    setRole(team.ownerId, "admin");
    createRotation(rotationInputFor(team, team.memberIds.slice(0, 2)), team.ownerId);
    const outsider = team.memberIds[2];
    session.userId = team.ownerId;
    expect(await (await get(team.calendarId)).json()).toEqual({ enabled: false, hasRotation: true, canToggle: true, teamOutlook: false, outlookConfigured: false });
    expect(decidingCalendarIds(outsider)).toEqual([]);
    const res = await put(team.calendarId, { enabled: true });
    expect(await res.json()).toEqual({ enabled: true, hasRotation: true, canToggle: true, teamOutlook: false, outlookConfigured: false });
    expect(decidingCalendarIds(outsider)).toEqual([team.calendarId]);
  });

  it("lets a superadmin without a share switch it", async () => {
    const { calendarId } = seedTeam({ members: 0 });
    session.userId = createUser("Super", "superadmin");
    expect((await put(calendarId, { enabled: true })).status).toBe(200);
  });

  it("refuses an owner without a site role both ways but still shows the setting (SPEC 12.48)", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 1 });
    session.userId = ownerId;
    const on = await put(calendarId, { enabled: true });
    expect(on.status).toBe(403);
    expect(await on.json()).toEqual({ error: "adminOnly" });
    expect(isVacationCalendar(calendarId)).toBe(false);
    setVacationCalendar(calendarId, true); // existing data stays switched on
    expect((await put(calendarId, { enabled: false })).status).toBe(403);
    expect(isVacationCalendar(calendarId)).toBe(true);
    const read = await get(calendarId);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ enabled: true, hasRotation: false, canToggle: false, teamOutlook: false, outlookConfigured: false });
  });

  it("refuses a member without calendar settings rights and rejects a bad body", async () => {
    const { calendarId, ownerId, memberIds } = seedTeam({ members: 1 });
    session.userId = memberIds[0];
    expect((await put(calendarId, { enabled: true })).status).toBe(403);
    setRole(ownerId, "admin");
    session.userId = ownerId;
    expect((await put(calendarId, { enabled: "yes" })).status).toBe(400);
    expect((await put(crypto.randomUUID(), { enabled: true })).status).toBe(404);
  });

  it("checks the session before telling whether a calendar exists", async () => {
    session.userId = null;
    expect((await put(crypto.randomUUID(), { enabled: true })).status).toBe(403);
    expect((await get(crypto.randomUUID())).status).toBe(403);
  });

  it("writes an audit entry for each switch", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 0 });
    setRole(ownerId, "admin");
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

describe("team Outlook switch (SPEC 12.52)", () => {
  it("lets an admin switch it on, keeps it apart from the Urlaub switch and writes an audit entry", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 0 });
    setRole(ownerId, "admin");
    session.userId = ownerId;
    await put(calendarId, { enabled: true });
    const res = await put(calendarId, { teamOutlook: true, outlookConfigured: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: true, hasRotation: false, canToggle: true, teamOutlook: true, outlookConfigured: false });
    expect(isVacationTeamOutlookOn(calendarId)).toBe(true);
    expect(await (await put(calendarId, { enabled: false })).json()).toEqual({ enabled: false, hasRotation: false, canToggle: true, teamOutlook: true, outlookConfigured: false });
    expect(await (await get(calendarId)).json()).toEqual({ enabled: false, hasRotation: false, canToggle: true, teamOutlook: true, outlookConfigured: false });
    const logs = db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, calendarId), eq(auditLogs.action, "calendar.vacation_team_outlook_toggled")))
      .all();
    expect(logs.map((l) => ({ userId: l.userId, resourceType: l.resourceType, ...JSON.parse(l.metadata!) }))).toEqual([
      { userId: ownerId, resourceType: "calendar", calendarId, calendarName: "Team", enabled: true },
    ]);
  });

  it("refuses an owner without a site role", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 0 });
    session.userId = ownerId;
    const res = await put(calendarId, { teamOutlook: true, outlookConfigured: false });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "adminOnly" });
    expect(isVacationTeamOutlookOn(calendarId)).toBe(false);
  });

  it("needs exactly one boolean switch in the body", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 0 });
    setRole(ownerId, "admin");
    session.userId = ownerId;
    expect((await put(calendarId, { enabled: true, teamOutlook: true })).status).toBe(400);
    expect((await put(calendarId, {})).status).toBe(400);
    expect((await put(calendarId, { teamOutlook: "yes" })).status).toBe(400);
    expect(isVacationTeamOutlookOn(calendarId)).toBe(false);
  });
});

describe("team preview (SPEC 12.53)", () => {
  it("gives an admin the counts and reports whether Outlook is configured", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 1 });
    setRole(ownerId, "admin");
    session.userId = ownerId;
    const res = await get(calendarId, "?preview=team");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(typeof body.events).toBe("number");
    expect(typeof body.people).toBe("number");
    expect(typeof (await (await get(calendarId)).json()).outlookConfigured).toBe("boolean");
  });

  it("refuses the preview for someone who is not an admin", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 1 });
    session.userId = ownerId;
    const res = await get(calendarId, "?preview=team");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "adminOnly" });
  });
});
