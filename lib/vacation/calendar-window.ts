// [fork] Urlaubskalender views (Jahr | 5 Wochen | Woche): the visible window and its navigation.
// Pure date arithmetic on local YYYY-MM-DD strings, never a UTC conversion of a Date.
import { addDays, fromDayNumber, isoWeekday, mondayOf, toDayNumber } from "@/lib/rotation/dates";

export type VacationCalendarView = "year" | "weeks" | "week";
export const VACATION_CALENDAR_VIEWS: readonly VacationCalendarView[] = ["year", "weeks", "week"];

/** The visible days, both ends inclusive. */
export interface CalendarWindow {
  from: string;
  to: string;
  /** Number of days from `from` through `to`. */
  days: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
const yearOf = (date: string) => Number(date.slice(0, 4));
const monthOf = (date: string) => Number(date.slice(5, 7));

export function daysInMonth(year: number, month: number): number {
  return toDayNumber(month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01`) - toDayNumber(`${year}-${pad(month)}-01`);
}

export function daysInYear(year: number): number {
  return toDayNumber(`${year + 1}-01-01`) - toDayNumber(`${year}-01-01`);
}

/** Moves by whole months; the day is clamped to the target month's length (31.01. + 1 → 28./29.02.). */
export function addMonths(date: string, n: number): string {
  const index = yearOf(date) * 12 + (monthOf(date) - 1) + n;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const day = Math.min(Number(date.slice(8, 10)), daysInMonth(year, month));
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** The same day in another year; 29.02. becomes 28.02. outside leap years. */
export function withYear(date: string, year: number): string {
  return addMonths(date, (year - yearOf(date)) * 12);
}

/** Monday of ISO week 1 (the week containing 4 January). */
function firstIsoMonday(year: number): number {
  return mondayOf(toDayNumber(`${year}-01-04`));
}

/** Number of ISO weeks (52 or 53); 28 December always lies in the last one. */
export function isoWeeksInYear(year: number): number {
  return (mondayOf(toDayNumber(`${year}-12-28`)) - firstIsoMonday(year)) / 7 + 1;
}

/** ISO week number and its week-based year (01.01.2027 lies in week 53 of 2026). */
export function isoWeek(date: string): { year: number; week: number } {
  const day = toDayNumber(date);
  // The Thursday of the week decides the week-based year.
  const thursday = mondayOf(day) + 3;
  const year = yearOf(fromDayNumber(thursday));
  return { year, week: (mondayOf(day) - firstIsoMonday(year)) / 7 + 1 };
}

export function isWeekend(date: string): boolean {
  return isoWeekday(toDayNumber(date)) >= 6;
}

/**
 * Jahr: 12 months from the first of the focus month. 5 Wochen: Monday-to-Sunday weeks with the focus
 * week in the middle. Woche: seven days from the focus day.
 */
export function calendarWindow(view: VacationCalendarView, focus: string): CalendarWindow {
  switch (view) {
    case "year": {
      const from = `${focus.slice(0, 7)}-01`;
      const to = addDays(addMonths(from, 12), -1);
      return { from, to, days: toDayNumber(to) - toDayNumber(from) + 1 };
    }
    case "weeks": {
      const monday = mondayOf(toDayNumber(focus));
      return { from: fromDayNumber(monday - 14), to: fromDayNumber(monday + 20), days: 35 };
    }
    case "week":
      return { from: focus, to: addDays(focus, 6), days: 7 };
  }
}

/** Every day of the window, in order. */
export function windowDates(window: CalendarWindow): string[] {
  const first = toDayNumber(window.from);
  return Array.from({ length: window.days }, (_, i) => fromDayNumber(first + i));
}

/** The calendar years the window touches (one or two), for loading the board per year. */
export function windowYears(window: CalendarWindow): number[] {
  const first = yearOf(window.from);
  const last = yearOf(window.to);
  return first === last ? [first] : [first, last];
}

/** Where a date range lies in the window, clipped to it; null when it lies outside entirely. */
export function spanInWindow(window: CalendarWindow, startDate: string, endDate: string): { offset: number; length: number } | null {
  if (endDate < window.from || startDate > window.to) return null;
  const first = toDayNumber(window.from);
  const start = Math.max(toDayNumber(startDate), first) - first;
  const end = Math.min(toDayNumber(endDate), toDayNumber(window.to)) - first;
  return { offset: start, length: end - start + 1 };
}

/** The first day of every month that begins inside the window, with its offset in days. */
export function monthStarts(window: CalendarWindow): { date: string; offset: number }[] {
  const first = toDayNumber(window.from);
  const result: { date: string; offset: number }[] = [];
  for (let date = `${window.from.slice(0, 7)}-01`; date <= window.to; date = addMonths(date, 1)) {
    if (date >= window.from) result.push({ date, offset: toDayNumber(date) - first });
  }
  return result;
}

/** One step of the prev/next buttons: a month (Jahr), a week (5 Wochen) or a day (Woche). */
export function stepFocus(view: VacationCalendarView, focus: string, direction: 1 | -1): string {
  switch (view) {
    case "year":
      return addMonths(focus, direction);
    case "weeks":
      return addDays(focus, 7 * direction);
    case "week":
      return addDays(focus, direction);
  }
}

/** The slider's range within the selected year: months, ISO weeks or days. */
export function sliderRange(view: VacationCalendarView, year: number): { min: number; max: number } {
  switch (view) {
    case "year":
      return { min: 1, max: 12 };
    case "weeks":
      return { min: 1, max: isoWeeksInYear(year) };
    case "week":
      return { min: 1, max: daysInYear(year) };
  }
}

/**
 * The year the navigation shows for a focus: its calendar year, or in 5 Wochen its ISO week-based year,
 * so that the slider never jumps at the turn of the year (01.01.2027 lies in week 53 of 2026).
 */
export function navYear(view: VacationCalendarView, focus: string): number {
  return view === "weeks" ? isoWeek(focus).year : yearOf(focus);
}

/** The slider position of the focus within navYear(view, focus). */
export function sliderValue(view: VacationCalendarView, focus: string): number {
  switch (view) {
    case "year":
      return monthOf(focus);
    case "weeks":
      return isoWeek(focus).week;
    case "week":
      return toDayNumber(focus) - toDayNumber(`${yearOf(focus)}-01-01`) + 1;
  }
}

/** The year control: the same month, week or day in another year (clamped where it does not exist). */
export function focusWithYear(view: VacationCalendarView, focus: string, year: number): string {
  return view === "weeks" ? focusFromSlider("weeks", year, isoWeek(focus).week) : withYear(focus, year);
}

/** The focus a slider position stands for: the first of the month, the Monday of the week, or the day. */
export function focusFromSlider(view: VacationCalendarView, year: number, value: number): string {
  const { min, max } = sliderRange(view, year);
  const v = Math.min(Math.max(Math.round(value), min), max);
  switch (view) {
    case "year":
      return `${year}-${pad(v)}-01`;
    case "weeks":
      return fromDayNumber(firstIsoMonday(year) + (v - 1) * 7);
    case "week":
      return addDays(`${year}-01-01`, v - 1);
  }
}
