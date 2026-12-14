// [fork] Reconciles office@ events with the duties of Outlook-enabled rotations (spec 12.25).
// Local fingerprints decide what changed, so Graph is only called for real differences —
// including holder changes made through upstream signup routes, which fork code never sees.
// One event per Platz (spec 12.32); a swap is one cancel plus one create.
import { and, eq, gte, inArray } from "drizzle-orm"; // [fork] gte
import { db } from "@/lib/db";
import { shiftSignups, shifts, user } from "@/lib/db/schema";
import { formatDateToLocal } from "@/lib/date-utils";
import type { OutlookSyncFailedMetadata } from "@/lib/outlook/audit";
import { dayOffs } from "@/lib/dayoff/schema"; // [fork]
import { entryTitle } from "@/lib/rotation/entry-title"; // [fork]
import { userNames } from "@/lib/people/schema"; // [fork] SPEC 12.49
import { dayOffKey, desiredDayOffEvent, desiredEvents, desiredVacationEvent, dutyStartsAt, fingerprint, isTeamKey, withTeam, type DesiredEvent, type DutyForSync, type PlaceEvent } from "@/lib/outlook/desired";
import { isWithinHorizon } from "@/lib/outlook/horizon"; // [fork] SPEC 12.47
import { GraphError, usableEventId, type GraphClient, type GraphEvent } from "@/lib/outlook/graph-client";
import { outlookEvents, type OutlookEvent } from "@/lib/outlook/schema";
import { hasStarted } from "@/lib/rotation/dates";
import { rotationDuties, rotations } from "@/lib/rotation/schema";
import { vacations } from "@/lib/vacation/schema"; // [fork]
import { absenceTitle, vacationTitle } from "@/lib/vacation/title"; // [fork]
import { teamOutlookCalendarIds } from "@/lib/vacation/calendars"; // [fork] SPEC 12.52
import { loadTeamInvitees } from "@/lib/outlook/team"; // [fork] SPEC 12.54

// [fork] SPEC 12.53: Exchange Online allows about 30 messages per minute per mailbox; one run per interval tick.
export const MAX_CALLS_PER_RUN = 30;
const BACKOFF_MINUTES = [1, 5, 15, 60];
const MINUTE_MS = 60_000;

/** Wait before the next attempt; attempts counts failures so far (>= 1). */
export function backoffMs(attempts: number): number {
  return BACKOFF_MINUTES[Math.min(Math.max(attempts, 1), BACKOFF_MINUTES.length) - 1] * MINUTE_MS;
}

export type SyncFailure = OutlookSyncFailedMetadata;

export interface SyncOptions {
  renderBody: (event: DesiredEvent) => string;
  cancelComment: string;
  /** [fork] SPEC 12.47: text for an event that only left the Outlook horizon; falls back to cancelComment. */
  horizonCancelComment?: (months: number) => string;
  /** [fork] SPEC 12.52: text for a cancelled vacation event; falls back to cancelComment. */
  vacationCancelComment?: string;
  /** [fork] SPEC 12.54: text for a cancelled event the team is invited to (and for the former team copies); falls back to cancelComment. */
  teamCancelComment?: string;
  /** [fork] SPEC 12.54: text for an event the team is invited to that only left the Outlook horizon; falls back to horizonCancelComment. */
  teamHorizonCancelComment?: (months: number) => string;
  rotationId?: string;
  limit?: number;
  /**
   * [fork] SPEC 12.55: runs after the sync's own cancels and before its upserts with the calls left of the limit
   * ("office@ abgleichen" queue); returns how many it used.
   */
  afterCancels?: (budget: number) => Promise<{ used: number; authError: string | null }>;
}

export interface SyncResult {
  created: number;
  updated: number;
  cancelled: number;
  failures: SyncFailure[];
  authError: string | null;
  remaining: number;
}

type UpsertJob = { kind: "upsert"; place: PlaceEvent; fp: string; row: OutlookEvent | undefined };
type CancelJob = { kind: "cancel"; row: OutlookEvent; horizonMonths: number | null }; // [fork] SPEC 12.47
type Job = UpsertJob | CancelJob;

