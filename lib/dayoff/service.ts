// [fork] Dienstfrei service (design 4). Every write runs inside the caller's synchronous
// better-sqlite3 transaction; mails go through the outbox in the same transaction.
import { and, asc, eq, gte, inArray, isNull, lte, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendars, shiftSignups, shifts, user } from "@/lib/db/schema";
import { formatDateToLocal } from "@/lib/date-utils";
import { loadNames } from "@/lib/people/service"; // [fork] SPEC 12.49
import { logReconcileEventsLater } from "@/lib/dayoff/audit";
import { enqueueDayOff } from "@/lib/dayoff/enqueue";
import {
  checkAcceptDate,
  checkCounter,
  checkLock,
  checkMove,
  checkProposeDates,
  isFrozen,
  makeIsOff,
  moveRange,
  revalidate,
  transferStatus,
  type IsOff,
  type RuleResult,
} from "@/lib/dayoff/rules";
import { dayOffProposals, dayOffs, type DayOff, type DayOffProposal } from "@/lib/dayoff/schema";
import { REMINDER_AFTER_DAYS, type DayOffBoard, type DayOffTiming, type DayOffErrorCode, type DayOffView, type DropReason, type MoveOption, type StaffingDetail } from "@/lib/dayoff/types";
import { counterWindowEnd, type SlotMove } from "@/lib/swap/rules";
import { loadClosedSet, takenDates, type Tx } from "@/lib/dayoff/workdays";
import { addDays } from "@/lib/rotation/dates";
import type { StaffingIndex } from "@/lib/staffing/index";
import { loadStaffing } from "@/lib/staffing/load";
import { rotationDuties, rotationMembers, rotationSlotLocks, rotations, type Rotation } from "@/lib/rotation/schema";

export type { Reader, Tx } from "@/lib/dayoff/workdays";

export interface ReconcileEvent {
  dayOffId: string;
  kind: "reset" | "dropped";
  reason?: DropReason;
}

export interface ReconcileResult {
  created: number;
  transferred: number;
  dropped: number;
  reset: number;
  /** Audit events, logged by the caller outside the transaction. */
  events: ReconcileEvent[];
}

/** Window of Schließtage loaded around today; wide enough for every revalidated row. */
const CLOSED_FROM_DAYS = -31;
const CLOSED_TO_DAYS = 400;
/** Duties older than this are no longer compared with their holders. */
const DUTY_LOOKBACK_DAYS = -31;

/** Teilnehmer switched to "no Dienstfrei" (SPEC 12.40). Holders outside the rotation always get one. */
function excludedHolders(tx: Tx, rotationId: string): Set<string> {
  return new Set(
    tx
      .select({ userId: rotationMembers.userId })
      .from(rotationMembers)
      .where(and(eq(rotationMembers.rotationId, rotationId), eq(rotationMembers.dayOff, false)))
      .all()
      .map((m) => m.userId)
  );
}

function closedSetFor(tx: Tx, rotation: Rotation, today: string): Set<string> {
  return loadClosedSet(tx, rotation, addDays(today, CLOSED_FROM_DAYS), addDays(today, CLOSED_TO_DAYS));
}

/** Mindestbesetzung of the given holders (SPEC 12.44), from tomorrow over the Schließtage window. */
function staffingFor(tx: Tx, userIds: readonly string[], today: string, excludeDayOffIds: Iterable<string>): StaffingIndex {
  return loadStaffing(tx, userIds, addDays(today, 1), addDays(today, CLOSED_TO_DAYS), { excludeDayOffIds });
}

const detailOf = (staffing: StaffingIndex, userId: string, date: string): StaffingDetail | undefined => {
  const gap = staffing.gapIfAbsent(userId, date);
  return gap ? { date, present: gap.present, minimum: gap.minimum } : undefined;
};

/** Sets open proposals of a Dienstfrei to void (optionally only those matching `which`); no mail. */
function voidOpenProposals(tx: Tx, dayOffId: string, now: Date, which?: (date: string) => boolean): void {
  const open = tx
    .select({ id: dayOffProposals.id, date: dayOffProposals.date })
    .from(dayOffProposals)
    .where(and(eq(dayOffProposals.dayOffId, dayOffId), eq(dayOffProposals.status, "open")))
    .all()
    .filter((p) => !which || which(p.date));
  if (open.length === 0) return;
  tx.update(dayOffProposals)
    .set({ status: "void", resolvedAt: now })
    .where(inArray(dayOffProposals.id, open.map((p) => p.id)))
    .run();
}

