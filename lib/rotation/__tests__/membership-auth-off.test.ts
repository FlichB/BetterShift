// [fork] SPEC 12.48: without sign-in (AUTH_ENABLED=false) nothing is locked.
import { describe, expect, it, vi } from "vitest";
import { canAdministerRotationMembership } from "@/lib/rotation/permissions";
import { seedTeam } from "@/tests/helpers/seed";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/feature-flags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/feature-flags")>()),
  isAuthEnabled: () => false,
}));

describe("canAdministerRotationMembership without sign-in", () => {
  it("allows everyone", async () => {
    const team = seedTeam({ members: 1 });
    expect(await canAdministerRotationMembership(null, team.calendarId)).toBe(true);
    expect(await canAdministerRotationMembership(team.memberIds[0], team.calendarId)).toBe(true);
  });
});
