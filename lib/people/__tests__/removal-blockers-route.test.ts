// [fork] SPEC 12.50: the blockers behind the greyed "Konto löschen" and the admin delete dialog.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET as myBlockers } from "@/app/api/user/removal-blockers/route";
import { GET as getUser } from "@/app/api/admin/users/[id]/route";
import { createRotation } from "@/lib/rotation/service";
import { createUser, rotationInputFor, seedTeam } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));
// Only the admin session lookup is replaced; target lookup and permission helpers stay real.
vi.mock("@/lib/auth/admin-helpers", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/auth/admin-helpers")>();
  const { NextResponse } = await import("next/server");
  return {
    ...actual,
    getValidatedAdminUser: async () => {
      const { db: database } = await import("@/lib/db");
      const { user: users } = await import("@/lib/db/schema");
      const { eq: equals } = await import("drizzle-orm");
      if (!session.userId) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      return database.select().from(users).where(equals(users.id, session.userId)).get()!;
    },
  };
});

const mine = () => myBlockers(new NextRequest("http://localhost/api/user/removal-blockers"));

describe("GET /api/user/removal-blockers", () => {
  it("lists the signed-in user's rotations and calendars, 401 without a session", async () => {
    session.userId = null;
    expect((await mine()).status).toBe(401);

    const team = seedTeam({ members: 2 });
    const rotation = createRotation(rotationInputFor(team, team.memberIds), team.ownerId);
    session.userId = team.memberIds[0];
    expect(await (await mine()).json()).toEqual({
      rotations: [{ id: rotation.id, name: "Samstagsdienst", calendarId: team.calendarId, calendarName: "Team" }],
      calendars: [],
    });
    session.userId = team.ownerId;
    expect(await (await mine()).json()).toEqual({ rotations: [], calendars: [{ id: team.calendarId, name: "Team" }] });
  });
});

describe("GET /api/admin/users/[id]", () => {
  it("carries the removal blockers of the target", async () => {
    const team = seedTeam({ members: 2 });
    createRotation(rotationInputFor(team, team.memberIds), team.ownerId);
    session.userId = createUser("Ada", "admin");
    const id = team.memberIds[1];
    const res = await getUser(new NextRequest(`http://localhost/api/admin/users/${id}`), { params: Promise.resolve({ id }) });
    expect(res.status).toBe(200);
    expect((await res.json()).removalBlockers).toMatchObject({ rotations: [{ name: "Samstagsdienst" }], calendars: [] });
  });
});