function dropRow(tx: Tx, row: DayOff, reason: DropReason, now: Date, result: ReconcileResult): void {
  tx.update(dayOffs).set({ status: "dropped", dropReason: reason, date: null, updatedAt: now }).where(eq(dayOffs.id, row.id)).run();
  voidOpenProposals(tx, row.id, now);
  enqueueDayOff(tx, "day_off_dropped", row.id, "holder", null, now);
  result.dropped++;
  result.events.push({ dayOffId: row.id, kind: "dropped", reason });
}

/**
 * Gives a Dienstfrei to the new holder of its Platz (D14): standard/moved → standard,
 * locked/agreed → locked (without a date). A standard row keeps its old standard date
 * as a placeholder until the next revalidation recomputes it for the new holder.
 * Open proposals are voided; a locked result mails the new holder. The mail has no actor:
 * the new holder may be the one who triggered the swap and must still get it.
 */
function handOver(tx: Tx, row: DayOff, newUserId: string, now: Date): DayOff {
  const status = transferStatus(row.status);
  if (!status) return row;
  const locked = status === "locked";
  const updated = tx
    .update(dayOffs)
    .set({
      userId: newUserId,
      status,
      date: locked ? null : row.standardDate,
      agreedByUserId: null,
      // A lock stays with the Platz, including who set it and why.
      lockedByUserId: locked ? row.lockedByUserId : null,
      lockNote: locked ? row.lockNote : null,
      updatedAt: now,
    })
    .where(eq(dayOffs.id, row.id))
    .returning()
    .get();
  voidOpenProposals(tx, row.id, now);
  if (locked) enqueueDayOff(tx, "day_off_locked", row.id, "holder", null, now);
  return updated;
}

/**
 * Re-checks one row against the Arbeitstage (SPEC 12.38) and writes back any change.
 * `extraTaken` holds dates assigned to the same user earlier in the same pass.
 */
function revalidateOne(tx: Tx, row: DayOff, closed: ReadonlySet<string>, extraTaken: Iterable<string>, today: string, now: Date, timing: DayOffTiming, isFull: IsOff = () => false): { date: string | null; notify: "reset" | null } {
  const taken = takenDates(tx, row.userId, row.id);
  for (const date of extraTaken) taken.add(date);
  const isOff: IsOff = makeIsOff(closed, taken);
  const next = revalidate(row, isOff, today, timing, isFull);
  if (next.status !== row.status || next.date !== row.date || next.standardDate !== row.standardDate) {
    tx.update(dayOffs)
      .set({
        status: next.status,
        date: next.date,
        standardDate: next.standardDate,
        // agreed → locked: the agreement no longer holds
        ...(row.status === "agreed" && next.status === "locked" ? { agreedByUserId: null } : {}),
        updatedAt: now,
      })
      .where(eq(dayOffs.id, row.id))
      .run();
  }
  // Proposals on begun dates or on days that are no longer Arbeitstage cannot be accepted anymore.
  voidOpenProposals(tx, row.id, now, (date) => date <= today || isOff(date));
  return { date: next.date, notify: next.notify };
}

/** Revalidates a single Dienstfrei (e.g. after a transfer). Enqueues the reset mail; returns whether it was reset. */
export function revalidateRow(tx: Tx, rowId: string, now: Date): "reset" | null {
  const row = tx.select().from(dayOffs).where(eq(dayOffs.id, rowId)).get();
  if (!row) return null;
  const today = formatDateToLocal(now);
  if (isFrozen(row, today)) return null;
  const rotation = tx.select().from(rotations).where(eq(rotations.id, row.rotationId)).get();
  if (!rotation) return null;
  const staffing = staffingFor(tx, [row.userId], today, [row.id]);
  const { notify } = revalidateOne(tx, row, closedSetFor(tx, rotation, today), [], today, now, rotation.dayOffTiming, staffing.isFull(row.userId));
  if (notify === "reset") enqueueDayOff(tx, "day_off_reset", row.id, "holder", null, now);
  return notify;
}

/** Marks the giver's Dienstfrei as kept; a receiver who gets their own Platz back loses the mark. */
function keepOnSwap(tx: Tx, move: SlotMove, now: Date): void {
  const seat = (userId: string) => and(eq(dayOffs.shiftId, move.shiftId), eq(dayOffs.userId, userId), ne(dayOffs.status, "dropped"));
  tx.update(dayOffs).set({ keptOnSwap: true, updatedAt: now }).where(seat(move.fromUserId)).run();
  tx.update(dayOffs).set({ keptOnSwap: false, updatedAt: now }).where(and(seat(move.toUserId), eq(dayOffs.keptOnSwap, true))).run();
}