/** [fork] SPEC 12.47: event keys left out only because they lie beyond their rotation's Outlook horizon → that rotation's months. */
export type HorizonSkips = Map<string, number>;

/** Not-yet-begun duties of Outlook-enabled rotations up to each rotation's horizon (SPEC 12.47), with their holders' addresses. */
export function loadDesiredDuties(now: Date, rotationId?: string, skipped?: HorizonSkips): DutyForSync[] {
  const enabled = eq(rotations.outlookEnabled, true);
  const today = formatDateToLocal(now); // [fork] SPEC 12.47
  const rows = db
    .select({
      shiftId: rotationDuties.shiftId,
      rotationId: rotationDuties.rotationId,
      kind: rotationDuties.kind,
      date: rotationDuties.date,
      startTime: shifts.startTime,
      endTime: shifts.endTime,
      isAllDay: shifts.isAllDay,
      title: shifts.title,
      entryTitle: rotations.entryTitle,
      horizonMonths: rotations.outlookHorizonMonths, // [fork] SPEC 12.47
      horizonCadence: rotations.outlookHorizonCadence,
    })
    .from(rotationDuties)
    .innerJoin(rotations, eq(rotations.id, rotationDuties.rotationId))
    .innerJoin(shifts, eq(shifts.id, rotationDuties.shiftId))
    .where(rotationId ? and(enabled, eq(rotations.id, rotationId)) : enabled)
    .all()
    .filter((d) => !hasStarted(d.date, d.startTime, now))
    // Earliest first: with the per-run limit, the nearest duties are synced first.
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  if (rows.length === 0) return [];

  const holders = db
    .select({ shiftId: shiftSignups.shiftId, userId: shiftSignups.userId, email: user.email, name: user.name, firstName: userNames.firstName, nickname: userNames.nickname })
    .from(shiftSignups)
    .innerJoin(user, eq(user.id, shiftSignups.userId))
    .leftJoin(userNames, eq(userNames.userId, user.id)) // [fork] SPEC 12.49
    .where(inArray(shiftSignups.shiftId, rows.map((r) => r.shiftId)))
    .all();
  const result: DutyForSync[] = [];
  for (const { horizonMonths, horizonCadence, ...r } of rows) {
    const duty: DutyForSync = {
      ...r,
      isAllDay: Boolean(r.isAllDay),
      holders: holders.filter((h) => h.shiftId === r.shiftId).map(({ userId, email, name, firstName, nickname }) => ({ userId, email, name, firstName, nickname })),
    };
    if (isWithinHorizon(duty.date, today, horizonMonths, horizonCadence)) result.push(duty);
    // [fork] SPEC 12.47: Platz and Schließeintrag keys, so their cancellation can say when they come back.
    else if (skipped && horizonMonths !== null) for (const place of desiredEvents(duty)) skipped.set(place.key, horizonMonths);
  }
  return result;
}

/** [fork] Dated, not yet begun Dienstfreie of Outlook-enabled rotations up to the horizon (undated rows are not desired, so their events get cancelled). */
export function loadDesiredDayOffs(now: Date, rotationId?: string, skipped?: HorizonSkips): PlaceEvent[] {
  const today = formatDateToLocal(now);
  const enabled = and(eq(rotations.outlookEnabled, true), eq(rotations.dayOffEnabled, true));
  const rows = db
    .select({
      id: dayOffs.id,
      shiftId: dayOffs.shiftId,
      rotationId: dayOffs.rotationId,
      userId: dayOffs.userId,
      date: dayOffs.date,
      status: dayOffs.status,
      template: rotations.dayOffTitle,
      dutyTitle: shifts.title,
      email: user.email,
      name: user.name,
      firstName: userNames.firstName, // [fork] SPEC 12.49
      nickname: userNames.nickname,
      horizonMonths: rotations.outlookHorizonMonths, // [fork] SPEC 12.47
      horizonCadence: rotations.outlookHorizonCadence,
    })
    .from(dayOffs)
    .innerJoin(rotations, eq(rotations.id, dayOffs.rotationId))
    .innerJoin(user, eq(user.id, dayOffs.userId))
    .leftJoin(userNames, eq(userNames.userId, user.id))
    .leftJoin(shifts, eq(shifts.id, dayOffs.shiftId))
    .where(rotationId ? and(enabled, eq(rotations.id, rotationId)) : enabled)
    .all()
    .filter((r) => r.shiftId && r.date && r.date > today && ["standard", "moved", "agreed"].includes(r.status) && r.email?.trim())
    .sort((a, b) => a.date!.localeCompare(b.date!));

  const result: PlaceEvent[] = [];
  for (const r of rows) {
    // [fork] SPEC 12.47: a Dienstfrei counts by its own date.
    if (!isWithinHorizon(r.date!, today, r.horizonMonths, r.horizonCadence)) {
      if (skipped && r.horizonMonths !== null) skipped.set(dayOffKey(r.id, r.userId), r.horizonMonths);
      continue;
    }
    const holder = { userId: r.userId, email: r.email, name: r.name, firstName: r.firstName, nickname: r.nickname };
    result.push(
      desiredDayOffEvent({
        id: r.id,
        shiftId: r.shiftId!,
        rotationId: r.rotationId,
        userId: r.userId,
        date: r.date!,
        title: entryTitle(r.template, holder, r.dutyTitle ?? ""),
        holder,
      })
    );
  }
  return result;
}

