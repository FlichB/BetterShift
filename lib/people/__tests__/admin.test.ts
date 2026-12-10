// [fork] SPEC 12.49: admin name changes, the duplicate call name hint and the admin user routes.
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { auditLogs, user } from "@/lib/db/schema";
import { changeNamesAsAdmin, sameCallName } from "@/lib/people/admin";
import { userNames } from "@/lib/people/schema";
import { namesOf, setNames } from "@/lib/people/service";
import { GET as listUsers, POST as createUserRoute } from "@/app/api/admin/users/route";
import { GET as getUser, PATCH } from "@/app/api/admin/users/[id]/route";
import { GET as callNames } from "@/app/api/admin/users/call-names/route";
import { createUser } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
// Only the session lookup is replaced; target lookup and the permission helpers stay real.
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

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const patch = (id: string, body: unknown) =>
  PATCH(new NextRequest(`http://localhost/api/admin/users/${id}`, { method: "PATCH", body: JSON.stringify(body) }), ctx(id));
const emailOf = (id: string) => db.select({ email: user.email }).from(user).where(eq(user.id, id)).get()!.email;

describe("changeNamesAsAdmin", () => {
  it("validates and reports the first bad field", () => {
    const id = createUser("Anna Huber");
    expect(changeNamesAsAdmin(id, { firstName: "Anna", lastName: "", nickname: null })).toEqual({ ok: false, field: "lastName" });
  });

  it("writes names and user.name and reports old and new values of changed fields only", () => {
    const id = createUser("Thomas Maier");
    setNames(id, { firstName: "Thomas", lastName: "Maier", nickname: null });
    const result = changeNamesAsAdmin(id, { firstName: "Thomas", lastName: "Maier", nickname: "Tom" });
    expect(result).toEqual({ ok: true, changed: ["nickname"], oldValues: { nickname: null }, newValues: { nickname: "Tom" } });
    expect(namesOf(id)!.nickname).toBe("Tom");
  });

  it("treats a user without a row as split from the name", () => {
    const id = createUser("Anna Maria Huber");
    const result = changeNamesAsAdmin(id, { firstName: "Anna Maria", lastName: "Huber", nickname: "" });
    expect(result).toEqual({
      ok: true,
      changed: ["firstName", "lastName"],
      oldValues: { firstName: "Anna", lastName: "Maria Huber" },
      newValues: { firstName: "Anna Maria", lastName: "Huber" },
    });
    expect(db.select({ name: user.name }).from(user).where(eq(user.id, id)).get()!.name).toBe("Anna Maria Huber");
  });

  it("changes nothing when nothing differs", () => {
    const id = createUser("Eva Lang");
    setNames(id, { firstName: "Eva", lastName: "Lang", nickname: null });
    expect(changeNamesAsAdmin(id, { firstName: "Eva", lastName: "Lang" })).toEqual({ ok: true, changed: [], oldValues: {}, newValues: {} });
  });
});

describe("sameCallName", () => {
  it("finds other users with the same call name, case-insensitive", () => {
    const a = createUser("Thomas Huber");
    const b = createUser("Thomas Maier");
    const c = createUser("Tobias Ast");
    setNames(a, { firstName: "Thomas", lastName: "Huber", nickname: null });
    setNames(b, { firstName: "Thomas", lastName: "Maier", nickname: null });
    setNames(c, { firstName: "Tobias", lastName: "Ast", nickname: "thomas" });
    expect(sameCallName("Thomas", b).map((u) => u.id).sort()).toEqual([a, c].sort());
    expect(sameCallName("  ", null)).toEqual([]);
  });
});