/**
 * Hands the Dienstfrei of a moved Platz to its new holder and revalidates it for them (SPEC 12.38).
 * A new holder without Dienstfrei drops it; a Platz coming from such a holder gets a fresh one (SPEC 12.40).
 * With the Dienstfrei before the duty it stays with the previous holder instead and the new holder
 * gets none for this Platz (SPEC 12.42).
 */
export function transferDayOff(tx: Tx, move: SlotMove, now: Date): void {
  // SPEC 12.42: with the Dienstfrei before the duty it stays with the previous holder on every swap.
  const rotation = tx
    .select({ timing: rotations.dayOffTiming })
    .from(rotationDuties)
    .innerJoin(rotations, eq(rotations.id, rotationDuties.rotationId))
    .where(eq(rotationDuties.shiftId, move.shiftId))
    .get();
  if (rotation?.timing === "before") {
    keepOnSwap(tx, move, now);
    return;
  }
  const today = formatDateToLocal(now);
  const row = tx
    .select()
    .from(dayOffs)
    .where(and(eq(dayOffs.shiftId, move.shiftId), eq(dayOffs.userId, move.fromUserId), ne(dayOffs.status, "dropped")))
    .get();
  if (row) {
    if (isFrozen(row, today)) return;
    if (excludedHolders(tx, row.rotationId).has(move.toUserId)) {
      dropRow(tx, row, "excluded", now, { created: 0, transferred: 0, dropped: 0, reset: 0, events: [] });
      return;
    }
    handOver(tx, row, move.toUserId, now);
    revalidateRow(tx, row.id, now);
    return;
  }
  const duty = tx
    .select({ rotationId: rotationDuties.rotationId, date: rotationDuties.date, enabled: rotations.dayOffEnabled })
    .from(rotationDuties)
    .innerJoin(rotations, eq(rotations.id, rotationDuties.rotationId))
    .where(and(eq(rotationDuties.shiftId, move.shiftId), eq(rotationDuties.kind, "duty")))
    .get();
  if (!duty?.enabled || duty.date < today || excludedHolders(tx, duty.rotationId).has(move.toUserId)) return;
  const existing = tx
    .select({ id: dayOffs.id })
    .from(dayOffs)
    .where(and(eq(dayOffs.shiftId, move.shiftId), eq(dayOffs.userId, move.toUserId), ne(dayOffs.status, "dropped")))
    .get();
  if (existing) return;
  // The date is assigned by the revalidation, as in reconcileRotation.
  const created = tx
    .insert(dayOffs)
    .values({ rotationId: duty.rotationId, shiftId: move.shiftId, dutyDate: duty.date, userId: move.toUserId, status: "standard", createdAt: now, updatedAt: now })
    .returning({ id: dayOffs.id })
    .get();
  revalidateRow(tx, created.id, now);
}

/**
 * Brings the Dienstfreie of one rotation in line with its current Plätze and Schließtage (D15–D17).
 * Rows that have begun (or are dropped) are never touched.
 */
