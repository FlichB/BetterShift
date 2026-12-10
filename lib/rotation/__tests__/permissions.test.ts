import { describe, expect, it } from "vitest";
import { canAdministerRotationMembership, canManageRotations } from "@/lib/rotation/permissions";
import { createUser, seedTeam, setRole, shareCalendar } from "@/tests/helpers/seed";

describe("canManageRotations", () => {
  it("allows the owner, admin bundle holders and site admins", async () => {
    const team = seedTeam({ members: 2 });
    const calendarAdmin = createUser("KalAdmin");
    shareCalendar(team.calendarId, calendarAdmin, "admin", team.ownerId);
    const siteAdmin = createUser("SiteAdmin", "admin");

    expect(await canManageRotations(team.ownerId, team.calendarId)).toBe(true);
    expect(await canManageRotations(calendarAdmin, team.calendarId)).toBe(true);
    expect(await canManageRotations(siteAdmin, team.calendarId)).toBe(true);
  });

  it("denies Teilnehmer with Read, outsiders and guests", async () => {
    const team = seedTeam({ members: 2 });
    const outsider = createUser("Fremd");
    expect(await canManageRotations(team.memberIds[0], team.calendarId)).toBe(false);
    expect(await canManageRotations(outsider, team.calendarId)).toBe(false);
    expect(await canManageRotations(null, team.calendarId)).toBe(false);
  });
});

describe("canAdministerRotationMembership (SPEC 12.48)", () => {
  it("allows admins and superadmins", async () => {
    const team = seedTeam({ members: 1 });
    expect(await canAdministerRotationMembership(createUser("SiteAdmin", "admin"), team.calendarId)).toBe(true);
    expect(await canAdministerRotationMembership(createUser("Super", "superadmin"), team.calendarId)).toBe(true);
  });

  it("allows the owner only once they hold a site role", async () => {
    const team = seedTeam({ members: 1 });
    expect(await canAdministerRotationMembership(team.ownerId, team.calendarId)).toBe(false);
    setRole(team.ownerId, "admin");
    expect(await canAdministerRotationMembership(team.ownerId, team.calendarId)).toBe(true);
  });

  it("denies calendar admins by bundle, members, outsiders and guests", async () => {
    const team = seedTeam({ members: 1 });
    const calendarAdmin = createUser("KalAdmin");
    shareCalendar(team.calendarId, calendarAdmin, "admin", team.ownerId);
    expect(await canManageRotations(calendarAdmin, team.calendarId)).toBe(true);
    expect(await canAdministerRotationMembership(calendarAdmin, team.calendarId)).toBe(false);
    expect(await canAdministerRotationMembership(team.memberIds[0], team.calendarId)).toBe(false);
    expect(await canAdministerRotationMembership(createUser("Fremd"), team.calendarId)).toBe(false);
    expect(await canAdministerRotationMembership(null, team.calendarId)).toBe(false);
  });
});
