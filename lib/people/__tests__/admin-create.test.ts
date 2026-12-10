// [fork] SPEC 12.49: POST /api/admin/users through the real auth instance and its create hooks.
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
// lib/auth/env.ts reads the environment at import time, so pin it before any import runs
const previousEnv = vi.hoisted(() => {
  const previous = { ALLOW_USER_REGISTRATION: process.env.ALLOW_USER_REGISTRATION, BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET };
  process.env.ALLOW_USER_REGISTRATION = "true";
  process.env.BETTER_AUTH_SECRET = "test-secret-for-admin-create-0123456789abcdef";
  return previous;
});
vi.mock("@/lib/auth/first-user", () => ({ handleFirstUserPromotion: async () => {} }));

import { POST } from "@/app/api/admin/users/route";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { auditLogs, user } from "@/lib/db/schema";
import { namesOf } from "@/lib/people/service";
import { setRole } from "@/tests/helpers/seed";

type SignUpBody = NonNullable<Parameters<typeof auth.api.signUpEmail>[0]>["body"];
const password = "correct-horse-battery";

afterAll(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function signedInAdmin(): Promise<Headers> {
  const body = { email: `admin-${crypto.randomUUID()}@example.test`, password, name: "Ada Admin", firstName: "Ada", lastName: "Admin" };
  const { headers, response } = await auth.api.signUpEmail({ body: body as SignUpBody, returnHeaders: true });
  setRole(response.user.id, "superadmin");
  return new Headers({ cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
}

const post = (headers: Headers, body: unknown) =>
  POST(new NextRequest("http://localhost/api/admin/users", { method: "POST", headers, body: JSON.stringify(body) }));

describe("POST /api/admin/users", () => {
  it("stores the typed names over the hook's split and audits the creation", async () => {
    const headers = await signedInAdmin();
    const email = `new-${crypto.randomUUID()}@example.test`;
    const res = await post(headers, { firstName: "Anna", lastName: "Maria Huber", nickname: "Mia", email, password });
    expect(res.status).toBe(200);
    const id = (await res.json()).user.id as string;
    expect(namesOf(id)).toEqual({ firstName: "Anna", lastName: "Maria Huber", nickname: "Mia" });
    expect(db.select({ name: user.name }).from(user).where(eq(user.id, id)).get()!.name).toBe("Anna Maria Huber");
    expect(db.select().from(auditLogs).where(eq(auditLogs.resourceId, id)).all().map((l) => l.action)).toContain("admin.user.create");
  });

  it("rejects a duplicate e-mail with valid names and changes nothing", async () => {
    const headers = await signedInAdmin();
    const email = `dup-${crypto.randomUUID()}@example.test`;
    expect((await post(headers, { firstName: "Eva", lastName: "Lang", email, password })).status).toBe(200);
    const before = db.select().from(user).where(eq(user.email, email)).get()!;
    const res = await post(headers, { firstName: "Other", lastName: "Person", nickname: "Op", email, password });
    expect(res.status).toBe(409);
    const after = db.select().from(user).where(eq(user.email, email)).all();
    expect(after).toHaveLength(1);
    expect(after[0].name).toBe("Eva Lang");
    expect(namesOf(before.id)).toEqual({ firstName: "Eva", lastName: "Lang", nickname: null });
  });
});
