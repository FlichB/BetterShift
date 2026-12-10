// [fork] Outlook-Horizont (SPEC 12.47): how far ahead office@ sends the events of a rotation.
// Pure calendar arithmetic on local YYYY-MM-DD strings; safe to import in client components.
import { addDays, fromDayNumber, mondayOf, toDayNumber } from "@/lib/rotation/dates";

export const HORIZON_CADENCES = ["daily", "weekly", "monthly"] as const;
export type HorizonCadence = (typeof HORIZON_CADENCES)[number];
export const HORIZON_MIN_MONTHS = 1;
export const HORIZON_MAX_MONTHS = 24;
export const DEFAULT_HORIZON_MONTHS = 3;

/** Months ahead (null = unlimited) and when the limit moves on. */
export interface OutlookHorizon {
  months: number | null;
  cadence: HorizonCadence;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** month is 1–12; day 0 of the following month is the last day of this one. */
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** date + n calendar months; a day the target month lacks becomes its last day (31.01. + 1 → 28.02.). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return `${year}-${pad(month)}-${pad(Math.min(d, daysInMonth(year, month)))}`;
}

/**
 * Last date (inclusive) office@ sends events for, or null when unlimited.
 * daily: today + N months; weekly: Monday of this week + N months; monthly: last day of (this month + N).
 * weekly/monthly only move on Mondays / on the 1st, so the worker needs no extra schedule.
 */
export function horizonEnd(today: string, months: number | null, cadence: HorizonCadence): string | null {
  if (months === null) return null;
  if (cadence === "weekly") return addMonths(fromDayNumber(mondayOf(toDayNumber(today))), months);
  if (cadence === "monthly") return addDays(addMonths(`${today.slice(0, 7)}-01`, months + 1), -1);
  return addMonths(today, months);
}

export function isWithinHorizon(date: string, today: string, months: number | null, cadence: HorizonCadence): boolean {
  const end = horizonEnd(today, months, cadence);
  return end === null || date <= end;
}

/** Validates a request body; months must be an integer 1–24 or null. */
export function parseHorizon(value: unknown): OutlookHorizon | null {
  if (typeof value !== "object" || value === null) return null;
  const { months, cadence } = value as { months?: unknown; cadence?: unknown };
  const monthsOk =
    months === null ||
    (typeof months === "number" && Number.isInteger(months) && months >= HORIZON_MIN_MONTHS && months <= HORIZON_MAX_MONTHS);
  if (!monthsOk || !HORIZON_CADENCES.includes(cadence as HorizonCadence)) return null;
  return { months: months as number | null, cadence: cadence as HorizonCadence };
}
