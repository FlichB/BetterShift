// [fork] SPEC 12.55: "office@ abgleichen". Finds office@ events BetterShift made that no wanted entry owns any more
// (left over by fe8e458's bug, a lost outlook_events row, a duplicate of a lost create …) and cancels them through
// the worker's pacing. Never touches anything BetterShift did not make; never runs on its own.
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { formatDateToLocal } from "@/lib/date-utils";
import { logSystemEvent } from "@/lib/audit-log";
import { escapeHtml } from "@/lib/notify/render";
import type { OutlookCleanupFinishedMetadata } from "@/lib/outlook/audit";
import { dutyStartsAt } from "@/lib/outlook/desired";
import { GraphError, type GraphClient, type ListedEvent } from "@/lib/outlook/graph-client";
import { outlookCleanupEvents, outlookCleanupRuns, outlookEvents, type OutlookCleanupEvent } from "@/lib/outlook/schema";
import { backoffMs, loadDesiredPlaces } from "@/lib/outlook/sync";

/** How far ahead the scan reads office@; beyond every horizon and vacation BetterShift plans. */
export const SCAN_YEARS = 10;
/** A queued cancel that failed this often for other reasons than throttling is given up (shown as failed). */
export const MAX_CLEANUP_ATTEMPTS = 5;

/** One office@ event the cleanup would cancel, as the preview lists it. */
export interface CleanupCandidate {
  eventId: string;
  subject: string;
  /** Local date of the event's start (YYYY-MM-DD). */
  date: string;
  startsAt: Date;
  attendeeCount: number;
}

/** Event ids, iCalUIds and transaction ids office@ events of live outlook_events rows carry. */
export interface ProtectedRefs {
  eventIds: Set<string>;
  icalUids: Set<string>;
  transactionIds: Set<string>;
}

/** Local start of a listed event; Graph times come in GRAPH_TIME_ZONE with fractional seconds. */
export function listedStart(event: ListedEvent): Date {
  const [date, time = "00:00"] = event.start.dateTime.split("T");
  return dutyStartsAt(date, time.slice(0, 5));
}

/**
 * Whether BetterShift made this office@ event. Conservative on purpose:
 * - office@ must be the organizer and the event not already cancelled, and
 * - it carries BETTERSHIFT_MARKER (every create/update since SPEC 12.55), or
 * - for older events: a Graph transactionId (BetterShift sets one on every create; Outlook itself does not)
 *   AND a body linking to this instance's "/swaps" page (renderEventBody has always put it there).
 */
export function isBetterShiftEvent(event: ListedEvent, appUrl: string): boolean {
  if (!event.isOrganizer || event.isCancelled) return false;
  if (event.marked) return true;
  if (!event.transactionId?.trim()) return false;
  const link = `${appUrl}/swaps`.toLowerCase();
  const body = event.body.toLowerCase();
  return body.includes(link) || body.includes(escapeHtml(link));
}

/** BetterShift-made, not yet begun events that no live outlook_events row owns, nearest first. Duplicates fall out too. */
export function findOrphans(events: ListedEvent[], refs: ProtectedRefs, appUrl: string, now: Date): CleanupCandidate[] {
  const seen = new Set<string>();
  const result: CleanupCandidate[] = [];
  for (const event of events) {
    if (seen.has(event.id) || !isBetterShiftEvent(event, appUrl)) continue;
    seen.add(event.id);
    const startsAt = listedStart(event);
    if (startsAt.getTime() <= now.getTime()) continue; // begun events are never touched
    if (refs.eventIds.has(event.id)) continue;
    if (event.iCalUId && refs.icalUids.has(event.iCalUId)) continue;
    if (event.transactionId && refs.transactionIds.has(event.transactionId)) continue; // a create in flight
    result.push({ eventId: event.id, subject: event.subject, date: formatDateToLocal(startsAt), startsAt, attendeeCount: event.attendeeCount });
  }
  return result.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.eventId.localeCompare(b.eventId));
}