/** [fork] Urlaub (SPEC 12.45): approved vacations of everyone with an email up to their last day, one event each; they belong to no rotation. */
export function loadDesiredVacations(now: Date, rotationId?: string): PlaceEvent[] {
  if (rotationId) return [];
  const today = formatDateToLocal(now);
  return db
    .select({ id: vacations.id, userId: vacations.userId, startDate: vacations.startDate, endDate: vacations.endDate, startTime: vacations.startTime, endTime: vacations.endTime, email: user.email, name: user.name, firstName: userNames.firstName, nickname: userNames.nickname })
    .from(vacations)
    .innerJoin(user, eq(user.id, vacations.userId))
    .leftJoin(userNames, eq(userNames.userId, user.id)) // [fork] SPEC 12.49
    .where(and(eq(vacations.status, "approved"), gte(vacations.endDate, today)))
    .all()
    .filter((r) => r.email?.trim())
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map((r) => {
      const holder = { userId: r.userId, email: r.email, name: r.name, firstName: r.firstName, nickname: r.nickname };
      return desiredVacationEvent({ id: r.id, userId: r.userId, startDate: r.startDate, endDate: r.endDate, startTime: r.startTime, endTime: r.endTime, title: r.startTime ? absenceTitle(holder) : vacationTitle(holder), holder });
    });
}

/** Every office@ event the enabled rotations want up to their horizon and every approved vacation (SPEC 12.45), each with only its holder invited. */
export function loadOwnPlaces(now: Date, rotationId?: string, skipped?: HorizonSkips): PlaceEvent[] {
  return [
    ...loadDesiredDuties(now, rotationId, skipped).flatMap(desiredEvents),
    ...loadDesiredDayOffs(now, rotationId, skipped), // [fork] Dienstfreie
    ...loadDesiredVacations(now, rotationId), // [fork] Urlaub, never limited by the horizon (SPEC 12.47)
  ];
}

/** [fork] SPEC 12.54: every wanted office@ event – one per entry, the holder and (team switch on) the team invited. */
export function loadDesiredPlaces(now: Date, rotationId?: string, skipped?: HorizonSkips): PlaceEvent[] {
  const places = loadOwnPlaces(now, rotationId, skipped);
  const team = loadTeamInvitees(places, now);
  return places.map((place) => withTeam(place, team.get(place.key) ?? []));
}

/** [fork] SPEC 12.54: whether an event's rotation lies in a calendar with the team switch on (so the team got it). */
function teamCalendarCheck(): (row: OutlookEvent) => boolean {
  const teamCalendars = new Set(teamOutlookCalendarIds());
  if (teamCalendars.size === 0) return () => false;
  const calendarOf = new Map(db.select({ id: rotations.id, calendarId: rotations.calendarId }).from(rotations).all().map((r) => [r.id, r.calendarId] as const));
  return (row) => Boolean(row.rotationId && teamCalendars.has(calendarOf.get(row.rotationId) ?? ""));
}

