// [fork] SPEC 12.53: how many team events switching a calendar's team switch on would send, and to how many people.
import { loadDesiredRotationTeamEvents } from "@/lib/outlook/team";
import { loadDesiredDayOffs, loadDesiredDuties, loadDesiredVacationTeamEvents } from "@/lib/outlook/sync";
import type { TeamPreview } from "@/lib/vacation/types";

export function teamPreview(calendarId: string, now: Date): TeamPreview {
  const events = [
    ...loadDesiredRotationTeamEvents(loadDesiredDuties(now), loadDesiredDayOffs(now), now, [calendarId]),
    ...loadDesiredVacationTeamEvents(now, undefined, [calendarId]),
  ];
  const people = new Set(events.flatMap((e) => e.event.attendees.map((a) => a.address)));
  const invitations = events.reduce((sum, e) => sum + e.event.attendees.length, 0);
  return { events: events.length, people: people.size, invitations };
}
