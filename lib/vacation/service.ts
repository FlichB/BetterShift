// [fork] Urlaub workflow (SPEC 12.43, design §4–5). Permission checks of the Verwaltung live in the routes.
import { and, asc, eq, gt, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { formatDateToLocal } from "@/lib/date-utils";
import { comparePeople } from "@/lib/people/names"; // [fork] SPEC 12.49
import { loadNames } from "@/lib/people/service"; // [fork] SPEC 12.49
import { isOutlookConfigured } from "@/lib/outlook/config";
import { vacationKey } from "@/lib/outlook/desired";
import { outlookEvents } from "@/lib/outlook/schema";
import { logReconcileEventsLater } from "@/lib/dayoff/audit";
import type { ReconcileEvent } from "@/lib/dayoff/service";
import type { Tx } from "@/lib/rotation/service";
import { logResolved } from "@/lib/swap/audit";
import { expireDue, type ResolvedSwap } from "@/lib/swap/service";
import { applyAssignments, sentAffectedBy, simulate } from "@/lib/vacation/assign";
import { assignmentsFit, sentKeys } from "@/lib/vacation/substitute";
import { blockingRanges } from "@/lib/vacation/dates";
import { enqueueVacation } from "@/lib/vacation/enqueue";
import { VacationServiceError } from "@/lib/vacation/errors";
import { overlapsOf } from "@/lib/vacation/overlap";
import { canRequestVacation, managedUserIds } from "@/lib/vacation/permissions";
import { vacationChanges, vacations, type Vacation, type VacationChange } from "@/lib/vacation/schema";
import type { ChangeKind, ColleagueVacation, DateRange, Decision, DecisionOutcome, VacationBoard, VacationView } from "@/lib/vacation/types";
import { vacationCalendarIds, vacationMemberIds } from "@/lib/vacation/calendars"; // [fork] SPEC 12.58
import { checkCancel, checkChange, checkNewRange, EMPTY_DECISION } from "@/lib/vacation/validate";

export { EMPTY_DECISION, VacationServiceError };

// [fork] SPEC 12.46: a null time pair is a whole-day vacation, a set pair a timed absence.
type TimedRange = { startDate: string; endDate: string; startTime: string | null; endTime: string | null };
type RangeBody = TimedRange & { note: string | null };
const spanOf = (r: TimedRange) => ({ from: r.startDate, to: r.endDate, startTime: r.startTime, endTime: r.endTime });
const fail = (code: ConstructorParameters<typeof VacationServiceError>[0]): never => {
  throw new VacationServiceError(code);
};
const today = (now: Date) => formatDateToLocal(now);
// [fork] SPEC 12.56: the whole-day span a vacation puts in place; a timed absence overlaps no duty.
const wholeDays = (r: TimedRange): DateRange | null => (r.startTime === null ? { from: r.startDate, to: r.endDate } : null);
// The status checked up front may be stale by the time the write callback runs.
const ensureChanged = (result: { changes: number }): void => {
  if (result.changes === 0) fail("wrongStatus");
};

function loadVacation(id: string): Vacation {
  return db.select().from(vacations).where(eq(vacations.id, id)).get() ?? fail("notFound");
}
function loadChange(id: string): VacationChange {
  return db.select().from(vacationChanges).where(eq(vacationChanges.id, id)).get() ?? fail("notFound");
}
function reload(id: string): Vacation {
  return loadVacation(id);
}

/** Exactly one assignment per overlapped duty, and none for anything else. */
function coversOverlaps(shiftIds: string[], decision: Decision): boolean {
  const given = decision.assignments.map((a) => a.shiftId);
  return given.length === shiftIds.length && new Set(given).size === given.length && shiftIds.every((id) => given.includes(id));
}

/**
 * [fork] SPEC 12.56: writes the action, then hands every overlapped duty to its Ersatz and gives the person the
 * Rücktausch, and moves Dienstfreie off the vacation days – never regenerates a rotation.
 */
function decide<T>(userId: string, range: DateRange | null, actorId: string, now: Date, decision: Decision, write: (tx: Tx) => T, outcome?: DecisionOutcome): T {
  const overlaps = range ? overlapsOf(db, userId, range, today(now)) : [];
  if (!coversOverlaps(overlaps.map((o) => o.shiftId), decision)) fail("assignmentMissing");
  if (overlaps.length > 0) {
    // Like the public forceSwap: settle due offers first (expireDue logs them itself).
    expireDue(now);
    // The dialog's choices are re-derived, never trusted: offered Ersatz and Rücktausch, no two rows colliding.
    if (!assignmentsFit(db, userId, overlaps, range!, sentKeys(db), decision.assignments)) fail("assignmentInvalid");
    const affected = simulate((tx) =>
      sentAffectedBy(
        tx,
        userId,
        (t) => {
          write(t);
          applyAssignments(t, userId, decision.assignments, actorId, now);
        },
        today(now)
      )
    );
    if (affected.length > 0 && !decision.confirmSent) throw new VacationServiceError("sentAffected", affected);
    if (outcome) outcome.sentAffected = affected;
  }
  let events: ReconcileEvent[] = [];
  let cancelled: ResolvedSwap[] = [];
  const value = db.transaction((tx) => {
    const result = write(tx);
    const applied = applyAssignments(tx, userId, decision.assignments, actorId, now);
    events = applied.events;
    cancelled = applied.cancelled;
    return result;
  });
  logReconcileEventsLater(events);
  if (cancelled.length) void logResolved(cancelled).catch(console.error);
  return value;
}

export async function requestVacation(userId: string, body: RangeBody, now: Date): Promise<Vacation> {
  if (!canRequestVacation(userId)) fail("notEligible");
  const error = checkNewRange(spanOf(body), today(now), blockingRanges(db, userId));
  if (error) fail(error);
  return db.transaction((tx) => {
    const row = tx
      .insert(vacations)
      .values({ userId, startDate: body.startDate, endDate: body.endDate, startTime: body.startTime, endTime: body.endTime, note: body.note, status: "pending", requestedBy: userId, createdAt: now, updatedAt: now })
      .returning()
      .get();
    enqueueVacation(tx, "vacation_requested", row.id, userId, now);
    return row;
  });
}

export async function withdrawVacation(id: string, actorId: string, now: Date): Promise<Vacation> {
  const v = loadVacation(id);
  if (v.requestedBy !== actorId || v.userId !== actorId) fail("forbidden");
  if (v.status !== "pending") fail("wrongStatus");
  db.update(vacations).set({ status: "withdrawn", updatedAt: now }).where(eq(vacations.id, id)).run();
  return reload(id);
}

/**
 * [fork] SPEC 12.56: "Diensttausch anfordern" – the request stays pending and the person is asked to swap the
 * overlapped duty first. The route writes the audit entry.
 */
export function requestSwap(id: string, actorId: string, now: Date): Vacation {
  const v = loadVacation(id);
  if (v.status !== "pending") fail("wrongStatus");
  const span = wholeDays(v);
  if (!span || overlapsOf(db, v.userId, span, today(now)).length === 0) fail("noOverlap");
  db.transaction((tx) => {
    const written = tx
      .update(vacations)
      .set({ swapRequestedAt: now, swapRequestedBy: actorId, swapResolvedNotifiedAt: null, updatedAt: now })
      .where(and(eq(vacations.id, id), eq(vacations.status, "pending")))
      .run();
    ensureChanged(written);
    enqueueVacation(tx, "vacation_swap_requested", id, actorId, now);
  });
  return reload(id);
}

export async function rejectVacation(id: string, actorId: string, note: string, now: Date): Promise<Vacation> {
  const v = loadVacation(id);
  if (v.status !== "pending") fail("wrongStatus");
  db.transaction((tx) => {
    tx.update(vacations).set({ status: "rejected", decidedBy: actorId, decidedAt: now, decisionNote: note, updatedAt: now }).where(eq(vacations.id, id)).run();
    enqueueVacation(tx, "vacation_rejected", id, actorId, now);
  });
  return reload(id);
}

export async function approveVacation(id: string, actorId: string, now: Date, decision: Decision = EMPTY_DECISION, outcome?: DecisionOutcome): Promise<Vacation> {
  const v = loadVacation(id);
  if (v.status !== "pending") fail("wrongStatus");
  // Re-check: another vacation may have been approved since the request.
  const error = checkNewRange(spanOf(v), today(now), blockingRanges(db, v.userId, { vacationId: id }));
  if (error) fail(error);
  decide(v.userId, wholeDays(v), actorId, now, decision, (tx) => {
    ensureChanged(tx.update(vacations).set({ status: "approved", decidedBy: actorId, decidedAt: now, updatedAt: now }).where(and(eq(vacations.id, id), eq(vacations.status, "pending"))).run());
    const late = checkNewRange(spanOf(v), today(now), blockingRanges(tx, v.userId, { vacationId: id }));
    if (late) fail(late);
    enqueueVacation(tx, "vacation_approved", id, actorId, now);
  }, outcome);
  return reload(id);
}

export async function enterVacation(userId: string, body: RangeBody, actorId: string, now: Date, decision: Decision = EMPTY_DECISION, outcome?: DecisionOutcome): Promise<Vacation> {
  if (!canRequestVacation(userId)) fail("notEligible");
  const error = checkNewRange(spanOf(body), today(now), blockingRanges(db, userId));
  if (error) fail(error);
  const id = decide(userId, wholeDays(body), actorId, now, decision, (tx) => {
    const late = checkNewRange(spanOf(body), today(now), blockingRanges(tx, userId));
    if (late) fail(late);
    const row = tx
      .insert(vacations)
      .values({
        userId,
        startDate: body.startDate,
        endDate: body.endDate,
        startTime: body.startTime,
        endTime: body.endTime,
        note: body.note,
        status: "approved",
        requestedBy: actorId,
        decidedBy: actorId,
        decidedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    enqueueVacation(tx, "vacation_entered", row.id, actorId, now);
    return row.id;
  }, outcome);
  return reload(id);
}

export async function changeVacation(id: string, range: TimedRange, actorId: string, now: Date, decision: Decision = EMPTY_DECISION, outcome?: DecisionOutcome): Promise<Vacation> {
  const v = loadVacation(id);
  if (v.status !== "approved") fail("wrongStatus");
  const error = checkChange(spanOf(v), spanOf(range), today(now), blockingRanges(db, v.userId, { vacationId: id }));
  if (error) fail(error);
  decide(v.userId, wholeDays(range), actorId, now, decision, (tx) => {
    ensureChanged(tx.update(vacations).set({ startDate: range.startDate, endDate: range.endDate, startTime: range.startTime, endTime: range.endTime, updatedAt: now }).where(and(eq(vacations.id, id), eq(vacations.status, "approved"))).run());
    const late = checkChange(spanOf(v), spanOf(range), today(now), blockingRanges(tx, v.userId, { vacationId: id }));
    if (late) fail(late);
    // A pending change request of the person is answered by the direct change.
    tx.update(vacationChanges).set({ status: "rejected", decidedBy: actorId, decidedAt: now, updatedAt: now }).where(and(eq(vacationChanges.vacationId, id), eq(vacationChanges.status, "pending"))).run();
    enqueueVacation(tx, "vacation_changed", id, actorId, now, { previousStart: v.startDate, previousEnd: v.endDate });
  }, outcome);
  return reload(id);
}

export async function cancelVacation(id: string, actorId: string, now: Date): Promise<Vacation> {
  const v = loadVacation(id);
  if (v.status !== "approved") fail("wrongStatus");
  const error = checkCancel(spanOf(v), today(now));
  if (error) fail(error);
  decide(v.userId, null, actorId, now, EMPTY_DECISION, (tx) => {
    ensureChanged(tx.update(vacations).set({ status: "cancelled", decidedBy: actorId, decidedAt: now, updatedAt: now }).where(and(eq(vacations.id, id), eq(vacations.status, "approved"))).run());
    tx.update(vacationChanges).set({ status: "rejected", decidedBy: actorId, decidedAt: now, updatedAt: now }).where(and(eq(vacationChanges.vacationId, id), eq(vacationChanges.status, "pending"))).run();
    enqueueVacation(tx, "vacation_cancelled", id, actorId, now);
  });
  return reload(id);
}

export async function requestChange(
  id: string,
  actorId: string,
  body: { kind: ChangeKind; startDate?: string; endDate?: string; startTime?: string | null; endTime?: string | null; note: string | null },
  now: Date
): Promise<VacationChange> {
  const v = loadVacation(id);
  if (v.userId !== actorId) fail("forbidden");
  if (v.status !== "approved") fail("wrongStatus");
  if (db.select().from(vacationChanges).where(and(eq(vacationChanges.vacationId, id), eq(vacationChanges.status, "pending"))).get()) fail("changePending");
  const current = spanOf(v);
  if (body.kind === "cancel") {
    const error = checkCancel(current, today(now));
    if (error) fail(error);
  } else {
    if (!body.startDate || !body.endDate) fail("invalid");
    const error = checkChange(current, { from: body.startDate!, to: body.endDate!, startTime: body.startTime ?? null, endTime: body.endTime ?? null }, today(now), blockingRanges(db, v.userId, { vacationId: id }));
    if (error) fail(error);
  }
  return db.transaction((tx) => {
    const row = tx
      .insert(vacationChanges)
      .values({
        vacationId: id,
        kind: body.kind,
        startDate: body.kind === "change" ? body.startDate! : null,
        endDate: body.kind === "change" ? body.endDate! : null,
        startTime: body.kind === "change" ? (body.startTime ?? null) : null,
        endTime: body.kind === "change" ? (body.endTime ?? null) : null,
        note: body.note,
        status: "pending",
        requestedBy: actorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    enqueueVacation(tx, "vacation_change_requested", id, actorId, now, { changeId: row.id });
    return row;
  });
}

export async function approveChange(changeId: string, actorId: string, now: Date, decision: Decision = EMPTY_DECISION, outcome?: DecisionOutcome): Promise<VacationChange> {
  const c = loadChange(changeId);
  if (c.status !== "pending") fail("wrongStatus");
  const v = loadVacation(c.vacationId);
  if (v.status !== "approved") fail("wrongStatus");
  const current = spanOf(v);
  const error =
    c.kind === "cancel"
      ? checkCancel(current, today(now))
      : checkChange(current, { from: c.startDate!, to: c.endDate!, startTime: c.startTime, endTime: c.endTime }, today(now), blockingRanges(db, v.userId, { vacationId: v.id }));
  if (error) fail(error);
  const range = c.kind === "cancel" ? null : wholeDays({ startDate: c.startDate!, endDate: c.endDate!, startTime: c.startTime, endTime: c.endTime });
  decide(v.userId, range, actorId, now, decision, (tx) => {
    ensureChanged(tx.update(vacationChanges).set({ status: "approved", decidedBy: actorId, decidedAt: now, updatedAt: now }).where(and(eq(vacationChanges.id, changeId), eq(vacationChanges.status, "pending"))).run());
    const approvedOnly = and(eq(vacations.id, v.id), eq(vacations.status, "approved"));
    if (c.kind === "cancel") ensureChanged(tx.update(vacations).set({ status: "cancelled", updatedAt: now }).where(approvedOnly).run());
    else {
      ensureChanged(tx.update(vacations).set({ startDate: c.startDate!, endDate: c.endDate!, startTime: c.startTime, endTime: c.endTime, updatedAt: now }).where(approvedOnly).run());
      const late = checkChange(spanOf(v), { from: c.startDate!, to: c.endDate!, startTime: c.startTime, endTime: c.endTime }, today(now), blockingRanges(tx, v.userId, { vacationId: v.id }));
      if (late) fail(late);
    }
    // An approved cancel request reads like a cancellation for the person.
    if (c.kind === "cancel") enqueueVacation(tx, "vacation_cancelled", v.id, actorId, now, { changeId });
    else enqueueVacation(tx, "vacation_change_approved", v.id, actorId, now, { changeId, previousStart: v.startDate, previousEnd: v.endDate });
  }, outcome);
  return loadChange(changeId);
}

export async function rejectChange(changeId: string, actorId: string, note: string, now: Date): Promise<VacationChange> {
  const c = loadChange(changeId);
  if (c.status !== "pending") fail("wrongStatus");
  db.transaction((tx) => {
    tx.update(vacationChanges).set({ status: "rejected", decidedBy: actorId, decidedAt: now, decisionNote: note, updatedAt: now }).where(eq(vacationChanges.id, changeId)).run();
    enqueueVacation(tx, "vacation_change_rejected", c.vacationId, actorId, now, { changeId });
  });
  return loadChange(changeId);
}

export async function withdrawChange(changeId: string, actorId: string, now: Date): Promise<VacationChange> {
  const c = loadChange(changeId);
  if (c.requestedBy !== actorId) fail("forbidden");
  if (c.status !== "pending") fail("wrongStatus");
  db.update(vacationChanges).set({ status: "withdrawn", updatedAt: now }).where(eq(vacationChanges.id, changeId)).run();
  return loadChange(changeId);
}

/** [fork] SPEC 12.49: managed people with their nickname, by first then last name. */
function peopleOf(userIds: string[]): { id: string; name: string; nickname: string | null }[] {
  if (userIds.length === 0) return [];
  const names = loadNames(userIds);
  return db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, userIds))
    .all()
    .map((u) => ({ ...u, nickname: names.get(u.id)?.nickname ?? null, firstName: names.get(u.id)?.firstName ?? null, lastName: names.get(u.id)?.lastName ?? null }))
    .sort(comparePeople)
    .map(({ id, name, nickname }) => ({ id, name, nickname }));
}

function views(rows: Vacation[], today: string): VacationView[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const pending = db.select().from(vacationChanges).where(and(inArray(vacationChanges.vacationId, ids), eq(vacationChanges.status, "pending"))).all();
  const people = new Map(db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, [...new Set(rows.map((r) => r.userId))])).all().map((u) => [u.id, u.name]));
  const nicknames = loadNames(rows.map((r) => r.userId)); // [fork] SPEC 12.49
  return rows.map((r) => {
    const c = pending.find((p) => p.vacationId === r.id);
    return {
      id: r.id,
      user: { id: r.userId, name: people.get(r.userId) ?? "", nickname: nicknames.get(r.userId)?.nickname ?? null },
      startDate: r.startDate,
      endDate: r.endDate,
      startTime: r.startTime,
      endTime: r.endTime,
      note: r.note,
      status: r.status,
      decisionNote: r.decisionNote,
      // [fork] SPEC 12.56: open whole-day vacations carry the duty days they overlap.
      overlaps: r.startTime === null && (r.status === "pending" || r.status === "approved") ? overlapsOf(db, r.userId, { from: r.startDate, to: r.endDate }, today).map((o) => o.date) : [],
      // Once the resolution was mailed the request is answered, so it can be made again.
      swapRequested: r.status === "pending" && r.swapRequestedAt !== null && r.swapResolvedNotifiedAt === null,
      direct: r.requestedBy !== r.userId,
      pendingChange: c ? { id: c.id, kind: c.kind, startDate: c.startDate, endDate: c.endDate, startTime: c.startTime, endTime: c.endTime, note: c.note, status: c.status, decisionNote: c.decisionNote } : null,
    };
  });
}

/** Vacation events of the given people that failed to sync and have not begun. */
function outlookIssuesOf(userIds: string[], now: Date): VacationBoard["outlookIssues"] {
  if (userIds.length === 0 || !isOutlookConfigured()) return null;
  const rows = db
    .select({ key: outlookEvents.eventKey, error: outlookEvents.lastError, startsAt: outlookEvents.startsAt })
    .from(outlookEvents)
    .where(and(inArray(outlookEvents.userId, userIds), isNotNull(outlookEvents.lastError), gt(outlookEvents.startsAt, now)))
    .all()
    .filter((r) => r.key.startsWith(vacationKey("")))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  return rows.length ? { failed: rows.length, message: rows[0].error! } : null;
}

/** [fork] SPEC 12.58: everyone sharing an Urlaubskalender with the user, the user included; empty without one. */
function circleIds(userId: string): string[] {
  const ids = new Set<string>();
  for (const calendarId of vacationCalendarIds(userId)) for (const id of vacationMemberIds(calendarId)) ids.add(id);
  return [...ids];
}

/** [fork] SPEC 12.58: only the fields staff may see of a colleague's vacation. */
function colleagueViews(rows: Vacation[]): ColleagueVacation[] {
  if (rows.length === 0) return [];
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const people = new Map(db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, userIds)).all().map((u) => [u.id, u.name]));
  const names = loadNames(userIds);
  return rows.map((r) => ({
    id: r.id,
    user: { id: r.userId, name: people.get(r.userId) ?? "", nickname: names.get(r.userId)?.nickname ?? null },
    startDate: r.startDate,
    endDate: r.endDate,
    startTime: r.startTime,
    endTime: r.endTime,
    status: r.status as "pending" | "approved",
  }));
}