/** [fork] SPEC 12.47: an event that only left the horizon says when it comes back. */
function cancelCommentFor(job: CancelJob, options: SyncOptions, teamInvited: (row: OutlookEvent) => boolean): string {
  // [fork] SPEC 12.54: the former team copies (vacation ones included) are cancelled once, with the team text.
  if (isTeamKey(job.row.eventKey)) return options.teamCancelComment ?? options.cancelComment;
  // [fork] SPEC 12.52: vacation events never have a horizon and get their own text.
  if (options.vacationCancelComment && job.row.eventKey.startsWith("vacation:")) return options.vacationCancelComment;
  // [fork] SPEC 12.54: the team reads the cancel too, and the feed does not show it others' entries.
  const team = teamInvited(job.row);
  if (job.horizonMonths !== null) {
    if (team && options.teamHorizonCancelComment) return options.teamHorizonCancelComment(job.horizonMonths);
    if (options.horizonCancelComment) return options.horizonCancelComment(job.horizonMonths);
  }
  if (team && options.teamCancelComment) return options.teamCancelComment;
  return options.cancelComment;
}

function markSynced(key: string, values: Partial<OutlookEvent>, now: Date): void {
  db.update(outlookEvents)
    .set({ ...values, state: "active", transactionId: null, syncedAt: now, attempts: 0, nextAttemptAt: null, lastError: null })
    .where(eq(outlookEvents.eventKey, key))
    .run();
}

async function upsert(client: GraphClient, job: UpsertJob, now: Date, renderBody: SyncOptions["renderBody"], result: SyncResult): Promise<void> {
  const { place, fp, row } = job;
  const { event } = place;
  const startsAt = dutyStartsAt(place.date, place.startTime);
  const input = { ...event, bodyHtml: renderBody(event) };

  // A cancelled event of a duty that is wanted again starts over with a fresh event; so does a dry-run id under the real client.
  const eventId = row?.state === "active" ? usableEventId(client, row.eventId) : null;
  if (eventId) {
    try {
      await client.updateEvent(eventId, input);
      markSynced(place.key, { eventId, fingerprint: fp, startsAt, rotationId: place.rotationId }, now);
      result.updated++;
      return;
    } catch (error) {
      if (!(error instanceof GraphError && error.isGone)) throw error;
      // Deleted in office@ (or an id Graph cannot read): fall through and create it again.
    }
  }

  // Reuse the id of a create still in flight; anything else gets a new one.
  const pending = row?.state === "active" && !row.eventId ? row.transactionId : null;
  const transactionId = pending ?? crypto.randomUUID();
  const values = { rotationId: place.rotationId, startsAt, transactionId, state: "active" as const, eventId: null, fingerprint: null };
  db.insert(outlookEvents)
    .values({ eventKey: place.key, shiftId: place.shiftId, userId: place.userId, ...values })
    .onConflictDoUpdate({ target: outlookEvents.eventKey, set: values })
    .run();
  const created = await client.createEvent(input, transactionId);
  // A reused id may have returned an earlier event with old content: leave the fingerprint empty so the next run patches it.
  markSynced(place.key, { eventId: created.id, icalUid: created.iCalUId, fingerprint: pending ? null : fp, startsAt }, now);
  result.created++;
}

async function cancel(client: GraphClient, row: OutlookEvent, now: Date, comment: string, result: SyncResult): Promise<void> {
  // [fork] A dry-run id never reached office@: under the real client the row is only marked cancelled.
  const dryOnly = row.eventId !== null && usableEventId(client, row.eventId) === null;
  // A create whose response was lost may still have stored the event: find it by its transaction id.
  const eventId = dryOnly ? null : (row.eventId ?? (row.transactionId ? await client.findEventByTransactionId(row.transactionId, row.startsAt) : null));
  if (eventId) {
    try {
      await client.cancelEvent(eventId, comment);
    } catch (error) {
      if (error instanceof GraphError && error.isGone) {
        // [fork] Already gone, or an id Graph cannot read: nothing left to cancel.
      } else if (error instanceof GraphError && error.status === 400) {
        // Events without attendees are plain appointments, which cannot be cancelled: delete them.
        try {
          await client.deleteEvent(eventId);
        } catch (deleteError) {
          if (!(deleteError instanceof GraphError && deleteError.isGone)) throw deleteError;
        }
      } else throw error;
    }
  }
  db.update(outlookEvents)
    .set({ state: "cancelled", transactionId: null, syncedAt: now, attempts: 0, nextAttemptAt: null, lastError: null })
    .where(eq(outlookEvents.eventKey, row.eventKey))
    .run();
  result.cancelled++;
}