/**
 * Refs of the active outlook_events rows. A row still desired owns its event; an active row no longer desired is
 * cancelled by the regular sync itself (cancels first, SPEC 12.54), so the cleanup leaves it to the sync as well.
 * Returns how many rows are in the second group, for the preview.
 */
export function loadProtectedRefs(now: Date): { refs: ProtectedRefs; pendingSyncCancels: number } {
  const desired = new Set(loadDesiredPlaces(now).map((place) => place.key));
  const refs: ProtectedRefs = { eventIds: new Set(), icalUids: new Set(), transactionIds: new Set() };
  let pendingSyncCancels = 0;
  for (const row of db.select().from(outlookEvents).where(eq(outlookEvents.state, "active")).all()) {
    if (row.eventId) refs.eventIds.add(row.eventId);
    if (row.icalUid) refs.icalUids.add(row.icalUid);
    if (row.transactionId) refs.transactionIds.add(row.transactionId);
    if (!desired.has(row.eventKey) && row.startsAt.getTime() > now.getTime()) pendingSyncCancels++;
  }
  return { refs, pendingSyncCancels };
}

/** Reads office@ from now on and returns the orphans (the preview). */
export async function scanOrphans(client: GraphClient, now: Date, appUrl: string): Promise<{ orphans: CleanupCandidate[]; scanned: number; pendingSyncCancels: number }> {
  const to = new Date(now);
  to.setFullYear(to.getFullYear() + SCAN_YEARS);
  const events = await client.listEvents(now, to);
  const { refs, pendingSyncCancels } = loadProtectedRefs(now);
  return { orphans: findOrphans(events, refs, appUrl, now), scanned: events.length, pendingSyncCancels };
}

export const unfinishedRun = () => db.select().from(outlookCleanupRuns).where(isNull(outlookCleanupRuns.finishedAt)).get() ?? null;

/** Queues the given orphans as one run; the worker cancels them from its next tick on. */
export function enqueueCleanup(orphans: CleanupCandidate[], startedBy: string | null, now: Date): string {
  const runId = crypto.randomUUID();
  db.transaction((tx) => {
    tx.insert(outlookCleanupRuns).values({ id: runId, startedBy, startedAt: now, total: orphans.length }).run();
    for (const o of orphans) {
      const values = { runId, subject: o.subject.slice(0, 500), startsAt: o.startsAt, attendeeCount: o.attendeeCount, state: "pending" as const, attempts: 0, nextAttemptAt: null, lastError: null, doneAt: null };
      tx.insert(outlookCleanupEvents)
        .values({ eventId: o.eventId, ...values })
        .onConflictDoUpdate({ target: outlookCleanupEvents.eventId, set: values })
        .run();
    }
  });
  return runId;
}

export interface CleanupProgress {
  runId: string;
  startedAt: Date;
  finishedAt: Date | null;
  total: number;
  pending: number;
  cancelled: number;
  skipped: number;
  failed: number;
}

/** Progress of the latest run, or null when there never was one. */
export function cleanupProgress(): CleanupProgress | null {
  const run = db.select().from(outlookCleanupRuns).orderBy(asc(outlookCleanupRuns.startedAt)).all().at(-1);
  if (!run) return null;
  const counts = { pending: 0, cancelled: 0, skipped: 0, failed: 0 };
  for (const item of db.select({ state: outlookCleanupEvents.state }).from(outlookCleanupEvents).where(eq(outlookCleanupEvents.runId, run.id)).all()) counts[item.state]++;
  return { runId: run.id, startedAt: run.startedAt, finishedAt: run.finishedAt, total: run.total, ...counts };
}

function settle(item: OutlookCleanupEvent, state: "cancelled" | "skipped" | "failed", now: Date, lastError: string | null = null): void {
  db.update(outlookCleanupEvents)
    .set({ state, doneAt: now, nextAttemptAt: null, lastError })
    .where(eq(outlookCleanupEvents.eventId, item.eventId))
    .run();
}

