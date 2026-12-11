// [fork] SPEC 12.50: the generator preview names banned Teilnehmer; they still get Plätze.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { activeBans, isBanActive } from "@/lib/people/bans";
import { createRotation, previewGeneration } from "@/lib/rotation/service";
import { rotationInputFor, seedTeam } from "@/tests/helpers/seed";

const now = new Date(2026, 9, 21, 12, 0); // 2026-10-21 12:00
const ban = (id: string, banExpires: Date | null) =>
  db.update(user).set({ banned: true, banExpires }).where(eq(user.id, id)).run();

describe("isBanActive", () => {
  it("ignores an expired ban, like better-auth and isUserBanned", () => {
    expect(isBanActive({ banned: false, banExpires: null }, now)).toBe(false);
    expect(isBanActive({ banned: null, banExpires: null }, now)).toBe(false);
    expect(isBanActive({ banned: true, banExpires: null }, now)).toBe(true);
    expect(isBanActive({ banned: true, banExpires: new Date(2026, 9, 21, 11, 59) }, now)).toBe(false);
    expect(isBanActive({ banned: true, banExpires: new Date(2026, 9, 21, 12, 1) }, now)).toBe(true);
  });
});

describe("generator preview (SPEC 12.50)", () => {
  it("lists active bans in Teilnehmer order and does not skip them", async () => {
    const team = seedTeam({ members: 4 });
    const [m1, m2, m3, m4] = team.memberIds;
    const rotation = createRotation(rotationInputFor(team, team.memberIds), team.ownerId);
    ban(m3, new Date(2026, 11, 31, 12, 0));
    ban(m1, null);
    ban(m2, new Date(2026, 9, 1));

    const plan = await previewGeneration(rotation.id, "2026-11-02", "2026-11-30", now);
    expect(plan.bannedMembers).toEqual([
      { userId: m1, until: null },
      { userId: m3, until: "2026-12-31" },
    ]);
    expect(plan.entries.some((e) => e.userIds.includes(m1))).toBe(true);
    expect(activeBans(db, [m4], now)).toEqual([]);
    expect(activeBans(db, [], now)).toEqual([]);
  });
});
