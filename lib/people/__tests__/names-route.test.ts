// [fork] SPEC 12.49: GET /api/user/names, the signed-in user's own names.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/user/names/route";
import { setNames } from "@/lib/people/service";
import { createUser } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ user: null as { id: string; name: string } | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => session.user }));

const get = () => GET(new NextRequest("http://localhost/api/user/names"));

describe("GET /api/user/names", () => {
  it("needs a session", async () => {
    session.user = null;
    expect((await get()).status).toBe(401);
  });

  it("returns the stored names", async () => {
    const id = createUser("Alt Name");
    setNames(id, { firstName: "Thomas", lastName: "Maier", nickname: "Tom" });
    session.user = { id, name: "Thomas Maier" };
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ firstName: "Thomas", lastName: "Maier", nickname: "Tom" });
  });

  it("splits the name of a user without a names row", async () => {
    const id = createUser("Bernd Ast");
    session.user = { id, name: "Bernd Ast" };
    expect(await (await get()).json()).toEqual({ firstName: "Bernd", lastName: "Ast", nickname: null });
  });
});
