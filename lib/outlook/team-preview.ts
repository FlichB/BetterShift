// [fork] SPEC 12.53/12.54: how many events switching a calendar's team switch on would send to the team, and to how many people.
import { loadTeamInvitees } from "@/lib/outlook/team";
import { loadOwnPlaces } from "@/lib/outlook/sync";
import type { TeamPreview } from "@/lib/vacation/types";

export function teamPreview(calendarId: string, now: Date): TeamPreview {
  // SPEC 12.54: the events exist already for their holders; the switch adds the team as attendees.
  const team = [...loadTeamInvitees(loadOwnPlaces(now), now, [calendarId]).values()];
  const people = new Set(team.flatMap((attendees) => attendees.map((a) => a.address)));
  const invitations = team.reduce((sum, attendees) => sum + attendees.length, 0);
  return { events: team.length, people: people.size, invitations };
}
