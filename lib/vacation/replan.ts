// [fork] Urlaub: what a vacation action resolves to, and its preview (SPEC 12.43 points 3–5, 7; SPEC 12.56).
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { formatDateToLocal } from "@/lib/date-utils";
import { addDays } from "@/lib/rotation/dates";
import { hasExperienced, shiftExperience } from "@/lib/rotation/experience"; // [fork] SPEC 12.57
import type { Tx, VacationOverride } from "@/lib/rotation/service";
import { SwapServiceError } from "@/lib/swap/service";
import { applyAssignments, sentAffectedBy, simulate } from "@/lib/vacation/assign";
import { approvedRanges, type Reader } from "@/lib/vacation/dates";
import { overlapsOf } from "@/lib/vacation/overlap";
import { vacationChanges, vacations } from "@/lib/vacation/schema";
import { staffingGaps, targetRange } from "@/lib/vacation/staffing";
import { assignmentsFit, emptyTaken, overlapOptions, sentKeys, take } from "@/lib/vacation/substitute";
import type { Assignment, DateRange, SentAffected, VacationAction, VacationPreview, VacationSpan } from "@/lib/vacation/types";
import { VacationServiceError } from "@/lib/vacation/errors";

const later = (a: string, b: string) => (a > b ? a : b);
const earlier = (a: string, b: string) => (a < b ? a : b);

/**
 * The user, their approved whole-day ranges after the action, the first date that can change, and whether
 * planning is affected at all (`replan`: a whole-day vacation is involved before or after the action, SPEC 12.46).
 */
export function resolveAction(reader: Reader, action: VacationAction, today: string): { userId: string; override: VacationOverride; changedFrom: string; replan: boolean } {
  const tomorrow = addDays(today, 1);
  const without = (userId: string, id: string | null): DateRange[] => {
    const own = reader.select({ id: vacations.id, from: vacations.startDate, to: vacations.endDate }).from(vacations).where(eq(vacations.userId, userId)).all();
    const approved = approvedRanges(reader, [userId]).get(userId) ?? [];
    const skip = own.find((v) => v.id === id);
    return approved.filter((r) => !(skip && r.from === skip.from && r.to === skip.to));
  };
  const load = (id: string) => {
    const row = reader.select().from(vacations).where(eq(vacations.id, id)).get();
    if (!row) throw new VacationServiceError("notFound");
    return row;
  };
  const isWhole = (span: { startTime: string | null }) => span.startTime === null;
  const result = (userId: string, ranges: DateRange[], from: string, replan: boolean) => ({
    userId,
    override: { userId, ranges: ranges.sort((a, b) => a.from.localeCompare(b.from)) },
    changedFrom: later(from, tomorrow),
    replan,
  });
  // A timed absence never enters the generator's ranges.
  const add = (span: VacationSpan): DateRange[] => (isWhole(span) ? [{ from: span.from, to: span.to }] : []);

  switch (action.kind) {
    case "enter": {
      const span = { from: action.startDate, to: action.endDate, startTime: action.startTime, endTime: action.endTime };
      return result(action.userId, [...without(action.userId, null), ...add(span)], action.startDate, isWhole(span));
    }
    case "approve": {
      const v = load(action.vacationId);
      return result(v.userId, [...without(v.userId, v.id), ...add({ from: v.startDate, to: v.endDate, startTime: v.startTime, endTime: v.endTime })], v.startDate, isWhole(v));
    }
    case "change": {
      const v = load(action.vacationId);
      const next = { from: action.startDate, to: action.endDate, startTime: action.startTime, endTime: action.endTime };
      return result(v.userId, [...without(v.userId, v.id), ...add(next)], earlier(v.startDate, action.startDate), isWhole(v) || isWhole(next));
    }
    case "cancel": {
      const v = load(action.vacationId);
      return result(v.userId, without(v.userId, v.id), v.startDate, isWhole(v));
    }
    case "approveChange": {
      const c = reader.select().from(vacationChanges).where(eq(vacationChanges.id, action.changeId)).get();
      if (!c) throw new VacationServiceError("notFound");
      const v = load(c.vacationId);
      if (c.kind === "cancel") return result(v.userId, without(v.userId, v.id), v.startDate, isWhole(v));
      const next = { from: c.startDate!, to: c.endDate!, startTime: c.startTime, endTime: c.endTime };
      return result(v.userId, [...without(v.userId, v.id), ...add(next)], earlier(v.startDate, c.startDate!), isWhole(v) || isWhole(next));
    }
  }
}

const wholeDays = (span: { startDate: string; endDate: string; startTime: string | null }): DateRange | null =>
  span.startTime === null ? { from: span.startDate, to: span.endDate } : null;