export function reconcileRotation(tx: Tx, rotationId: string, now: Date): ReconcileResult {
  const result: ReconcileResult = { created: 0, transferred: 0, dropped: 0, reset: 0, events: [] };

  // 1. Load the rotation; a missing one has nothing to reconcile.
  const rotation = tx.select().from(rotations).where(eq(rotations.id, rotationId)).get();
  if (!rotation) return result;
  const today = formatDateToLocal(now);
  // SPEC 12.42: marks only exist under "before"; after switching back, rows follow their Platz again.
  if (rotation.dayOffTiming === "after") {
    tx.update(dayOffs).set({ keptOnSwap: false, updatedAt: now }).where(and(eq(dayOffs.rotationId, rotationId), eq(dayOffs.keptOnSwap, true))).run();
  }

  // 2. Active rows: everything not frozen (not dropped, not begun; locked rows are always active).
  const allRows = tx.select().from(dayOffs).where(eq(dayOffs.rotationId, rotationId)).all();
  const active = allRows.filter((r) => !isFrozen(r, today));

  // 3. Switched off: drop every active row and stop.
  if (!rotation.dayOffEnabled) {
    for (const row of active) dropRow(tx, row, "disabled", now, result);
    return result;
  }

  // 4. Rows whose duty was deleted (shift_id set null) are dropped.
  for (const row of active) {
    if (row.shiftId === null) dropRow(tx, row, "noDuty", now, result);
  }

  // 5. Duties of the rotation from a month back on, with their holders.
  const duties = tx
    .select({ shiftId: rotationDuties.shiftId, date: rotationDuties.date })
    .from(rotationDuties)
    .where(
      and(
        eq(rotationDuties.rotationId, rotationId),
        eq(rotationDuties.kind, "duty"),
        gte(rotationDuties.date, addDays(today, DUTY_LOOKBACK_DAYS))
      )
    )
    .all();
  const holdersByShift = new Map<string, string[]>();
  if (duties.length > 0) {
    const signups = tx
      .select({ shiftId: shiftSignups.shiftId, userId: shiftSignups.userId })
      .from(shiftSignups)
      .where(inArray(shiftSignups.shiftId, duties.map((d) => d.shiftId)))
      .all();
    for (const s of signups) holdersByShift.set(s.shiftId, [...(holdersByShift.get(s.shiftId) ?? []), s.userId]);
  }

  // 6. Per duty: pair orphaned rows with new holders, drop the rest, create missing rows.
  //    Holders switched to "no Dienstfrei" lose theirs and never receive one (SPEC 12.40).
  const excluded = excludedHolders(tx, rotationId);
  const created = new Set<string>();
  // SPEC 12.42: under "before" kept rows stay with their holder, and a holder who got the Platz by swap
  // (slot lock) gets no new row for it.
  const before = rotation.dayOffTiming === "before";
  const swapped = new Set(
    before && duties.length > 0
      ? tx
          .select({ shiftId: rotationSlotLocks.shiftId, userId: rotationSlotLocks.userId })
          .from(rotationSlotLocks)
          .where(inArray(rotationSlotLocks.shiftId, duties.map((d) => d.shiftId)))
          .all()
          .map((l) => `${l.shiftId}:${l.userId}`)
      : []
  );
  for (const duty of duties) {
    const holders = new Set(holdersByShift.get(duty.shiftId) ?? []);
    // A kept row whose holder holds the Platz again is a normal row.
    for (const row of active) {
      if (before && row.keptOnSwap && row.shiftId === duty.shiftId && holders.has(row.userId)) {
        tx.update(dayOffs).set({ keptOnSwap: false, updatedAt: now }).where(eq(dayOffs.id, row.id)).run();
        row.keptOnSwap = false;
      }
    }
    for (const row of active) {
      if (row.shiftId !== duty.shiftId || !excluded.has(row.userId)) continue;
      // [fork] A kept row (SPEC 12.40/12.42) also falls away for a holder switched to "no Dienstfrei"; begun rows are not active.
      if (holders.has(row.userId) || (before && row.keptOnSwap)) dropRow(tx, row, "excluded", now, result);
    }
    // Every non-dropped row counts as "has a Dienstfrei", including begun ones, so a holder never gets a second row.
    const rowsOfDuty = allRows.filter((r) => r.shiftId === duty.shiftId && r.status !== "dropped");
    const withRow = new Set(rowsOfDuty.map((r) => r.userId));
    // Only active rows can change hands; ordered by creation for a stable pairing.
    const orphans = active
      .filter((r) => r.shiftId === duty.shiftId && !holders.has(r.userId) && !(before && r.keptOnSwap))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    let newcomers = [...holders].filter((u) => !withRow.has(u) && !excluded.has(u)).sort();
    if (before) {
      newcomers = newcomers.filter((u) => !swapped.has(`${duty.shiftId}:${u}`));
    }

    while (orphans.length > 0 && newcomers.length > 0) {
      handOver(tx, orphans.shift()!, newcomers.shift()!, now);
      result.transferred++;
    }
    for (const orphan of orphans) dropRow(tx, orphan, "seatRemoved", now, result);
    // SPEC 12.42: at most as many non-dropped rows as seats.
    if (before) {
      const live = tx
        .select()
        .from(dayOffs)
        .where(and(eq(dayOffs.shiftId, duty.shiftId), ne(dayOffs.status, "dropped")))
        .all();
      let surplus = live.length - holders.size;
      // Kept rows go last, the newest first; begun rows are history and never dropped.
      const droppable = live
        .filter((r) => r.keptOnSwap && !isFrozen(r, today))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
      let alive = live.length;
      for (const row of droppable) {
        if (surplus <= 0) break;
        dropRow(tx, row, "seatRemoved", now, result);
        surplus--;
        alive--;
      }
      // New rows only for the seats still without one.
      newcomers = newcomers.slice(0, Math.max(0, holders.size - alive));
    }
    // A duty in the past gets no new Dienstfrei.
    if (duty.date < today) continue;
    for (const userId of newcomers) {
      // The date is assigned in step 7.
      const row = tx
        .insert(dayOffs)
        .values({ rotationId, shiftId: duty.shiftId, dutyDate: duty.date, userId, status: "standard", createdAt: now, updatedAt: now })
        .returning({ id: dayOffs.id })
        .get();
      created.add(row.id);
      result.created++;
    }
  }

  // 7. Revalidate every non-frozen row against the current Arbeitstage, per duty date, so earlier
  //    duties pick their day first (SPEC 12.44); per user the order is the same as before.
  //    Dates assigned in this pass count as taken.
  const closed = closedSetFor(tx, rotation, today);
  const rows = tx
    .select()
    .from(dayOffs)
    .where(eq(dayOffs.rotationId, rotationId))
    .orderBy(asc(dayOffs.dutyDate), asc(dayOffs.userId), asc(dayOffs.id))
    .all()
    .filter((r) => !isFrozen(r, today));
  // Standard rows are placed anew in this order, so they leave the index first; fixed rows stay in it.
  const staffing = staffingFor(tx, [...new Set(rows.map((r) => r.userId))], today, rows.filter((r) => r.status === "standard").map((r) => r.id));
  const assigned = new Map<string, Set<string>>();
  for (const row of rows) {
    const mine = assigned.get(row.userId) ?? new Set<string>();
    const { date, notify } = revalidateOne(tx, row, closed, mine, today, now, rotation.dayOffTiming, staffing.isFull(row.userId));
    staffing.place(row.id, row.userId, date);
    if (date) mine.add(date);
    assigned.set(row.userId, mine);
    // New rows only get their first date here; that is not a reset.
    if (notify === "reset" && !created.has(row.id)) {
      enqueueDayOff(tx, "day_off_reset", row.id, "holder", null, now);
      result.reset++;
      result.events.push({ dayOffId: row.id, kind: "reset" });
    }
  }

  // 8. Counts (and audit events) for the caller.
  return result;
}

