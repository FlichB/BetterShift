// [fork] /api/auth/admin/* must follow lib/auth/admin.ts, run through the real auth instance.
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
// lib/auth/env.ts reads the environment at import time, so pin it before any import runs
const previousEnv = vi.hoisted(() => {
  const previous = { ALLOW_USER_REGISTRATION: process.env.ALLOW_USER_REGISTRATION, BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET };
  process.env.ALLOW_USER_REGISTRATION = "true";
  process.env.BETTER_AUTH_SECRET = "test-secret-for-admin-guard-0123456789abcdef";
  return previous;
});
// The first sign-up in this file's fresh database would trigger a fire-and-forget promotion
vi.mock("@/lib/auth/first-user", () => ({ handleFirstUserPromotion: async () => {} }));

import { auth } from "@/lib/auth";
import { BETTER_AUTH_URL } from "@/lib/auth/env";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { setRole } from "@/tests/helpers/seed";

const password = "correct-horse-battery";
const email = () => `guard-${crypto.randomUUID()}@example.test`;

type SignUpBody = NonNullable<Parameters<typeof auth.api.signUpEmail>[0]>["body"];

function cookieOf(headers: Headers): Headers {
  const cookie = headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return new Headers({ cookie });
}

/** Signs up a fresh account with the given site role; returns its id and session headers. */
async function account(role: "admin" | "superadmin" | null) {
  const { headers, response } = await auth.api.signUpEmail({
    body: { email: email(), password, name: "Test Person", firstName: "Test", lastName: "Person" } as SignUpBody,
    returnHeaders: true,
  });
  if (role) setRole(response.user.id, role);
  return { id: response.user.id, session: cookieOf(headers) };
}

const roleOf = (id: string) => db.select({ role: user.role }).from(user).where(eq(user.id, id)).get()?.role ?? null;
const bannedOf = (id: string) => db.select({ banned: user.banned }).from(user).where(eq(user.id, id)).get()?.banned ?? null;
const exists = (id: string) => db.select({ id: user.id }).from(user).where(eq(user.id, id)).get() !== undefined;
const forbidden = { statusCode: 403 };

