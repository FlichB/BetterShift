// [fork] SPEC 12.50: a Teilnehmer's share in the rotation's calendar cannot be removed, not even by themself.
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { DELETE } from "@/app/api/calendars/[id]/shares/[shareId]/route";
import { db } from "@/lib/db";
import { calendarShares } from "@/lib/db/schema";
import { createRotation } from "@/lib/rotation/service";
import { rotationInputFor, seedTeam, shareCalendar } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

const shareOf = (calendarId: string, userId: string) =>
  db
    .select()
    .from(calendarShares)
    .where(and(eq(calendarShares.calendarId, calendarId), eq(calendarShares.userId, userId)))
    .get();

async function remove(actorId: string, calendarId: string, userId: string) {
  session.userId = actorId;
  const shareId = shareOf(calendarId, userId)!.id;
  return DELETE(new NextRequest(`http://localhost/api/calendars/${calendarId}/shares/${shareId}`, { method: "DELETE" }), {
    params: Promise.resolve({ id: calendarId, shareId }),
  });
}

describe("DELETE /api/calendars/[id]/shares/[shareId]", () => {
  it("refuses while the person is a Teilnehmer of a rotation in this calendar, also for themself", async () => {
    const team = seedTeam({ members: 4 });
    const [m1, m2] = team.memberIds;
    createRotation(rotationInputFor(team, [m1, m2]), team.ownerId);
    createRotation(rotationInputFor(team, [m1, m2], "Feiertagsdienst"), team.ownerId);

    const byOwner = await remove(team.ownerId, team.calendarId, m1);
    expect(byOwner.status).toBe(409);
    expect(await byOwner.json()).toEqual({ error: "shareInRotation", rotations: ["Feiertagsdienst", "Samstagsdienst"] });

    const bySelf = await remove(m1, team.calendarId, m1);
    expect(bySelf.status).toBe(409);
    expect(shareOf(team.calendarId, m1)).toBeTruthy();
  });

  it("answers 403 before 409 to someone without manageShares", async () => {
    const team = seedTeam({ members: 4 });
    createRotation(rotationInputFor(team, team.memberIds.slice(0, 2)), team.ownerId);
    expect((await remove(team.memberIds[3], team.calendarId, team.memberIds[0])).status).toBe(403);
  });

  it("removes shares of non-Teilnehmer and of Teilnehmer of rotations in other calendars", async () => {
    const team = seedTeam({ members: 3 });
    const [m1, m2, m3] = team.memberIds;
    createRotation(rotationInputFor(team, [m1, m2]), team.ownerId);
    expect((await remove(team.ownerId, team.calendarId, m3)).status).toBe(200);
    expect(shareOf(team.calendarId, m3)).toBeUndefined();

    const other = seedTeam({ members: 0 });
    shareCalendar(other.calendarId, m1, "read", other.ownerId);
    expect((await remove(other.ownerId, other.calendarId, m1)).status).toBe(200);
  });
});
