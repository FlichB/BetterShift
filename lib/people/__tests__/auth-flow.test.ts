// [fork] SPEC 12.49: the better-auth hooks in lib/auth.ts, run through the real auth instance.
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
// lib/auth/env.ts reads the environment at import time, so pin it before any import runs
const previousEnv = vi.hoisted(() => {
  const previous = { ALLOW_USER_REGISTRATION: process.env.ALLOW_USER_REGISTRATION, BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET };
  process.env.ALLOW_USER_REGISTRATION = "true";
  process.env.BETTER_AUTH_SECRET = "test-secret-for-auth-flow-0123456789abcdef";
  return previous;
});
// The first sign-up in this file's fresh database would trigger a fire-and-forget promotion
vi.mock("@/lib/auth/first-user", () => ({ handleFirstUserPromotion: async () => {} }));

import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { namesOf, setNames } from "@/lib/people/service";
import { setRole } from "@/tests/helpers/seed";

const password = "correct-horse-battery";
const email = () => `flow-${crypto.randomUUID()}@example.test`;

type SignUpBody = NonNullable<Parameters<typeof auth.api.signUpEmail>[0]>["body"];

async function signUp(body: Record<string, unknown>) {
  return auth.api.signUpEmail({ body: body as SignUpBody, returnHeaders: true });
}

function cookieOf(headers: Headers): Headers {
  const cookie = headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return new Headers({ cookie });
}

afterAll(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("better-auth name hooks", () => {
  it("rejects an email sign-up without first and last name", async () => {
    const address = email();
    await expect(signUp({ email: address, password, name: "Anna Huber" })).rejects.toMatchObject({ statusCode: 400 });
    await expect(signUp({ email: address, password, name: "Anna", firstName: "Anna", lastName: " " })).rejects.toMatchObject({ statusCode: 400 });
    await expect(signUp({ email: address, password, name: "x", firstName: "A".repeat(51), lastName: "Huber" })).rejects.toMatchObject({ statusCode: 400 });
    expect(db.select().from(user).where(eq(user.email, address)).get()).toBeUndefined();
  });

  it("stores user.name from the typed names, whatever name the body carried", async () => {
    const { response } = await signUp({ email: email(), password, name: "X Y", firstName: "Anna", lastName: "Huber" });
    expect(db.select({ name: user.name }).from(user).where(eq(user.id, response.user.id)).get()?.name).toBe("Anna Huber");
    expect(namesOf(response.user.id)).toEqual({ firstName: "Anna", lastName: "Huber", nickname: null });
  });

  it("stores the names typed at sign-up", async () => {
    const { response } = await signUp({ email: email(), password, name: "Anna Maria Huber", firstName: " Anna  Maria ", lastName: "Huber" });
    expect(namesOf(response.user.id)).toEqual({ firstName: "Anna Maria", lastName: "Huber", nickname: null });
  });

  it("refuses name changes through /update-user but still saves the avatar", async () => {
    const { headers, response } = await signUp({ email: email(), password, name: "Thomas Maier", firstName: "Thomas", lastName: "Maier" });
    const session = cookieOf(headers);
    await expect(auth.api.updateUser({ headers: session, body: { name: "Hacker" } })).rejects.toMatchObject({ statusCode: 403 });
    await expect(auth.api.updateUser({ headers: session, body: { name: "Hacker", image: "x.png" } })).rejects.toMatchObject({ statusCode: 403 });
    await auth.api.updateUser({ headers: session, body: { image: "a.png" } });
    const row = db.select({ name: user.name, image: user.image }).from(user).where(eq(user.id, response.user.id)).get();
    expect(row).toEqual({ name: "Thomas Maier", image: "a.png" });

    // the admin path writes the names directly, without the hooks
    setNames(response.user.id, { firstName: "Tom", lastName: "Maier", nickname: "T" });
    expect(db.select({ name: user.name }).from(user).where(eq(user.id, response.user.id)).get()?.name).toBe("Tom Maier");
  });

  it("splits the name of an admin-created account and leaves ban, unban and e-mail change alone", async () => {
    const admin = await signUp({ email: email(), password, name: "Ada Admin", firstName: "Ada", lastName: "Admin" });
    setRole(admin.response.user.id, "superadmin");
    const adminSession = cookieOf(admin.headers);
    const created = await auth.api.createUser({ headers: adminSession, body: { email: email(), password, name: "Bernd  Ast Berger" } });
    expect(namesOf(created.user.id)).toEqual({ firstName: "Bernd", lastName: "Ast Berger", nickname: null });

    await auth.api.banUser({ headers: adminSession, body: { userId: created.user.id } });
    await auth.api.unbanUser({ headers: adminSession, body: { userId: created.user.id } });
    await expect(
      auth.api.adminUpdateUser({ headers: adminSession, body: { userId: created.user.id, data: { name: "Neu" } } })
    ).rejects.toMatchObject({ statusCode: 403 });

    const next = email();
    await auth.api.changeEmail({ headers: adminSession, body: { newEmail: next } });
    expect(db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, admin.response.user.id)).get()).toEqual({
      email: next,
      name: "Ada Admin",
    });
  });
});
