// [fork] SPEC 12.48: new shares in calendars with the vacation switch on are created only by admins.
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { calendarPermissionBundles, calendarShares } from "@/lib/db/schema";
import { POST } from "@/app/api/calendars/[id]/shares/route";
import { setVacationCalendar } from "@/lib/vacation/calendars";
import { createUser, seedTeam, setRole } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
function share(calendarId: string, userId: string) {
  const bundle = db
    .select()
    .from(calendarPermissionBundles)
    .where(and(eq(calendarPermissionBundles.calendarId, calendarId), eq(calendarPermissionBundles.seedKey, "read")))
    .get()!;
  return POST(
    new NextRequest(`http://localhost/api/calendars/${calendarId}/shares`, {
      method: "POST",
      body: JSON.stringify({ userId, bundleId: bundle.id }),
    }),
    ctx(calendarId)
  );
}
const rows = (calendarId: string, userId: string) =>
  db.select().from(calendarShares).where(and(eq(calendarShares.calendarId, calendarId), eq(calendarShares.userId, userId))).all();

describe("share creation in calendars with the vacation switch on (SPEC 12.48)", () => {
  it("refuses a non-admin owner when the switch is on", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 0 });
    setVacationCalendar(calendarId, true);
    const target = createUser("Target");
    session.userId = ownerId;
    const res = await share(calendarId, target);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "adminOnly" });
    expect(rows(calendarId, target)).toHaveLength(0);
  });

  it("lets the same owner share when the switch is off", async () => {
    const { calendarId, ownerId } = seedTeam({ members: 0 });
    const target = createUser("Target");
    session.userId = ownerId;
    expect((await share(calendarId, target)).status).toBe(201);
    expect(rows(calendarId, target)).toHaveLength(1);
  });

  it("lets admins and superadmins share with the switch on", async () => {
    for (const role of ["admin", "superadmin"] as const) {
      const { calendarId, ownerId } = seedTeam({ members: 0 });
      setVacationCalendar(calendarId, true);
      setRole(ownerId, role);
      const target = createUser("Target");
      session.userId = ownerId;
      expect((await share(calendarId, target)).status).toBe(201);
      expect(rows(calendarId, target)).toHaveLength(1);
    }
  });
});
