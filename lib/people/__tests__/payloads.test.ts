// [fork] SPEC 12.49: person payloads carry the nickname; lists sort and the share search finds by it.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { calendars } from "@/lib/db/schema";
import { GET as searchUsers } from "@/app/api/users/search/route";
import { getCalendarMembers, seedPermissionBundles } from "@/lib/auth/permissions";
import { defaultBundleDefinitionsForNewCalendar } from "@/lib/permission-bundles";
import { setNames } from "@/lib/people/service";
import { createUser, shareCalendar } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

function seedPeople() {
  const ownerId = createUser("Zora Ziegler");
  setNames(ownerId, { firstName: "Zora", lastName: "Ziegler", nickname: null });
  const calendarId = crypto.randomUUID();
  db.insert(calendars).values({ id: calendarId, name: "Team", color: "#3b82f6", ownerId }).run();
  seedPermissionBundles(calendarId, defaultBundleDefinitionsForNewCalendar());
  const add = (firstName: string, lastName: string, nickname: string | null) => {
    const id = createUser(`${firstName} ${lastName}`);
    setNames(id, { firstName, lastName, nickname });
    return id;
  };
  const maier = add("Thomas", "Maier", "Tom");
  const anna = add("Anna", "Huber", null);
  const huber = add("Thomas", "Huber", null);
  for (const id of [maier, anna, huber]) shareCalendar(calendarId, id, "read", ownerId);
  return { ownerId, calendarId, maier, anna, huber };
}

describe("person payloads carry the nickname (SPEC 12.49)", () => {
  it("getCalendarMembers adds nicknames and sorts by first, then last name", async () => {
    const s = seedPeople();
    const members = (await getCalendarMembers(s.calendarId))!;
    expect(members.map((m) => m.name)).toEqual(["Anna Huber", "Thomas Huber", "Thomas Maier", "Zora Ziegler"]);
    expect(members.find((m) => m.id === s.maier)?.nickname).toBe("Tom");
    expect(members.filter((m) => m.id !== s.maier).map((m) => m.nickname)).toEqual([null, null, null]);
  });

  it("the share search finds a person by nickname and returns it", async () => {
    const s = seedPeople();
    session.userId = s.ownerId;
    // Same nickname as the shared Thomas Maier, who already has access and must not be offered again.
    const other = createUser("Thomas Maier");
    setNames(other, { firstName: "Thomas", lastName: "Maier", nickname: "Tom" });
    const res = await searchUsers(new NextRequest(`http://localhost/api/users/search?calendarId=${s.calendarId}&q=tom`));
    expect(res.status).toBe(200);
    const found = (await res.json()) as { id: string; name: string; nickname: string | null }[];
    expect(found.map((u) => u.id)).toContain(other);
    expect(found.map((u) => u.id)).not.toContain(s.maier);
    expect(found.find((u) => u.id === other)).toMatchObject({ name: "Thomas Maier", nickname: "Tom" });
  });
});