/**
 * Reconciles every rotation, one transaction each, and logs the audit events afterwards.
 * A failing rotation rolls back alone and is logged; the others still run.
 */
export function reconcileAll(now: Date): void {
  const events: ReconcileEvent[] = [];
  for (const { id } of db.select({ id: rotations.id }).from(rotations).all()) {
    try {
      events.push(...db.transaction((tx) => reconcileRotation(tx, id, now)).events);
    } catch (error) {
      console.error("[dayoff] reconcile failed", id, error);
    }
  }
  logReconcileEventsLater(events);
}

/**
 * Open holder proposals older than REMINDER_AFTER_DAYS that were not reminded yet: one
 * manager reminder per Dienstfrei, then every proposal of the group is marked reminded.
 */
export function sendReminders(now: Date): number {
  const cutoff = new Date(now.getTime() - REMINDER_AFTER_DAYS * 86_400_000);
  return db.transaction((tx) => {
    const due = tx
      .select()
      .from(dayOffProposals)
      .where(
        and(
          eq(dayOffProposals.side, "holder"),
          eq(dayOffProposals.status, "open"),
          isNull(dayOffProposals.remindedAt),
          lte(dayOffProposals.createdAt, cutoff)
        )
      )
      .orderBy(asc(dayOffProposals.createdAt))
      .all();
    const groups = new Map<string, string[]>();
    for (const p of due) groups.set(p.dayOffId, [...(groups.get(p.dayOffId) ?? []), p.id]);
    for (const [dayOffId, ids] of groups) {
      enqueueDayOff(tx, "day_off_reminder", dayOffId, "managers", null, now, ids[0]);
      tx.update(dayOffProposals).set({ remindedAt: now }).where(inArray(dayOffProposals.id, ids)).run();
    }
    return groups.size;
  });
}

/** Reconciles the rotation owning a duty shift (after a signup change) and logs the audit events. */
export function reconcileForShift(shiftId: string, now: Date): void {
  const duty = db.select({ rotationId: rotationDuties.rotationId }).from(rotationDuties).where(eq(rotationDuties.shiftId, shiftId)).get();
  if (!duty) return;
  logReconcileEventsLater(db.transaction((tx) => reconcileRotation(tx, duty.rotationId, now)).events);
}

// ---------------------------------------------------------------------------
// User actions (SPEC 12.36–12.37). The routes check everything beyond
// "is the holder" and "is a manager" (passed in as actorIsManager).
// ---------------------------------------------------------------------------

export class DayOffServiceError extends Error {
  readonly detail: StaffingDetail | null;
  constructor(public readonly code: DayOffErrorCode, detail?: StaffingDetail) {
    super(code);
    this.name = "DayOffServiceError";
    this.detail = detail ?? null;
  }
}

function unwrap<T>(result: RuleResult<T>): T {
  if (!result.ok) throw new DayOffServiceError(result.code);
  return result.value;
}

/** Like unwrap, but a full day carries its staffing detail for the UI (SPEC 12.44). */
function unwrapStaffed<T>(result: RuleResult<T>, staffing: StaffingIndex, userId: string, dates: readonly string[]): T {
  if (!result.ok && result.code === "belowMinimum") {
    const date = [...dates].sort().find((d) => staffing.isFull(userId)(d)) ?? dates[0];
    throw new DayOffServiceError("belowMinimum", detailOf(staffing, userId, date));
  }
  return unwrap(result);
}

