// [fork] Outlook switch and sync status of one rotation, for the rotations page (spec 12.24).
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { formatDateToLocal } from "@/lib/date-utils";
import { isOutlookConfigured } from "@/lib/outlook/config";
import { fingerprint, isTeamKey } from "@/lib/outlook/desired";
import { DEFAULT_HORIZON_MONTHS, horizonEnd, type HorizonCadence, type OutlookHorizon } from "@/lib/outlook/horizon";
import { outlookEvents } from "@/lib/outlook/schema";
import { loadDesiredPlaces } from "@/lib/outlook/sync";
import { rotations } from "@/lib/rotation/schema";
import { teamOutlookCalendarIds } from "@/lib/vacation/calendars";

export interface OutlookStatus {
  configured: boolean;
  enabled: boolean;
  total: number;
  synced: number;
  failed: number;
  pending: number;
  lastSyncedAt: string | null;
  errors: { shiftId: string; date: string; message: string }[];
  /** [fork] SPEC 12.47: months ahead (null = unlimited), cadence and the resulting last date office@ sends events for. */
  horizonMonths: number | null;
  horizonCadence: HorizonCadence;
  horizonEnd: string | null;
}

const MAX_ERRORS = 20;

export function setOutlookEnabled(rotationId: string, enabled: boolean): boolean {
  const updated = db
    .update(rotations)
    .set({ outlookEnabled: enabled, updatedAt: new Date() })
    .where(eq(rotations.id, rotationId))
    .returning({ id: rotations.id })
    .all();
  return updated.length > 0;
}

function horizonOf(rotationId: string): OutlookHorizon {
  const row = db
    .select({ months: rotations.outlookHorizonMonths, cadence: rotations.outlookHorizonCadence })
    .from(rotations)
    .where(eq(rotations.id, rotationId))
    .get();
  return row ?? { months: DEFAULT_HORIZON_MONTHS, cadence: "daily" };
}

/** [fork] SPEC 12.47 */
export function setOutlookHorizon(rotationId: string, horizon: OutlookHorizon): boolean {
  const updated = db
    .update(rotations)
    .set({ outlookHorizonMonths: horizon.months, outlookHorizonCadence: horizon.cadence, updatedAt: new Date() })
    .where(eq(rotations.id, rotationId))
    .returning({ id: rotations.id })
    .all();
  return updated.length > 0;
}

/**
 * [fork] SPEC 12.47: sent invitations of the rotation that this horizon would cancel. A Schließtermin (userId null) has
 * attendees only while the team switch of the rotation's calendar is on (SPEC 12.54); without them it is deleted
 * without a mail and left out. The former team copies are cancelled anyway (SPEC 12.54) and not counted.
 */
export function horizonCancelCount(rotationId: string, horizon: OutlookHorizon, now: Date): number {
  const end = horizonEnd(formatDateToLocal(now), horizon.months, horizon.cadence);
  if (end === null) return 0;
  const calendarId = db.select({ calendarId: rotations.calendarId }).from(rotations).where(eq(rotations.id, rotationId)).get()?.calendarId;
  const closuresInvite = calendarId !== undefined && teamOutlookCalendarIds().includes(calendarId);
  return db
    .select({ userId: outlookEvents.userId, eventKey: outlookEvents.eventKey, startsAt: outlookEvents.startsAt, eventId: outlookEvents.eventId, transactionId: outlookEvents.transactionId })
    .from(outlookEvents)
    .where(and(eq(outlookEvents.rotationId, rotationId), eq(outlookEvents.state, "active")))
    .all()
    .filter((r) => !isTeamKey(r.eventKey) && (r.userId !== null || closuresInvite) && (r.eventId !== null || r.transactionId !== null) && r.startsAt.getTime() > now.getTime() && formatDateToLocal(r.startsAt) > end).length;
}

export function outlookStatus(rotationId: string, enabled: boolean, now: Date): OutlookStatus {
  const horizon = horizonOf(rotationId);
  // [fork] SPEC 12.54: one event per entry; rows of the former team copies are only left to be cancelled.
  const places = enabled ? loadDesiredPlaces(now, rotationId) : [];
  const rows = db.select().from(outlookEvents).where(eq(outlookEvents.rotationId, rotationId)).all().filter((r) => !isTeamKey(r.eventKey));
  const byKey = new Map(rows.map((r) => [r.eventKey, r]));

  let synced = 0;
  for (const place of places) {
    const row = byKey.get(place.key);
    if (row?.state === "active" && row.eventId && !row.lastError && row.fingerprint === fingerprint(place.event)) synced++;
  }
  const failing = rows
    .filter((r) => r.lastError && r.startsAt.getTime() > now.getTime())
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  // One line per duty: the panel keys by shiftId and both Plätze of a duty usually fail together.
  const failingDuties = failing.filter((r, i) => failing.findIndex((o) => o.shiftId === r.shiftId) === i);
  const last = rows.reduce<Date | null>((max, r) => (r.syncedAt && (!max || r.syncedAt > max) ? r.syncedAt : max), null);

  return {
    configured: isOutlookConfigured(),
    enabled,
    total: places.length,
    synced,
    failed: failing.length,
    pending: Math.max(0, places.length - synced - failing.length),
    lastSyncedAt: last?.toISOString() ?? null,
    errors: failingDuties.slice(0, MAX_ERRORS).map((r) => ({ shiftId: r.shiftId, date: formatDateToLocal(r.startsAt), message: r.lastError! })),
    horizonMonths: horizon.months,
    horizonCadence: horizon.cadence,
    horizonEnd: horizonEnd(formatDateToLocal(now), horizon.months, horizon.cadence),
  };
}
