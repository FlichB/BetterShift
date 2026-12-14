// [fork] SPEC 12.53/12.54: what switching the team switch on would send.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { teamPreview } from "@/lib/outlook/team-preview";
import { rotations } from "@/lib/rotation/schema";
import { isVacationTeamOutlookOn } from "@/lib/vacation/calendars";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";

describe("teamPreview", () => {
  it("counts the events the team would be added to and the distinct team invitees with the switch still off", async () => {
    const s = await seedDuties();
    db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
    const preview = teamPreview(s.team.calendarId, now);
    expect(isVacationTeamOutlookOn(s.team.calendarId)).toBe(false);
    expect(preview.events).toBeGreaterThan(0);
    expect(preview.people).toBe(s.team.memberIds.length + 1); // members and owner
    expect(preview.invitations).toBeGreaterThanOrEqual(preview.events);
    expect(preview.invitations).toBeGreaterThanOrEqual(preview.people);
    expect(preview.invitations).toBeLessThanOrEqual(preview.events * preview.people); // never to the holder
  });

  it("is empty for a rotation without Outlook", async () => {
    const s = await seedDuties();
    expect(teamPreview(s.team.calendarId, now)).toEqual({ events: 0, people: 0, invitations: 0 });
  });
});