function loadRow(tx: Tx, id: string): DayOff {
  const row = tx.select().from(dayOffs).where(eq(dayOffs.id, id)).get();
  if (!row) throw new DayOffServiceError("notFound");
  return row;
}

function loadProposal(tx: Tx, id: string): DayOffProposal {
  const proposal = tx.select().from(dayOffProposals).where(eq(dayOffProposals.id, id)).get();
  if (!proposal) throw new DayOffServiceError("notFound");
  return proposal;
}

/** The holder's non-Arbeitstage for this row and the timing of its rotation. */
function rowContext(tx: Tx, row: DayOff, today: string): { isOff: IsOff; timing: DayOffTiming } {
  const rotation = tx.select().from(rotations).where(eq(rotations.id, row.rotationId)).get();
  if (!rotation) throw new DayOffServiceError("notFound");
  return { isOff: makeIsOff(closedSetFor(tx, rotation, today), takenDates(tx, row.userId, row.id)), timing: rotation.dayOffTiming };
}

function openProposalDates(tx: Tx, dayOffId: string): string[] {
  return tx
    .select({ date: dayOffProposals.date })
    .from(dayOffProposals)
    .where(and(eq(dayOffProposals.dayOffId, dayOffId), eq(dayOffProposals.status, "open")))
    .all()
    .map((p) => p.date);
}

/** Holder moves a standard/moved Dienstfrei within its week. */
export function moveDayOff(id: string, date: string, actorId: string, now: Date): DayOff {
  return db.transaction((tx) => {
    const row = loadRow(tx, id);
    if (row.userId !== actorId) throw new DayOffServiceError("notHolder");
    const today = formatDateToLocal(now);
    const { isOff, timing } = rowContext(tx, row, today);
    const staffing = staffingFor(tx, [row.userId], today, [row.id]);
    const next = unwrapStaffed(checkMove(row, date, isOff, today, timing, staffing.isFull(row.userId)), staffing, row.userId, [date]);
    return tx.update(dayOffs).set({ status: next.status, date: next.date, updatedAt: now }).where(eq(dayOffs.id, id)).returning().get();
  });
}

/** Manager locks a Dienstfrei: no date until one is agreed. Open proposals are voided. */
export function lockDayOff(id: string, note: string | null, actorId: string, now: Date): DayOff {
  return db.transaction((tx) => {
    const row = loadRow(tx, id);
    const today = formatDateToLocal(now);
    unwrap(checkLock(row, today));
    const updated = tx
      .update(dayOffs)
      .set({ status: "locked", date: null, lockedByUserId: actorId, lockNote: note?.trim() || null, agreedByUserId: null, updatedAt: now })
      .where(eq(dayOffs.id, id))
      .returning()
      .get();
    voidOpenProposals(tx, id, now);
    enqueueDayOff(tx, "day_off_locked", id, "holder", actorId, now);
    return updated;
  });
}

/** Holder proposes dates for a locked Dienstfrei (or other dates for an agreed one). One mail per call. */
export function proposeDates(id: string, dates: string[], actorId: string, now: Date): DayOffProposal[] {
  return db.transaction((tx) => {
    const row = loadRow(tx, id);
    if (row.userId !== actorId) throw new DayOffServiceError("notHolder");
    const today = formatDateToLocal(now);
    const staffing = staffingFor(tx, [row.userId], today, [row.id]);
    const valid = unwrapStaffed(
      checkProposeDates(row, dates, openProposalDates(tx, id), rowContext(tx, row, today).isOff, today, staffing.isFull(row.userId)),
      staffing,
      row.userId,
      dates
    );
    const created = tx
      .insert(dayOffProposals)
      .values(valid.map((date) => ({ dayOffId: id, date, side: "holder" as const, proposedByUserId: actorId, status: "open" as const, createdAt: now })))
      .returning()
      .all();
    enqueueDayOff(tx, "day_off_proposed", id, "managers", actorId, now, created[0].id);
    return created;
  });
}

