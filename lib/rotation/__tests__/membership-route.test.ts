// [fork] SPEC 12.48: creating rotations and adding Teilnehmer only by admins.
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  auditLogs,
  calendarPermissionBundles,
  calendarShares,
  calendars,
  userCalendarSubscriptions,
} from "@/lib/db/schema";
import { POST } from "@/app/api/rotations/route";
import { PUT } from "@/app/api/rotations/[id]/route";
import { GET as listCalendars } from "@/app/api/rotations/calendars/route";
import { createRotation, getRotation } from "@/lib/rotation/service";
import type { RotationInput } from "@/lib/rotation/validate";
import { createUser, seedTeam, setRole, shareCalendar } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

type Team = ReturnType<typeof seedTeam>;

function inputFor(team: Team, memberIds: string[] = team.memberIds): RotationInput {
  return {
    name: "Samstagsdienst",
    calendarId: team.calendarId,
    presetId: team.presetId,
    memberIds,
    perShift: 1,
    period: "week",
    periodDays: null,
    startDate: "2026-11-02",
    startOffset: 0,
    weekdays: [6],
    skipDates: [],
    closedTitle: "Geschlossen",
    holidayCalendarId: null,
    holidayOpenDates: [],
    entryTitle: "{Nickname} Dienst",
    dayOffEnabled: false,
    dayOffTitle: "{Nickname} dienstfrei",
    dayOffTiming: "after",
    dayOffExcludedIds: [],
    yearlyFairness: false,
    minPresent: null,
    requireExperienced: false,
    experiencedIds: [],
    reinforcedDates: [],
  };
}

const post = (body: unknown) =>
  POST(new NextRequest("http://localhost/api/rotations", { method: "POST", body: JSON.stringify(body) }));
const put = (id: string, body: unknown) =>
  PUT(new NextRequest(`http://localhost/api/rotations/${id}`, { method: "PUT", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  });
const auditOf = (resourceId: string, action: string) => {
  const row = db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, resourceId), eq(auditLogs.action, action))).get();
  return row ? JSON.parse(row.metadata!) : null;
};

function seedRotation() {
  const team = seedTeam({ members: 3 });
  const rotation = createRotation(inputFor(team), team.ownerId);
  const newcomer = createUser("Neu");
  shareCalendar(team.calendarId, newcomer, "read", team.ownerId);
  return { team, rotation, newcomer };
}

describe("POST /api/rotations (SPEC 12.48)", () => {
  it("refuses an owner without a site role", async () => {
    const team = seedTeam({ members: 2 });
    session.userId = team.ownerId;
    const res = await post(inputFor(team));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "adminOnly" });
  });

  it("refuses a calendar admin by bundle and keeps forbidden for plain members", async () => {
    const team = seedTeam({ members: 2 });
    const calendarAdmin = createUser("KalAdmin");
    shareCalendar(team.calendarId, calendarAdmin, "admin", team.ownerId);
    session.userId = calendarAdmin;
    expect(await (await post(inputFor(team))).json()).toEqual({ error: "adminOnly" });
    session.userId = team.memberIds[0];
    expect(await (await post(inputFor(team))).json()).toEqual({ error: "forbidden" });
  });

  it("lets an admin owner create a rotation and logs its Teilnehmer", async () => {
    const team = seedTeam({ members: 2 });
    setRole(team.ownerId, "admin");
    session.userId = team.ownerId;
    const res = await post(inputFor(team));
    expect(res.status).toBe(201);
    const { id } = await res.json();
    expect(auditOf(id, "rotation.created")).toMatchObject({ memberIds: team.memberIds, memberCount: 2 });
  });

  it("rejects a Teilnehmer without ownership or share even for an admin", async () => {
    const team = seedTeam({ members: 2 });
    session.userId = createUser("SiteAdmin", "admin");
    const res = await post(inputFor(team, [...team.memberIds, createUser("Fremd")]));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "memberNotShared" });
  });
});