describe("admin user routes", () => {
  it("PATCH rejects invalid names with 400 and writes nothing, not even a changed e-mail", async () => {
    const admin = createUser("Boss Admin", "superadmin");
    const target = createUser("Nina Vogel");
    const before = emailOf(target);
    session.userId = admin;
    const res = await patch(target, { firstName: "Nina", lastName: "", email: "changed@example.test" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalidNames", field: "lastName" });
    expect(emailOf(target)).toBe(before);
    expect(namesOf(target)).toBeNull();
  });

  it("PATCH changes names, audits old and new values and ignores a body name", async () => {
    const admin = createUser("Boss Two", "superadmin");
    const target = createUser("Thomas Berg");
    setNames(target, { firstName: "Thomas", lastName: "Berg", nickname: null });
    session.userId = admin;
    const res = await patch(target, { name: "Hacked", firstName: "Thomas", lastName: "Berg", nickname: "Tom" });
    expect(res.status).toBe(200);
    expect(namesOf(target)).toEqual({ firstName: "Thomas", lastName: "Berg", nickname: "Tom" });
    expect(db.select({ name: user.name }).from(user).where(eq(user.id, target)).get()!.name).toBe("Thomas Berg");
    const log = db.select().from(auditLogs).where(eq(auditLogs.resourceId, target)).all().find((l) => l.action === "admin.user.update")!;
    const meta = JSON.parse(log.metadata!);
    expect(meta.changes).toContain("nickname");
    expect(meta.changes).not.toContain("name");
    expect(meta.oldValues.nickname).toBeNull();
    expect(meta.newValues.nickname).toBe("Tom");
  });

  it("PATCH keeps the permission rules: a plain admin cannot edit another admin", async () => {
    const admin = createUser("Plain Admin", "admin");
    const other = createUser("Other Admin", "admin");
    session.userId = admin;
    expect((await patch(other, { firstName: "X", lastName: "Y" })).status).toBe(403);
    expect(namesOf(other)).toBeNull();
  });

  it("GET user detail returns the split names, falling back to the split of the name", async () => {
    const admin = createUser("Boss Three", "superadmin");
    const target = createUser("Anna Maria Huber");
    session.userId = admin;
    const res = await getUser(new NextRequest(`http://localhost/api/admin/users/${target}`), ctx(target));
    expect((await res.json()).user).toMatchObject({ firstName: "Anna", lastName: "Maria Huber", nickname: null });
  });

  it("GET list with names=missingLastName returns exactly the users with an empty last name", async () => {
    const admin = createUser("Boss Four", "superadmin");
    const missing = createUser("Cher");
    setNames(missing, { firstName: "Cher", lastName: "Star", nickname: null });
    db.update(userNames).set({ lastName: "" }).where(eq(userNames.userId, missing)).run();
    const rowless = createUser("Anna Huber"); // no names row: the split of the name has a last name
    const rowlessSingle = createUser("Madonna"); // no names row and a single word: last name missing
    const full = createUser("Ida Voll");
    setNames(full, { firstName: "Ida", lastName: "Voll", nickname: "Idi" });
    session.userId = admin;
    const res = await listUsers(new NextRequest("http://localhost/api/admin/users?names=missingLastName&limit=100"));
    const items = (await res.json()).items as { id: string; lastName: string | null; nickname: string | null }[];
    const ids = items.map((u) => u.id);
    expect(ids).toContain(missing);
    expect(ids).not.toContain(full);
    expect(ids).not.toContain(rowless);
    expect(ids).toContain(rowlessSingle);
    expect(items.every((u) => !u.lastName)).toBe(true);
    const all = await listUsers(new NextRequest("http://localhost/api/admin/users?limit=100"));
    expect(((await all.json()).items as { id: string; nickname: string | null }[]).find((u) => u.id === full)!.nickname).toBe("Idi");
  });

  it("POST rejects missing names with 400 before creating anything", async () => {
    session.userId = createUser("Boss Six", "superadmin");
    const res = await createUserRoute(
      new NextRequest("http://localhost/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ firstName: "Nur", lastName: " ", email: "nur@example.test", password: "a-long-enough-password" }),
      })
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalidNames", field: "lastName" });
    expect(db.select().from(user).where(eq(user.email, "nur@example.test")).get()).toBeUndefined();
  });

  it("call-names route answers admins only", async () => {
    const admin = createUser("Boss Five", "superadmin");
    const a = createUser("Lena Eins");
    setNames(a, { firstName: "Lena", lastName: "Eins", nickname: null });
    session.userId = admin;
    const res = await callNames(new NextRequest("http://localhost/api/admin/users/call-names?name=lena"));
    expect(res.status).toBe(200);
    expect((await res.json()).users.map((u: { id: string }) => u.id)).toEqual([a]);
    session.userId = createUser("Normal User");
    expect((await callNames(new NextRequest("http://localhost/api/admin/users/call-names?name=lena"))).status).toBe(403);
  });
});
