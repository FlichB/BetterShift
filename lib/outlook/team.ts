// [fork] SPEC 12.52/12.53: who gets the team events of a calendar, and the team copies of rotation entries.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendarShares, calendars, user } from "@/lib/db/schema";
import { notificationPreferences } from "@/lib/notify/schema";
import { buildRotationTeamEvents, type Attendee, type DutyForSync, type PlaceEvent, type TeamAudience } from "@/lib/outlook/desired";
import { isBanActive } from "@/lib/people/bans";
import { rotations } from "@/lib/rotation/schema";
import { teamOutlookCalendarIds } from "@/lib/vacation/calendars";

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

/** [fork] SPEC 12.53: team copies of the given duties and Dienstfreie whose rotation lies in a calendar with the team switch on. */
export function loadDesiredRotationTeamEvents(duties: DutyForSync[], dayOffs: PlaceEvent[], now: Date, calendarIds: string[] = teamOutlookCalendarIds()): PlaceEvent[] {
  if (calendarIds.length === 0 || (duties.length === 0 && dayOffs.length === 0)) return [];
  const rotationIds = [...new Set([...duties.map((d) => d.rotationId), ...dayOffs.map((d) => d.rotationId).filter((id): id is string => Boolean(id))])];
  const calendarOf = new Map(
    db
      .select({ id: rotations.id, calendarId: rotations.calendarId })
      .from(rotations)
      .where(and(inArray(rotations.id, rotationIds), inArray(rotations.calendarId, calendarIds)))
      .all()
      .map((r) => [r.id, r.calendarId] as const)
  );
  if (calendarOf.size === 0) return [];
  return buildRotationTeamEvents(duties, dayOffs, calendarOf, loadTeamAudience([...new Set(calendarOf.values())], now));
}
