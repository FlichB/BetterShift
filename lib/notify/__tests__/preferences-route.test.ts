// [fork] SPEC 12.52: "Urlaub der anderen in Outlook" travels with the other notification switches.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET, PUT } from "@/app/api/notifications/preferences/route";
import { DEFAULT_PREFERENCES, getPreferences } from "@/lib/notify/preferences";
import { createUser, seedTeam } from "@/tests/helpers/seed";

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

  it("accepts a body without the new switch from an older client and keeps the stored value", async () => {
    const userId = createUser("Alt");
    session.userId = userId;
    await put({ ...DEFAULT_PREFERENCES, othersVacations: false });
    const old: Record<string, boolean> = { ...DEFAULT_PREFERENCES, myOffers: false };
    delete old.othersVacations;
    const res = await put(old);
    expect(res.status).toBe(200);
    expect((await res.json()).preferences).toEqual({ ...DEFAULT_PREFERENCES, myOffers: false, othersVacations: false });
    expect(getPreferences(userId)).toEqual({ ...DEFAULT_PREFERENCES, myOffers: false, othersVacations: false });
  });

  it("still rejects a non-boolean new switch", async () => {
    session.userId = createUser("Falsch");
    expect((await put({ ...DEFAULT_PREFERENCES, othersVacations: "no" })).status).toBe(400);
  });
});

// [fork] SPEC 12.57: the "Dienste ohne erfahrene Person" switch is shown only to the Verwaltung.
describe("notification preferences route: managesRotations", () => {
  const flag = async () => (await (await GET(new NextRequest(url))).json()).managesRotations;

  it("is true for the owner of a calendar and false for a plain member or a user without calendars", async () => {
    const team = seedTeam({ members: 1 });
    session.userId = team.ownerId;
    expect(await flag()).toBe(true);
    session.userId = team.memberIds[0];
    expect(await flag()).toBe(false);
    session.userId = createUser("Allein");
    expect(await flag()).toBe(false);
  });

  it("travels with the PUT response too", async () => {
    const team = seedTeam({ members: 1 });
    session.userId = team.ownerId;
    expect((await (await put(DEFAULT_PREFERENCES)).json()).managesRotations).toBe(true);
  });
});
