// [fork] Urlaub: request body parsing and pure rule checks (SPEC 12.43 points 1, 5).
import { MAX_NOTE_LENGTH, MAX_VACATION_DAYS, type Assignment, type DateRange, type Decision, type VacationAction, type VacationErrorCode, type VacationSpan } from "@/lib/vacation/types";
import { rangeDays, spansOverlap } from "@/lib/vacation/dates";

type Parsed<T> = { ok: true; value: T } | { ok: false; error: VacationErrorCode };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const probe = new Date(y, m - 1, d);
  return probe.getFullYear() === y && probe.getMonth() === m - 1 && probe.getDate() === d;
}

export function parseNote(value: unknown, required: boolean): Parsed<string | null> {
  if (value !== undefined && value !== null && typeof value !== "string") return { ok: false, error: "invalid" };
  const note = typeof value === "string" ? value.trim() : "";
  if (note.length > MAX_NOTE_LENGTH) return { ok: false, error: "invalid" };
  if (required && note.length === 0) return { ok: false, error: "reasonRequired" };
  return { ok: true, value: note.length > 0 ? note : null };
}

// [fork] SPEC 12.46: HH:MM, 24 hours.
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

type RangeBody = { startDate: string; endDate: string; startTime: string | null; endTime: string | null; note: string | null };

export function parseRangeBody(body: unknown): Parsed<RangeBody> {
  if (typeof body !== "object" || body === null) return { ok: false, error: "invalid" };
  const { startDate, endDate, startTime, endTime, note } = body as Record<string, unknown>;
  if (!isDate(startDate) || !isDate(endDate) || startDate > endDate) return { ok: false, error: "invalid" };
  const parsedNote = parseNote(note, false);
  if (!parsedNote.ok) return parsedNote;
  const noTime = (startTime === undefined || startTime === null) && (endTime === undefined || endTime === null);
  if (noTime) return { ok: true, value: { startDate, endDate, startTime: null, endTime: null, note: parsedNote.value } };
  // SPEC 12.46: a timed absence is one day with both times, start before end.
  if (typeof startTime !== "string" || typeof endTime !== "string" || !TIME.test(startTime) || !TIME.test(endTime) || startTime >= endTime || startDate !== endDate) {
    return { ok: false, error: "invalidTime" };
  }
  return { ok: true, value: { startDate, endDate, startTime, endTime, note: parsedNote.value } };
}

function shapeError(range: VacationSpan, blocking: VacationSpan[]): VacationErrorCode | null {
  if (rangeDays(range) > MAX_VACATION_DAYS) return "tooLong";
  if (blocking.some((b) => spansOverlap(b, range))) return "overlap";
  return null;
}

export function checkNewRange(range: VacationSpan, today: string, blocking: VacationSpan[]): VacationErrorCode | null {
  if (range.from <= today) return "begun";
  return shapeError(range, blocking);
}

/**
 * Begun days are immutable: a running vacation keeps its start and ends today at the earliest.
 * SPEC 12.46: a timed absence has begun from 00:00 of its day, so neither it nor a begun
 * whole-day vacation can be retimed or switched between whole day and part of a day.
 */
export function checkChange(current: VacationSpan, next: VacationSpan, today: string, blocking: VacationSpan[]): VacationErrorCode | null {
  if (current.to < today) return "begun";
  if (current.from <= today) {
    if (current.startTime !== null || next.startTime !== null) return "begun";
    if (next.from !== current.from || next.to < today) return "begun";
  } else if (next.from <= today) {
    return "begun";
  }
  return shapeError(next, blocking);
}

export function checkCancel(current: DateRange, today: string): VacationErrorCode | null {
  return current.from <= today ? "begun" : null;
}

function idOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Shape-checks the `{ action: { kind, … } }` body of the preview route; the holder is resolved by the route. */
export function parsePreviewAction(body: unknown): Parsed<VacationAction> {
  if (typeof body !== "object" || body === null) return { ok: false, error: "invalid" };
  const raw = (body as Record<string, unknown>).action;
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "invalid" };
  const a = raw as Record<string, unknown>;
  switch (a.kind) {
    case "enter": {
      const userId = idOf(a.userId);
      const range = parseRangeBody(a);
      if (!userId) return { ok: false, error: "invalid" };
      if (!range.ok) return range;
      return { ok: true, value: { kind: "enter", userId, startDate: range.value.startDate, endDate: range.value.endDate, startTime: range.value.startTime, endTime: range.value.endTime } };
    }
    case "change": {
      const vacationId = idOf(a.vacationId);
      const range = parseRangeBody(a);
      if (!vacationId) return { ok: false, error: "invalid" };
      if (!range.ok) return range;
      return { ok: true, value: { kind: "change", vacationId, startDate: range.value.startDate, endDate: range.value.endDate, startTime: range.value.startTime, endTime: range.value.endTime } };
    }
    case "approve":
    case "cancel": {
      const vacationId = idOf(a.vacationId);
      return vacationId ? { ok: true, value: { kind: a.kind, vacationId } } : { ok: false, error: "invalid" };
    }
    case "approveChange": {
      const changeId = idOf(a.changeId);
      return changeId ? { ok: true, value: { kind: "approveChange", changeId } } : { ok: false, error: "invalid" };
    }
    default:
      return { ok: false, error: "invalid" };
  }
}

/** [fork] SPEC 12.56: no overlap to resolve and nothing confirmed. */
export const EMPTY_DECISION: Decision = { assignments: [], confirmSent: false };
const MAX_ASSIGNMENTS = 50;

/** [fork] SPEC 12.56: the Verwaltung's `{ assignments, confirmSent }`; a missing body or field means EMPTY_DECISION. */
export function parseDecision(body: unknown): Parsed<Decision> {
  if (body === undefined || body === null) return { ok: true, value: { assignments: [], confirmSent: false } };
  if (typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "invalid" };
  const { assignments, confirmSent } = body as Record<string, unknown>;
  if (confirmSent !== undefined && typeof confirmSent !== "boolean") return { ok: false, error: "invalid" };
  if (assignments !== undefined && (!Array.isArray(assignments) || assignments.length > MAX_ASSIGNMENTS)) return { ok: false, error: "invalid" };
  const parsed: Assignment[] = [];
  for (const raw of (assignments as unknown[] | undefined) ?? []) {
    if (typeof raw !== "object" || raw === null) return { ok: false, error: "invalid" };
    const a = raw as Record<string, unknown>;
    const shiftId = idOf(a.shiftId);
    const substituteId = idOf(a.substituteId);
    const counterShiftId = idOf(a.counterShiftId);
    if (!shiftId || !substituteId || !counterShiftId) return { ok: false, error: "invalid" };
    parsed.push({ shiftId, substituteId, counterShiftId });
  }
  return { ok: true, value: { assignments: parsed, confirmSent: confirmSent ?? false } };
}
