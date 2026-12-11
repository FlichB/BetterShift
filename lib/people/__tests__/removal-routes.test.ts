// lib/people/__tests__/removal-routes.test.ts
// [fork] SPEC 12.50: every delete path refuses Teilnehmer and calendar owners and hands authored rows over.
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
// lib/auth/env.ts reads the environment at import time, so pin it before any import runs
const previousEnv = vi.hoisted(() => {
  const previous = { ALLOW_USER_REGISTRATION: process.env.ALLOW_USER_REGISTRATION, BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET };
  process.env.ALLOW_USER_REGISTRATION = "true";
  process.env.BETTER_AUTH_SECRET = "test-secret-for-account-removal-0123456789abcdef";
  return previous;
});
vi.mock("@/lib/auth/first-user", () => ({ handleFirstUserPromotion: async () => {} }));

import { DELETE as adminDeleteRoute } from "@/app/api/admin/users/[id]/route";
import { DELETE as deleteAccountRoute } from "@/app/api/auth/delete-account/route";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { account, auditLogs, calendarShares, calendars, shiftSignups, shifts, user } from "@/lib/db/schema";
import { createRotation, runGeneration } from "@/lib/rotation/service";
import { createUser, insertShift, rotationInputFor, seedTeam, setRole, shareCalendar } from "@/tests/helpers/seed";

type SignUpBody = NonNullable<Parameters<typeof auth.api.signUpEmail>[0]>["body"];
const password = "correct-horse-battery";
const now = new Date(2026, 9, 21, 12, 0);

afterAll(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function signUp(prefix: string): Promise<{ id: string; headers: Headers }> {
  const body = { email: `${prefix}-${crypto.randomUUID()}@example.test`, password, name: "Pia Person", firstName: "Pia", lastName: "Person" };
  const { headers, response } = await auth.api.signUpEmail({ body: body as SignUpBody, returnHeaders: true });
  const cookie = headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { id: response.user.id, headers: new Headers({ cookie }) };
}

async function superadmin() {
  const admin = await signUp("admin");
  setRole(admin.id, "superadmin");
  return admin;
}

/** A team whose rotation holds userId as a Teilnehmer (with a share, as SPEC 12.48 requires). */
function makeParticipant(userId: string) {
  const team = seedTeam({ members: 1 });
  shareCalendar(team.calendarId, userId, "read", team.ownerId);
  createRotation(rotationInputFor(team, [userId, team.memberIds[0]]), team.ownerId);
  return team;
}

const exists = (id: string) => Boolean(db.select({ id: user.id }).from(user).where(eq(user.id, id)).get());
const accountsOf = (id: string) => db.select().from(account).where(eq(account.userId, id)).all();
const signedUpByOf = (shiftId: string) =>
  db.select({ by: shiftSignups.signedUpBy }).from(shiftSignups).where(eq(shiftSignups.shiftId, shiftId)).all().map((r) => r.by);
const signupsOf = (calendarId: string) =>
  db
    .select({ signedUpBy: shiftSignups.signedUpBy })
    .from(shiftSignups)
    .innerJoin(shifts, eq(shifts.id, shiftSignups.shiftId))
    .where(eq(shifts.calendarId, calendarId))
    .all();
const sharedByOf = (calendarId: string, userId: string) =>
  db
    .select({ sharedBy: calendarShares.sharedBy })
    .from(calendarShares)
    .where(and(eq(calendarShares.calendarId, calendarId), eq(calendarShares.userId, userId)))
    .get()?.sharedBy;

/** A Platz of someone else in a fresh team calendar, entered by authorId. */
function authoredSignup(authorId: string) {
  const team = seedTeam({ members: 1 });
  const shiftId = insertShift(team.calendarId);
  db.insert(shiftSignups).values({ shiftId, userId: team.memberIds[0], signedUpBy: authorId }).run();
  return { team, shiftId };
}

const adminDelete = (headers: Headers, id: string) =>
  adminDeleteRoute(new NextRequest(`http://localhost/api/admin/users/${id}`, { method: "DELETE", headers }), {
    params: Promise.resolve({ id }),
  });
const deleteAccount = (headers: Headers) =>
  deleteAccountRoute(
    new NextRequest("http://localhost/api/auth/delete-account", { method: "DELETE", headers, body: JSON.stringify({ password }) })
  );

describe("DELETE /api/admin/users/[id]", () => {
  it("refuses a Teilnehmer and a calendar owner with 409 and the list, and deletes nothing", async () => {
    const admin = await superadmin();
    const participant = createUser("Teil");
    const team = makeParticipant(participant);

    const res = await adminDelete(admin.headers, participant);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "accountInUse",
      rotations: [{ name: "Samstagsdienst", calendarId: team.calendarId, calendarName: "Team" }],
      calendars: [],
    });
    expect(exists(participant)).toBe(true);
    expect(sharedByOf(team.calendarId, participant)).toBe(team.ownerId); // own share untouched

    const owner = await adminDelete(admin.headers, team.ownerId);
    expect(owner.status).toBe(409);
    expect(await owner.json()).toMatchObject({ error: "accountInUse", rotations: [], calendars: [{ id: team.calendarId, name: "Team" }] });
    expect(exists(team.ownerId)).toBe(true);
    expect(db.select().from(calendars).where(eq(calendars.id, team.calendarId)).get()).toBeTruthy();
  });

  it("deletes an admin who generated and shared; Plätze and shares go to the calendar owner", async () => {
    const admin = await superadmin();
    const team = seedTeam({ members: 4 });
    const generator = createUser("Gen", "admin");
    const rotation = createRotation(rotationInputFor(team, team.memberIds), team.ownerId);
    await runGeneration(rotation.id, "2026-11-02", "2026-11-30", generator, now);
    const guest = createUser("Gast");
    shareCalendar(team.calendarId, guest, "read", generator);
    const before = signupsOf(team.calendarId).length;
    expect(before).toBeGreaterThan(0);

    const res = await adminDelete(admin.headers, generator);
    expect(res.status).toBe(200);
    expect(exists(generator)).toBe(false);
    const after = signupsOf(team.calendarId);
    expect(after).toHaveLength(before);
    expect(after.every((s) => s.signedUpBy === team.ownerId)).toBe(true);
    expect(sharedByOf(team.calendarId, guest)).toBe(team.ownerId);

    const log = db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, generator), eq(auditLogs.action, "admin.user.delete")))
      .get()!;
    expect(JSON.parse(log.metadata!)).toMatchObject({ signupsReassigned: before, sharesReassigned: 1, linksReassigned: 0 });
  });
});