export async function listBoard(actorId: string, year: number, now: Date): Promise<VacationBoard> {
  const day = today(now);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const inYear = and(lte(vacations.startDate, yearEnd), gte(vacations.endDate, yearStart));
  const mine = db.select().from(vacations).where(and(eq(vacations.userId, actorId), inYear)).orderBy(asc(vacations.startDate)).all();
  const managed = [...(await managedUserIds(actorId))];
  const isManager = managed.length > 0;
  const team = isManager
    ? db.select().from(vacations).where(and(inArray(vacations.userId, managed), inArray(vacations.status, ["pending", "approved"]), inYear)).orderBy(asc(vacations.startDate)).all()
    : [];
  const withChange = new Set(
    isManager ? db.select({ id: vacationChanges.vacationId }).from(vacationChanges).where(eq(vacationChanges.status, "pending")).all().map((r) => r.id) : []
  );
  // Requests are not limited to the year: an open request must never hide behind the year switcher.
  const requests = isManager
    ? db
        .select()
        .from(vacations)
        .where(inArray(vacations.userId, managed))
        .orderBy(asc(vacations.startDate))
        .all()
        .filter((r) => r.status === "pending" || (r.status === "approved" && withChange.has(r.id)))
    : [];
  const people = isManager
    ? peopleOf(managed)
    : [];
  // [fork] SPEC 12.58: colleagues the caller does not manage, read-only and without private fields.
  const circle = circleIds(actorId);
  const managedSet = new Set(managed);
  const colleagueIds = circle.filter((id) => id !== actorId && !managedSet.has(id));
  const colleagues = colleagueIds.length
    ? db
        .select()
        .from(vacations)
        .where(and(inArray(vacations.userId, colleagueIds), inArray(vacations.status, ["pending", "approved"]), inYear))
        .orderBy(asc(vacations.startDate))
        .all()
    : [];
  return {
    mine: views(mine, day),
    team: views(team, day),
    requests: views(requests, day),
    people,
    colleagues: colleagueViews(colleagues),
    calendarPeople: peopleOf([...new Set([...managed, ...circle])]),
    isManager,
    canRequest: canRequestVacation(actorId),
    outlookIssues: isManager ? outlookIssuesOf(managed, now) : null,
  };
}
