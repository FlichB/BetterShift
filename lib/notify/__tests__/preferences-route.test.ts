// [fork] SPEC 12.52: "Urlaub der anderen in Outlook" travels with the other notification switches.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET, PUT } from "@/app/api/notifications/preferences/route";
import { DEFAULT_PREFERENCES, getPreferences } from "@/lib/notify/preferences";
import { createUser } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

const url = "http://localhost/api/notifications/preferences";
const put = (body: unknown) => PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify(body) }));

describe("notification preferences route", () => {
  it("reads the new switch as on and stores it switched off", async () => {
    const userId = createUser("Kollegin");
    session.userId = userId;
    const read = await (await GET(new NextRequest(url))).json();
    expect(read.preferences.othersVacations).toBe(true);
    const res = await put({ ...DEFAULT_PREFERENCES, othersVacations: false });
    expect(res.status).toBe(200);
    expect((await res.json()).preferences.othersVacations).toBe(false);
    expect(getPreferences(userId).othersVacations).toBe(false);
  });

  it("rejects a body without the new switch", async () => {
    session.userId = createUser("Alt");
    const old: Record<string, boolean> = { ...DEFAULT_PREFERENCES };
    delete old.othersVacations;
    expect((await put(old)).status).toBe(400);
  });
});