/** Manager proposes a date to the holder; a full day needs `override` (SPEC 12.44). */
export function counterPropose(id: string, date: string, actorId: string, now: Date, override = false): DayOffProposal {
  return db.transaction((tx) => {
    const row = loadRow(tx, id);
    const today = formatDateToLocal(now);
    const staffing = staffingFor(tx, [row.userId], today, [row.id]);
    const valid = unwrapStaffed(
      checkCounter(row, date, openProposalDates(tx, id), rowContext(tx, row, today).isOff, today, override ? () => false : staffing.isFull(row.userId)),
      staffing,
      row.userId,
      [date]
    );
    const created = tx
      .insert(dayOffProposals)
      .values({ dayOffId: id, date: valid, side: "manager", proposedByUserId: actorId, status: "open", createdAt: now })
      .returning()
      .get();
    enqueueDayOff(tx, "day_off_countered", id, "holder", actorId, now, created.id);
    return created;
  });
}

/** A holder proposal is answered by a manager, a manager proposal by the holder. */
function assertOtherSide(proposal: DayOffProposal, row: DayOff, actorId: string, actorIsManager: boolean): void {
  const allowed = proposal.side === "holder" ? actorIsManager : row.userId === actorId;
  if (!allowed) throw new DayOffServiceError("forbidden");
}

const otherSide = (proposal: DayOffProposal) => (proposal.side === "holder" ? "managers" : "holder");

export function acceptProposal(proposalId: string, actorId: string, actorIsManager: boolean, now: Date, override = false): DayOff {
  return db.transaction((tx) => {
    const proposal = loadProposal(tx, proposalId);
    if (proposal.status !== "open") throw new DayOffServiceError("proposalNotOpen");
    const row = loadRow(tx, proposal.dayOffId);
    assertOtherSide(proposal, row, actorId, actorIsManager);
    const today = formatDateToLocal(now);
    const staffing = staffingFor(tx, [row.userId], today, [row.id]);
    // A manager proposal was already decided by the Verwaltung; only holder proposals are checked (SPEC 12.44).
    const isFull = proposal.side === "holder" && !override ? staffing.isFull(row.userId) : () => false;
    const date = unwrapStaffed(checkAcceptDate(row, proposal.date, rowContext(tx, row, today).isOff, today, isFull), staffing, row.userId, [proposal.date]);
    const updated = tx
      .update(dayOffs)
      .set({ status: "agreed", date, agreedByUserId: actorId, updatedAt: now })
      .where(eq(dayOffs.id, row.id))
      .returning()
      .get();
    tx.update(dayOffProposals)
      .set({ status: "accepted", resolvedByUserId: actorId, resolvedAt: now })
      .where(eq(dayOffProposals.id, proposalId))
      .run();
    voidOpenProposals(tx, row.id, now);
    enqueueDayOff(tx, "day_off_accepted", row.id, otherSide(proposal), actorId, now, proposalId);
    return updated;
  });
}

export function declineProposal(proposalId: string, reason: string | null, actorId: string, actorIsManager: boolean, now: Date): DayOffProposal {
  return db.transaction((tx) => {
    const proposal = loadProposal(tx, proposalId);
    if (proposal.status !== "open") throw new DayOffServiceError("proposalNotOpen");
    const row = loadRow(tx, proposal.dayOffId);
    assertOtherSide(proposal, row, actorId, actorIsManager);
    const declineReason = reason?.trim() || null;
    // A manager turning down the holder's wish has to say why.
    if (proposal.side === "holder" && !declineReason) throw new DayOffServiceError("reasonRequired");
    const updated = tx
      .update(dayOffProposals)
      .set({ status: "declined", declineReason, resolvedByUserId: actorId, resolvedAt: now })
      .where(eq(dayOffProposals.id, proposalId))
      .returning()
      .get();
    enqueueDayOff(tx, "day_off_declined", row.id, otherSide(proposal), actorId, now, proposalId);
    return updated;
  });
}

/**
 * Days of the standard week the holder may move to, with how many colleagues of the calendar are off then
 * and whether the day is full (SPEC 12.44).
 */
export function moveOptions(id: string, now: Date): MoveOption[] {
  return db.transaction((tx) => {
    const row = loadRow(tx, id);
    // Only a standard or moved Dienstfrei can be moved; locked/agreed ones go through proposals.
    if ((row.status !== "standard" && row.status !== "moved") || !row.standardDate) return [];
    const today = formatDateToLocal(now);
    const { isOff, timing } = rowContext(tx, row, today);
    // Full days stay listed (checkMove without isFull) and are only marked.
    const isFull = staffingFor(tx, [row.userId], today, [row.id]).isFull(row.userId);
    const dates = moveRange(row, timing).filter((date) => date === row.date || checkMove(row, date, isOff, today, timing).ok);
    if (dates.length === 0) return [];
    const rotation = tx.select({ calendarId: rotations.calendarId }).from(rotations).where(eq(rotations.id, row.rotationId)).get();
    const others = tx
      .select({ id: dayOffs.id, date: dayOffs.date })
      .from(dayOffs)
      .innerJoin(rotations, eq(rotations.id, dayOffs.rotationId))
      .where(and(eq(rotations.calendarId, rotation?.calendarId ?? ""), inArray(dayOffs.date, dates), ne(dayOffs.status, "dropped")))
      .all()
      .filter((o) => o.id !== row.id);
    return dates.map((date) => ({
      date,
      othersOff: others.filter((o) => o.date === date).length,
      isCurrent: date === row.date,
      isStandard: date === row.standardDate,
      full: date !== row.date && isFull(date),
    }));
  });
}