afterAll(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("admin plugin endpoints follow lib/auth/admin.ts", () => {
  it("refuses an admin promoting themself to superadmin over HTTP", async () => {
    const admin = await account("admin");
    const headers = new Headers(admin.session);
    headers.set("content-type", "application/json");
    headers.set("origin", BETTER_AUTH_URL);
    const response = await auth.handler(
      new Request(`${BETTER_AUTH_URL}/api/auth/admin/set-role`, {
        method: "POST",
        headers,
        body: JSON.stringify({ userId: admin.id, role: "superadmin" }),
      })
    );
    expect(response.status).toBe(403);
    expect(roleOf(admin.id)).toBe("admin");
  });

  it("set-role: only a superadmin, never on themself", async () => {
    const admin = await account("admin");
    const superadmin = await account("superadmin");
    const target = await account(null);

    await expect(auth.api.setRole({ headers: admin.session, body: { userId: target.id, role: "admin" } })).rejects.toMatchObject(forbidden);
    await expect(auth.api.setRole({ headers: superadmin.session, body: { userId: superadmin.id, role: "admin" } })).rejects.toMatchObject(forbidden);
    expect(roleOf(target.id)).toBe("user");

    await auth.api.setRole({ headers: superadmin.session, body: { userId: target.id, role: "admin" } });
    expect(roleOf(target.id)).toBe("admin");
  });

  it("create-user: an admin creates plain users only", async () => {
    const admin = await account("admin");
    const superadmin = await account("superadmin");

    await expect(
      auth.api.createUser({ headers: admin.session, body: { email: email(), password, name: "Eva Ober", role: "superadmin" } })
    ).rejects.toMatchObject(forbidden);
    await expect(
      auth.api.createUser({
        headers: admin.session,
        body: { email: email(), password, name: "Eva Ober", data: { role: "admin" } },
      })
    ).rejects.toMatchObject(forbidden);

    const plain = await auth.api.createUser({ headers: admin.session, body: { email: email(), password, name: "Paul Plain" } });
    expect(roleOf(plain.user.id)).toBe("user");
    const promoted = await auth.api.createUser({
      headers: superadmin.session,
      body: { email: email(), password, name: "Anna Admin", role: "admin" },
    });
    expect(roleOf(promoted.user.id)).toBe("admin");
  });

  it("ban-user and unban-user: only a superadmin, never on another superadmin", async () => {
    const admin = await account("admin");
    const superadmin = await account("superadmin");
    const other = await account("superadmin");
    const target = await account(null);

    await expect(auth.api.banUser({ headers: admin.session, body: { userId: target.id } })).rejects.toMatchObject(forbidden);
    await expect(auth.api.banUser({ headers: admin.session, body: { userId: superadmin.id } })).rejects.toMatchObject(forbidden);
    await expect(auth.api.banUser({ headers: superadmin.session, body: { userId: other.id } })).rejects.toMatchObject(forbidden);
    expect(bannedOf(superadmin.id)).not.toBe(true);
    expect(bannedOf(other.id)).not.toBe(true);

    await auth.api.banUser({ headers: superadmin.session, body: { userId: target.id } });
    expect(bannedOf(target.id)).toBe(true);
    await expect(auth.api.unbanUser({ headers: admin.session, body: { userId: target.id } })).rejects.toMatchObject(forbidden);
    expect(bannedOf(target.id)).toBe(true);
    await auth.api.unbanUser({ headers: superadmin.session, body: { userId: target.id } });
    expect(bannedOf(target.id)).toBe(false);
  });

  it("set-user-password: an admin resets users, not superadmins; nobody their own", async () => {
    const admin = await account("admin");
    const superadmin = await account("superadmin");
    const target = await account(null);
    const newPassword = "another-horse-battery";

    await expect(
      auth.api.setUserPassword({ headers: admin.session, body: { userId: superadmin.id, newPassword } })
    ).rejects.toMatchObject(forbidden);
    await expect(
      auth.api.setUserPassword({ headers: superadmin.session, body: { userId: superadmin.id, newPassword } })
    ).rejects.toMatchObject(forbidden);

    await auth.api.setUserPassword({ headers: admin.session, body: { userId: target.id, newPassword } });
  });

  it("remove-user: only a superadmin", async () => {
    const admin = await account("admin");
    const superadmin = await account("superadmin");
    const target = await account(null);

    await expect(auth.api.removeUser({ headers: admin.session, body: { userId: target.id } })).rejects.toMatchObject(forbidden);
    await expect(auth.api.removeUser({ headers: admin.session, body: { userId: superadmin.id } })).rejects.toMatchObject(forbidden);
    expect(exists(target.id)).toBe(true);

    await auth.api.removeUser({ headers: superadmin.session, body: { userId: target.id } });
    expect(exists(target.id)).toBe(false);
  });

  it("refuses impersonation and other users' sessions even to a superadmin", async () => {
    const superadmin = await account("superadmin");
    const target = await account(null);

    await expect(auth.api.impersonateUser({ headers: superadmin.session, body: { userId: target.id } })).rejects.toMatchObject(forbidden);
    await expect(auth.api.listUserSessions({ headers: superadmin.session, body: { userId: target.id } })).rejects.toMatchObject(forbidden);
    await expect(auth.api.revokeUserSessions({ headers: superadmin.session, body: { userId: target.id } })).rejects.toMatchObject(forbidden);
  });

  it("gives plain users nothing", async () => {
    const plain = await account(null);
    const target = await account(null);
    await expect(auth.api.banUser({ headers: plain.session, body: { userId: target.id } })).rejects.toMatchObject(forbidden);
    await expect(auth.api.createUser({ headers: plain.session, body: { email: email(), password, name: "Nina Neu" } })).rejects.toMatchObject(
      forbidden
    );
  });
});