/** Closes every unfinished run without pending entries and audit-logs its result. */
async function finishRuns(now: Date): Promise<void> {
  for (const run of db.select().from(outlookCleanupRuns).where(isNull(outlookCleanupRuns.finishedAt)).all()) {
    const pending = db
      .select({ id: outlookCleanupEvents.eventId })
      .from(outlookCleanupEvents)
      .where(and(eq(outlookCleanupEvents.runId, run.id), eq(outlookCleanupEvents.state, "pending")))
      .get();
    if (pending) continue;
    db.update(outlookCleanupRuns).set({ finishedAt: now }).where(eq(outlookCleanupRuns.id, run.id)).run();
    const progress = cleanupProgress();
    const counts = progress?.runId === run.id ? progress : { total: run.total, cancelled: 0, skipped: 0, failed: 0 };
    await logSystemEvent<OutlookCleanupFinishedMetadata>({
      action: "outlook.cleanup_finished",
      resourceType: "outlook",
      resourceId: run.id,
      metadata: { runId: run.id, total: counts.total, cancelled: counts.cancelled, skipped: counts.skipped, failed: counts.failed },
    }).catch((error) => console.error("[Outlook] Logging the cleanup result failed:", error));
  }
}

/**
 * Cancels up to `budget` queued orphans, nearest first; called by syncOutlook between its own cancels and its
 * upserts so both share MAX_CALLS_PER_RUN. Events without attendees are deleted (Graph refuses to cancel them).
 */
export async function processCleanupQueue(client: GraphClient, now: Date, budget: number, comment: string): Promise<{ used: number; authError: string | null }> {
  const items = db
    .select()
    .from(outlookCleanupEvents)
    .where(eq(outlookCleanupEvents.state, "pending"))
    .orderBy(asc(outlookCleanupEvents.startsAt))
    .all();
  if (items.length === 0) {
    if (unfinishedRun()) await finishRuns(now);
    return { used: 0, authError: null };
  }

  // An event a live row took over since the scan (a lost create found by its transaction id) is no orphan any more.
  const ids = items.map((item) => item.eventId);
  const owned = new Set(
    db
      .select({ eventId: outlookEvents.eventId })
      .from(outlookEvents)
      .where(and(eq(outlookEvents.state, "active"), inArray(outlookEvents.eventId, ids)))
      .all()
      .map((r) => r.eventId)
  );

  let used = 0;
  for (const item of items) {
    if (item.nextAttemptAt && item.nextAttemptAt.getTime() > now.getTime()) continue;
    if (item.startsAt.getTime() <= now.getTime() || owned.has(item.eventId)) {
      settle(item, "skipped", now);
      continue;
    }
    if (used >= budget) break;
    used++;
    try {
      try {
        await client.cancelEvent(item.eventId, comment);
      } catch (error) {
        if (!(error instanceof GraphError && error.status === 400) || error.isInvalidId) throw error;
        await client.deleteEvent(item.eventId);
      }
      settle(item, "cancelled", now);
    } catch (error) {
      if (error instanceof GraphError && error.isGone) {
        settle(item, "skipped", now); // already gone from office@
        continue;
      }
      if (error instanceof GraphError && error.isAuth) return { used, authError: error.message };
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      if (error instanceof GraphError && error.status === 429) {
        // Throttled: this one waits for Retry-After, the rest for the next tick.
        db.update(outlookCleanupEvents)
          .set({ nextAttemptAt: new Date(now.getTime() + (error.retryAfterMs ?? backoffMs(1))), lastError: message })
          .where(eq(outlookCleanupEvents.eventId, item.eventId))
          .run();
        break;
      }
      const attempts = item.attempts + 1;
      if (attempts >= MAX_CLEANUP_ATTEMPTS) settle(item, "failed", now, message);
      else
        db.update(outlookCleanupEvents)
          .set({ attempts, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)), lastError: message })
          .where(eq(outlookCleanupEvents.eventId, item.eventId))
          .run();
    }
  }
  await finishRuns(now);
  return { used, authError: null };
}