/** [fork] SPEC 12.56: the whole-day span the action puts in place; null for a timed absence or a cancellation. */
function actionRange(reader: Reader, action: VacationAction): DateRange | null {
  switch (action.kind) {
    case "enter":
    case "change":
      return wholeDays(action);
    case "approve": {
      const v = reader.select().from(vacations).where(eq(vacations.id, action.vacationId)).get();
      return v ? wholeDays(v) : null;
    }
    case "cancel":
      return null;
    case "approveChange": {
      const c = reader.select().from(vacationChanges).where(eq(vacationChanges.id, action.changeId)).get();
      return c && c.kind === "change" && c.startDate && c.endDate ? wholeDays({ startDate: c.startDate, endDate: c.endDate, startTime: c.startTime }) : null;
    }
  }
}

/** [fork] SPEC 12.56: the vacation row as the action leaves it, for a rolled-back simulation only. */
function writePreviewVacation(tx: Tx, action: VacationAction, userId: string): void {
  switch (action.kind) {
    case "approve":
      tx.update(vacations).set({ status: "approved" }).where(eq(vacations.id, action.vacationId)).run();
      return;
    case "enter":
      tx.insert(vacations)
        .values({ userId, startDate: action.startDate, endDate: action.endDate, startTime: action.startTime, endTime: action.endTime, status: "approved", requestedBy: userId })
        .run();
      return;
    case "change":
      tx.update(vacations).set({ startDate: action.startDate, endDate: action.endDate, startTime: action.startTime, endTime: action.endTime }).where(eq(vacations.id, action.vacationId)).run();
      return;
    case "cancel":
      tx.update(vacations).set({ status: "cancelled" }).where(eq(vacations.id, action.vacationId)).run();
      return;
    case "approveChange": {
      const c = tx.select().from(vacationChanges).where(eq(vacationChanges.id, action.changeId)).get();
      if (!c) return;
      if (c.kind === "cancel") tx.update(vacations).set({ status: "cancelled" }).where(eq(vacations.id, c.vacationId)).run();
      else tx.update(vacations).set({ startDate: c.startDate!, endDate: c.endDate!, startTime: c.startTime, endTime: c.endTime }).where(eq(vacations.id, c.vacationId)).run();
    }
  }
}

/**
 * [fork] SPEC 12.56: the duties the action overlaps with their Ersatz options and suggestion, who already got an
 * Outlook event the chosen assignments change, and the Mindestbesetzung gaps. Nothing is written.
 */
export async function previewAction(action: VacationAction, now: Date, assignments?: Assignment[]): Promise<VacationPreview> {
  const today = formatDateToLocal(now);
  const { userId, override, replan } = resolveAction(db, action, today);
  const range = actionRange(db, action);
  const overlaps = range ? overlapsOf(db, userId, range, today) : [];
  const keys = sentKeys(db);
  // Built row by row: a later suggestion avoids the Ersatz and Rücktausch the earlier ones took.
  const taken = emptyTaken();
  const previews = overlaps.map((o) => {
    const p = overlapOptions(db, userId, o, range!, keys, taken);
    if (p.suggestion) take(taken, p, p.suggestion);
    return p;
  });
  const chosen = assignments ?? previews.flatMap((p) => (p.suggestion ? [{ shiftId: p.shiftId, ...p.suggestion }] : []));
  let sentAffected: SentAffected[] = [];
  let invalid = false;
  // The confirming call answers assignmentInvalid for exactly these cases, so the dialog blocks them up front.
  if (overlaps.length > 0 && chosen.length === overlaps.length) {
    if (!assignmentsFit(db, userId, overlaps, range!, keys, chosen)) invalid = true;
    else {
      try {
        sentAffected = simulate((tx) =>
          sentAffectedBy(
            tx,
            userId,
            (t) => {
              writePreviewVacation(t, action, userId);
              applyAssignments(t, userId, chosen, userId, now);
            },
            today
          )
        );
      } catch (e) {
        // A chosen Ersatz or Rücktausch breaks a swap rule.
        if (!(e instanceof SwapServiceError)) throw e;
        invalid = true;
      }
    }
  }
  const staffing = replan ? staffingGaps(db, userId, override.ranges, targetRange(db, action), today) : [];
  // [fork] SPEC 12.57: which duties the chosen Ersatz and Rücktausch leave without an experienced person.
  const noExperienced = [
    ...new Set(
      chosen.flatMap((a) => {
        const dates: string[] = [];
        const duty = shiftExperience(db, a.shiftId);
        if (duty && !hasExperienced([...duty.holderIds.filter((u) => u !== userId), a.substituteId], duty.experienced)) dates.push(duty.date);
        const counter = shiftExperience(db, a.counterShiftId);
        if (counter && !hasExperienced([...counter.holderIds.filter((u) => u !== a.substituteId), userId], counter.experienced)) dates.push(counter.date);
        return dates;
      })
    ),
  ].sort();
  return { overlaps: previews, assignments: chosen, sentAffected, staffing, invalid, noExperienced };
}