/** Stores the failure on the row; returns it when this is the duty's first failure in a row. */
function recordFailure(job: Job, error: unknown, now: Date): SyncFailure | null {
  const key = job.kind === "upsert" ? job.place.key : job.row.eventKey;
  const current = db.select().from(outlookEvents).where(eq(outlookEvents.eventKey, key)).get();
  if (!current) return null; // upsert inserts the row before calling Graph, cancel works on an existing row
  const attempts = current.attempts + 1;
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  const wait = error instanceof GraphError && error.retryAfterMs !== null ? error.retryAfterMs : backoffMs(attempts);
  db.update(outlookEvents)
    .set({ attempts, nextAttemptAt: new Date(now.getTime() + wait), lastError: message })
    .where(eq(outlookEvents.eventKey, key))
    .run();
  if (attempts > 1) return null;
  const date = job.kind === "upsert" ? job.place.date : formatDateToLocal(current.startsAt);
  return { rotationId: current.rotationId, shiftId: current.shiftId, date, message };
}

export async function syncOutlook(client: GraphClient, now: Date, options: SyncOptions): Promise<SyncResult> {
  const result: SyncResult = { created: 0, updated: 0, cancelled: 0, failures: [], authError: null, remaining: 0 };
  const skipped: HorizonSkips = new Map(); // [fork] SPEC 12.47
  const places = loadDesiredPlaces(now, options.rotationId, skipped);
  const rows = new Map(
    db
      .select()
      .from(outlookEvents)
      .where(options.rotationId ? eq(outlookEvents.rotationId, options.rotationId) : undefined)
      .all()
      .map((r) => [r.eventKey, r])
  );

  const desiredKeys = new Set(places.map((place) => place.key));
  // [fork] SPEC 12.54: cancels go first, nearest first. Upserts come in waves (a regenerated rotation changes hundreds of
  // events) and would otherwise fill every run's call limit, so office@ kept showing entries BetterShift no longer has.
  const cancels: CancelJob[] = [];
  for (const row of rows.values()) {
    if (row.state !== "active" || desiredKeys.has(row.eventKey)) continue;
    if (row.startsAt.getTime() <= now.getTime()) continue; // begun duties are never touched
    cancels.push({ kind: "cancel", row, horizonMonths: skipped.get(row.eventKey) ?? null });
  }
  cancels.sort((a, b) => a.row.startsAt.getTime() - b.row.startsAt.getTime());
  const jobs: Job[] = [...cancels];
  // Then the nearest changes first.
  const byDate = [...places].sort((a, b) => a.event.start.dateTime.localeCompare(b.event.start.dateTime));
  for (const place of byDate) {
    const fp = fingerprint(place.event);
    const row = rows.get(place.key);
    const liveId = row ? usableEventId(client, row.eventId) : null; // [fork] a dry-run id counts as no event under the real client
    if (row?.state === "active" && liveId && !row.lastError && row.fingerprint === fp) continue; // [fork] a stale error is cleared by the upsert
    // [fork] SPEC 12.52/12.54: from a vacation's last day on its sent event is left as it is, like a begun duty.
    if (row?.state === "active" && liveId && dutyStartsAt(place.date, place.startTime).getTime() <= now.getTime()) continue;
    jobs.push({ kind: "upsert", place, fp, row });
  }

  let teamInvited: ((row: OutlookEvent) => boolean) | null = null; // only looked up when something is cancelled
  const due = jobs.filter((job) => !job.row?.nextAttemptAt || job.row.nextAttemptAt.getTime() <= now.getTime());
  let budget = options.limit ?? MAX_CALLS_PER_RUN;
  let done = 0;
  // [fork] SPEC 12.55: the sync's cancels, then the cleanup queue's, then the upserts – all within one limit.
  const dueCancels = due.filter((job) => job.kind === "cancel");
  const dueUpserts = due.filter((job) => job.kind === "upsert");
  const runJobs = async (list: Job[]): Promise<boolean> => {
    for (const job of list) {
      if (budget <= 0) return true;
      budget--;
      done++;
      try {
        if (job.kind === "upsert") await upsert(client, job, now, options.renderBody, result);
        else await cancel(client, job.row, now, cancelCommentFor(job, options, (teamInvited ??= teamCalendarCheck())), result);
      } catch (error) {
        if (error instanceof GraphError && error.isAuth) {
          result.authError = error.message;
          return false;
        }
        const failure = recordFailure(job, error, now);
        if (failure) result.failures.push(failure);
      }
    }
    return true;
  };

  if (!(await runJobs(dueCancels))) return result;
  if (options.afterCancels && budget > 0) {
    const extra = await options.afterCancels(budget);
    budget -= extra.used;
    if (extra.authError) {
      result.authError = extra.authError;
      return result;
    }
  }
  if (!(await runJobs(dueUpserts))) return result;
  result.remaining = Math.max(0, due.length - done);
  return result;
}