describe("PUT /api/rotations/[id] (SPEC 12.48)", () => {
  it("lets an owner without a site role reorder and remove Teilnehmer", async () => {
    const { team, rotation } = seedRotation();
    const [a, b, c] = team.memberIds;
    session.userId = team.ownerId;
    expect((await put(rotation.id, inputFor(team, [c, a, b]))).status).toBe(200);
    expect((await put(rotation.id, inputFor(team, [c, a]))).status).toBe(200);
    expect(getRotation(rotation.id)!.memberIds).toEqual([c, a]);
  });

  it("keeps a stored Teilnehmer without owner or share when a non-admin only reorders", async () => {
    const { team, rotation } = seedRotation();
    const [a, b, c] = team.memberIds;
    // a stays able to view the calendar through a public subscription, but has no owner role or share any more
    db.delete(calendarShares).where(and(eq(calendarShares.calendarId, team.calendarId), eq(calendarShares.userId, a))).run();
    const bundle = db
      .select()
      .from(calendarPermissionBundles)
      .where(and(eq(calendarPermissionBundles.calendarId, team.calendarId), eq(calendarPermissionBundles.seedKey, "read")))
      .get()!;
    db.update(calendars).set({ guestBundleId: bundle.id }).where(eq(calendars.id, team.calendarId)).run();
    db.insert(userCalendarSubscriptions)
      .values({ userId: a, calendarId: team.calendarId, source: "guest", status: "subscribed" })
      .run();
    session.userId = team.ownerId;
    const res = await put(rotation.id, inputFor(team, [c, a, b]));
    expect(res.status).toBe(200);
    expect(getRotation(rotation.id)!.memberIds).toEqual([c, a, b]);
  });

  it("refuses an added Teilnehmer without a site role, also next to a removal", async () => {
    const { team, rotation, newcomer } = seedRotation();
    const [a, b] = team.memberIds;
    session.userId = team.ownerId;
    const res = await put(rotation.id, inputFor(team, [a, b, newcomer]));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "adminOnly" });
    expect(getRotation(rotation.id)!.memberIds).toEqual(team.memberIds);
  });

  it("lets an admin add a shared Teilnehmer and logs added and removed ones", async () => {
    const { team, rotation, newcomer } = seedRotation();
    const [a, b, c] = team.memberIds;
    session.userId = createUser("SiteAdmin", "admin");
    expect((await put(rotation.id, inputFor(team, [b, c, newcomer]))).status).toBe(200);
    expect(getRotation(rotation.id)!.memberIds).toEqual([b, c, newcomer]);
    expect(auditOf(rotation.id, "rotation.updated")).toMatchObject({
      memberCount: 3,
      addedMemberIds: [newcomer],
      removedMemberIds: [a],
    });
  });

  it("rejects an added Teilnehmer without share even for an admin", async () => {
    const { team, rotation } = seedRotation();
    session.userId = createUser("SiteAdmin", "admin");
    const res = await put(rotation.id, inputFor(team, [...team.memberIds, createUser("Fremd")]));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "memberNotShared" });
  });
});

describe("GET /api/rotations/calendars (SPEC 12.48)", () => {
  it("flags whether the caller may administer Teilnahme", async () => {
    const team = seedTeam({ members: 1 });
    session.userId = team.ownerId;
    const flagOf = async () => {
      const list = (await (await listCalendars(new NextRequest("http://localhost/api/rotations/calendars"))).json()) as {
        id: string;
        canAdministerMembership: boolean;
      }[];
      return list.find((c) => c.id === team.calendarId)?.canAdministerMembership;
    };
    expect(await flagOf()).toBe(false);
    setRole(team.ownerId, "admin");
    expect(await flagOf()).toBe(true);
  });
});

// [fork] SPEC 12.57: a PUT without the experience fields keeps the stored rule and marks.
describe("PUT /api/rotations/[id] experience rule (SPEC 12.57)", () => {
  function seedRuled() {
    const team = seedTeam({ members: 3 });
    const [a, b] = team.memberIds;
    const rotation = createRotation(
      { ...inputFor(team), perShift: 2, requireExperienced: true, experiencedIds: [a, b] },
      team.ownerId,
    );
    return { team, rotation };
  }
  const without = (input: RotationInput) => {
    const rest: Partial<RotationInput> = { ...input };
    delete rest.requireExperienced;
    delete rest.experiencedIds;
    return rest;
  };

  it("keeps rule and marks when the fields are left out", async () => {
    const { team, rotation } = seedRuled();
    const [a, b, c] = team.memberIds;
    session.userId = team.ownerId;
    expect((await put(rotation.id, without({ ...inputFor(team, [c, a, b]), perShift: 2 }))).status).toBe(200);
    const stored = getRotation(rotation.id)!;
    expect(stored.requireExperienced).toBe(true);
    expect([...stored.experiencedIds].sort()).toEqual([a, b].sort());
  });

  it("drops the marks of removed Teilnehmer and still applies sent values", async () => {
    const { team, rotation } = seedRuled();
    const [a, b, c] = team.memberIds;
    session.userId = team.ownerId;
    expect((await put(rotation.id, without({ ...inputFor(team, [b, c]), perShift: 2 }))).status).toBe(200);
    expect(getRotation(rotation.id)!.experiencedIds).toEqual([b]);
    const firstLog = auditOf(rotation.id, "rotation.updated");
    expect(firstLog).toMatchObject({ addedExperiencedIds: [], removedExperiencedIds: [a] });
    expect(firstLog.requireExperienced).toBeUndefined();
    expect((await put(rotation.id, { ...inputFor(team, [b, c]), perShift: 2 })).status).toBe(200);
    expect(getRotation(rotation.id)!.requireExperienced).toBe(false);
    expect(getRotation(rotation.id)!.experiencedIds).toEqual([]);
    const logs = db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, rotation.id), eq(auditLogs.action, "rotation.updated")))
      .all()
      .map((row) => JSON.parse(row.metadata!));
    expect(logs.at(-1)).toMatchObject({
      requireExperienced: { before: true, after: false },
      addedExperiencedIds: [],
      removedExperiencedIds: [b],
    });
  });

  it("rejects a kept rule when the duty shrinks to one person", async () => {
    const { team, rotation } = seedRuled();
    session.userId = team.ownerId;
    const res = await put(rotation.id, without(inputFor(team)));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "requireExperienced" });
  });
});