/** How long begun and dropped Dienstfreie stay on the holder's board. */
const BOARD_HISTORY_DAYS = 30;

function toViews(rows: DayOff[]): DayOffView[] {
  if (rows.length === 0) return [];
  const rotationRows = db
    .select({ id: rotations.id, calendarId: calendars.id, calendarName: calendars.name })
    .from(rotations)
    .innerJoin(calendars, eq(calendars.id, rotations.calendarId))
    .where(inArray(rotations.id, [...new Set(rows.map((r) => r.rotationId))]))
    .all();
  const rotationById = new Map(rotationRows.map((r) => [r.id, r]));
  const shiftIds = [...new Set(rows.map((r) => r.shiftId).filter((id): id is string => !!id))];
  const titles = new Map(
    shiftIds.length > 0
      ? db.select({ id: shifts.id, title: shifts.title }).from(shifts).where(inArray(shifts.id, shiftIds)).all().map((s) => [s.id, s.title])
      : []
  );
  const names = new Map(
    db
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(inArray(user.id, [...new Set(rows.map((r) => r.userId))]))
      .all()
      .map((u) => [u.id, u.name])
  );
  const nicknames = loadNames(rows.map((r) => r.userId)); // [fork] SPEC 12.49
  const proposals = db
    .select()
    .from(dayOffProposals)
    .where(inArray(dayOffProposals.dayOffId, rows.map((r) => r.id)))
    .orderBy(asc(dayOffProposals.createdAt), asc(dayOffProposals.date))
    .all();

  return rows
    .map((row): DayOffView => {
      const rotation = rotationById.get(row.rotationId);
      return {
        id: row.id,
        calendarId: rotation?.calendarId ?? "",
        calendarName: rotation?.calendarName ?? "",
        rotationId: row.rotationId,
        dutyDate: row.dutyDate,
        dutyTitle: (row.shiftId && titles.get(row.shiftId)) || "",
        holder: { id: row.userId, name: names.get(row.userId) ?? "", nickname: nicknames.get(row.userId)?.nickname ?? null },
        status: row.status,
        date: row.date,
        standardDate: row.standardDate,
        lockNote: row.lockNote,
        dropReason: row.dropReason,
        keptOnSwap: row.keptOnSwap,
        windowEnd: counterWindowEnd(row.dutyDate),
        proposals: proposals
          .filter((p) => p.dayOffId === row.id)
          .map((p) => ({ id: p.id, date: p.date, side: p.side, status: p.status, declineReason: p.declineReason, createdAt: p.createdAt.toISOString() })),
        canMove: false,
      };
    })
    .sort((a, b) => a.dutyDate.localeCompare(b.dutyDate) || a.holder.name.localeCompare(b.holder.name) || a.id.localeCompare(b.id));
}

/**
 * The Dienstfrei board: the user's own rows (active ones, plus begun and dropped ones for a month)
 * and every active row of the calendars they manage (locked rows are never frozen, so they are in).
 */
export function listDayOffBoard(userId: string, manageCalendarIds: string[], now: Date): DayOffBoard {
  const today = formatDateToLocal(now);
  const historyFrom = addDays(today, -BOARD_HISTORY_DAYS);
  const historySince = new Date(now.getTime() - BOARD_HISTORY_DAYS * 24 * 60 * 60 * 1000);
  const mine = db
    .select()
    .from(dayOffs)
    .where(eq(dayOffs.userId, userId))
    .all()
    .filter((row) => {
      if (row.status === "dropped") return row.updatedAt >= historySince;
      if (!isFrozen(row, today)) return true;
      return !!row.date && row.date >= historyFrom;
    });
  const manage =
    manageCalendarIds.length === 0
      ? []
      : db
          .select({ row: dayOffs })
          .from(dayOffs)
          .innerJoin(rotations, eq(rotations.id, dayOffs.rotationId))
          .where(and(inArray(rotations.calendarId, manageCalendarIds), ne(dayOffs.status, "dropped")))
          .all()
          .map((r) => r.row)
          .filter((row) => !isFrozen(row, today));
  return { mine: toViews(mine), manage: toViews(manage), manageCalendarIds };
}