/** "Jetzt abgleichen": duties waiting for their backoff become due immediately. */
export function resetBackoff(rotationId: string): void {
  db.update(outlookEvents).set({ nextAttemptAt: null }).where(eq(outlookEvents.rotationId, rotationId)).run();
}

const toMinute = (dateTime: string) => dateTime.slice(0, 16);
const addressSet = (attendees: { address: string }[]) =>
  attendees
    .map((a) => a.address.toLowerCase())
    .sort()
    .join(",");

/** Whether office@ still shows what the duty wants (Graph adds fractional seconds to times). */
export function eventMatches(actual: GraphEvent, wanted: DesiredEvent): boolean {
  return (
    actual.subject === wanted.subject &&
    toMinute(actual.start.dateTime) === toMinute(wanted.start.dateTime) &&
    toMinute(actual.end.dateTime) === toMinute(wanted.end.dateTime) &&
    actual.isAllDay === wanted.isAllDay &&
    addressSet(actual.attendees) === addressSet(wanted.attendees)
  );
}

/**
 * Nightly full reconcile (spec 12.25): reads every synced future event and marks manual changes
 * in office@ so the next syncOutlook run repairs them.
 */
export async function verifyOutlook(
  client: GraphClient,
  now: Date,
  rotationId?: string
): Promise<{ drifted: number; authError: string | null; throttled?: boolean }> {
  const wanted = new Map(loadDesiredPlaces(now, rotationId).map((p) => [p.key, p.event]));
  const rows = db
    .select()
    .from(outlookEvents)
    .where(eq(outlookEvents.state, "active"))
    .all()
    .filter((r) => r.eventId && wanted.has(r.eventKey));

  let drifted = 0;
  const clear = (eventKey: string) =>
    db.update(outlookEvents).set({ eventId: null, fingerprint: null, transactionId: null }).where(eq(outlookEvents.eventKey, eventKey)).run();
  for (const row of rows) {
    // [fork] A dry-run id under the real client: forget it so the next sync creates a real event.
    if (!usableEventId(client, row.eventId)) {
      clear(row.eventKey);
      drifted++;
      continue;
    }
    try {
      const actual = await client.getEvent(row.eventId!);
      if (!actual || actual.isCancelled) {
        clear(row.eventKey);
        drifted++;
      } else if (!eventMatches(actual, wanted.get(row.eventKey)!)) {
        db.update(outlookEvents).set({ fingerprint: null }).where(eq(outlookEvents.eventKey, row.eventKey)).run();
        drifted++;
      }
    } catch (error) {
      if (error instanceof GraphError && error.isAuth) return { drifted, authError: error.message };
      // [fork] An id Graph cannot read heals like a deleted event: the next sync creates it again.
      if (error instanceof GraphError && error.isGone) {
        clear(row.eventKey);
        drifted++;
        continue;
      }
      // Throttled: stop here and let a later tick repeat the whole verify.
      if (error instanceof GraphError && error.status === 429) return { drifted, authError: null, throttled: true };
      console.error(`[Outlook] Verifying event ${row.eventKey} failed:`, error);
    }
  }
  return { drifted, authError: null };
}
