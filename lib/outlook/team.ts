// [fork] SPEC 12.52–12.54: who gets the team's invitations of a calendar, and which of them each office@ event invites.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendarShares, calendars, user } from "@/lib/db/schema";
import { notificationPreferences } from "@/lib/notify/schema";
import { teamInvitees, type Attendee, type PlaceEvent, type TeamAudience } from "@/lib/outlook/desired";
import { isBanActive } from "@/lib/people/bans";
import { rotations } from "@/lib/rotation/schema";
import { teamOutlookCalendarIds, vacationCalendarIds } from "@/lib/vacation/calendars";

/** Owner and shares of each calendar, without banned accounts, accounts without e-mail and who opted out. Once per run. */
export function loadTeamAudience(calendarIds: string[], now: Date): TeamAudience {
  const audience: TeamAudience = new Map(calendarIds.map((id) => [id, new Map<string, Attendee>()]));
  if (calendarIds.length === 0) return audience;
  const owners = db.select({ calendarId: calendars.id, userId: calendars.ownerId }).from(calendars).where(inArray(calendars.id, calendarIds)).all();
  const shares = db.select({ calendarId: calendarShares.calendarId, userId: calendarShares.userId }).from(calendarShares).where(inArray(calendarShares.calendarId, calendarIds)).all();
  const pairs = [...owners, ...shares].filter((p): p is { calendarId: string; userId: string } => Boolean(p.userId));
  const memberIds = [...new Set(pairs.map((p) => p.userId))];
  if (memberIds.length === 0) return audience;
  const optedOut = new Set(
    db
      .select({ userId: notificationPreferences.userId })
      .from(notificationPreferences)
      .where(and(inArray(notificationPreferences.userId, memberIds), eq(notificationPreferences.othersVacations, false)))
      .all()
      .map((r) => r.userId)
  );
  const invitable = new Map<string, Attendee>();
  const accounts = db.select({ id: user.id, email: user.email, name: user.name, banned: user.banned, banExpires: user.banExpires }).from(user).where(inArray(user.id, memberIds)).all();
  for (const account of accounts) {
    const address = account.email?.trim().toLowerCase();
    if (address && !isBanActive(account, now) && !optedOut.has(account.id)) invitable.set(account.id, { address, name: account.name });
  }
  for (const { calendarId, userId } of pairs) {
    const attendee = invitable.get(userId);
    if (attendee) audience.get(calendarId)!.set(userId, attendee);
  }
  return audience;
}

/**
 * [fork] SPEC 12.54: the team's invitees of each event (by key, only events with at least one): for a Platz, Dienstfrei
 * or Schließtag the audience of the rotation's calendar, for an Urlaub that of all the person's Urlaubskalender – each
 * only while its team switch is on (`calendarIds`). The holder is never among them; the sync invites them anyway.
 */
export function loadTeamInvitees(places: PlaceEvent[], now: Date, calendarIds: string[] = teamOutlookCalendarIds()): Map<string, Attendee[]> {
  const result = new Map<string, Attendee[]>();
  if (calendarIds.length === 0 || places.length === 0) return result;
  const rotationIds = [...new Set(places.map((p) => p.rotationId).filter((id): id is string => Boolean(id)))];
  const calendarOf = new Map(
    rotationIds.length === 0
      ? []
      : db
          .select({ id: rotations.id, calendarId: rotations.calendarId })
          .from(rotations)
          .where(and(inArray(rotations.id, rotationIds), inArray(rotations.calendarId, calendarIds)))
          .all()
          .map((r) => [r.id, r.calendarId] as const)
  );
  // Memberships, accounts and preferences once per run, not per event.
  const audience = loadTeamAudience(calendarIds, now);
  const vacationCalendarsOf = new Map<string, string[]>(); // person → their Urlaubskalender with the team switch on
  for (const place of places) {
    let calendars: string[] = [];
    if (place.rotationId) {
      const calendarId = calendarOf.get(place.rotationId);
      if (calendarId) calendars = [calendarId];
    } else if (place.userId) {
      calendars = vacationCalendarsOf.get(place.userId) ?? vacationCalendarIds(place.userId).filter((id) => audience.has(id));
      vacationCalendarsOf.set(place.userId, calendars);
    }
    if (calendars.length === 0) continue;
    const team = teamInvitees(place, calendars, audience);
    if (team.length > 0) result.set(place.key, team);
  }
  return result;
}