describe("DELETE /api/auth/delete-account", () => {
  it("refuses a Teilnehmer with 409 even with the right password", async () => {
    const me = await signUp("teil");
    makeParticipant(me.id);
    const res = await deleteAccount(me.headers);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "accountInUse", rotations: [{ name: "Samstagsdienst" }] });
    expect(exists(me.id)).toBe(true);
    expect(accountsOf(me.id)).toHaveLength(1);
  });

  it("refuses a calendar owner", async () => {
    const me = await signUp("owner");
    db.insert(calendars).values({ name: "Eigener", ownerId: me.id }).run();
    const res = await deleteAccount(me.headers);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ calendars: [{ name: "Eigener" }] });
  });

  it("deletes a plain account and keeps the Plätze it set up for others", async () => {
    const me = await signUp("plain");
    const { team, shiftId } = authoredSignup(me.id);
    const ownShiftId = insertShift(team.calendarId, "2026-11-08");
    db.update(shifts).set({ createdBy: me.id }).where(eq(shifts.id, ownShiftId)).run();
    const res = await deleteAccount(me.headers);
    expect(res.status).toBe(200);
    expect(exists(me.id)).toBe(false);
    expect(signedUpByOf(shiftId)).toEqual([team.ownerId]);
    const kept = db.select({ createdBy: shifts.createdBy }).from(shifts).where(eq(shifts.id, ownShiftId)).get();
    expect(kept).toEqual({ createdBy: null }); // creator mark cleared, shift kept
  });
});

describe("better-auth delete endpoints", () => {
  it("/delete-user refuses a calendar owner before anything is deleted", async () => {
    const me = await signUp("owner");
    db.insert(calendars).values({ name: "Eigener", ownerId: me.id }).run();
    await expect(auth.api.deleteUser({ headers: me.headers, body: { password } })).rejects.toMatchObject({ statusCode: 409 });
    expect(exists(me.id)).toBe(true);
    expect(accountsOf(me.id)).toHaveLength(1);
  });

  it("/delete-user hands authored Plätze to the calendar owner", async () => {
    const me = await signUp("self");
    const { team, shiftId } = authoredSignup(me.id);
    await auth.api.deleteUser({ headers: me.headers, body: { password } });
    expect(exists(me.id)).toBe(false);
    expect(signedUpByOf(shiftId)).toEqual([team.ownerId]);
  });

  it("/admin/remove-user refuses a Teilnehmer and hands authored Plätze over otherwise", async () => {
    const admin = await superadmin();
    const participant = createUser("Teil");
    makeParticipant(participant);
    await expect(auth.api.removeUser({ headers: admin.headers, body: { userId: participant } })).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(exists(participant)).toBe(true);

    const author = createUser("Autor");
    const { team, shiftId } = authoredSignup(author);
    await auth.api.removeUser({ headers: admin.headers, body: { userId: author } });
    expect(exists(author)).toBe(false);
    expect(signedUpByOf(shiftId)).toEqual([team.ownerId]);
  });

  it("/admin/remove-user refuses a plain admin with 403, before any rotation check", async () => {
    const admin = await signUp("plainadmin");
    setRole(admin.id, "admin");
    const victim = createUser("Opfer");
    await expect(auth.api.removeUser({ headers: admin.headers, body: { userId: victim } })).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(exists(victim)).toBe(true);

    const participant = createUser("Teil");
    makeParticipant(participant);
    await expect(auth.api.removeUser({ headers: admin.headers, body: { userId: participant } })).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("/admin/remove-user without a session is left to better-auth (401, not 403)", async () => {
    const victim = createUser("Opfer");
    await expect(auth.api.removeUser({ body: { userId: victim } })).rejects.toMatchObject({ statusCode: 401 });
    expect(exists(victim)).toBe(true);
  });
});
