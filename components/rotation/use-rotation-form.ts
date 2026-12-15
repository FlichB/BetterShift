"use client";

import { useState } from "react";
import type { RotationDetail } from "@/lib/rotation/service";
import type { ReinforcedDate, RotationPeriod, SkipDate } from "@/lib/rotation/types";
import type { RotationInput } from "@/lib/rotation/validate";
import type { RotationCalendar } from "@/hooks/useRotations";
import { ENTRY_TITLE_DEFAULT } from "@/lib/rotation/entry-title";
import { DEFAULT_DAY_OFF_TITLE, type DayOffTiming } from "@/lib/dayoff/types"; // [fork] Dienstfrei
import { formatDateToLocal } from "@/lib/date-utils";
import { DEFAULT_AUTO_EXTEND_MONTHS } from "@/lib/rotation/auto-extend-types"; // [fork] SPEC 12.51

export interface RotationFormState {
  name: string;
  presetId: string;
  perShift: number;
  period: RotationPeriod;
  periodDays: number;
  startDate: string;
  startOffset: number;
  weekdays: number[];
  skipDates: SkipDate[];
  closedTitle: string;
  holidayCalendarId: string | null;
  holidayOpenDates: string[];
  entryTitle: string;
  reinforcedDates: ReinforcedDate[];
  memberIds: string[];
  // [fork] Dienstfrei
  dayOffEnabled: boolean;
  dayOffTitle: string;
  dayOffTiming: DayOffTiming; // [fork] SPEC 12.42
  dayOffExcludedIds: string[];
  yearlyFairness: boolean; // [fork] Jahresausgleich
  minPresent: number | null; // [fork] Mindestbesetzung
  requireExperienced: boolean; // [fork] SPEC 12.57
  experiencedIds: string[]; // [fork] SPEC 12.57
  autoExtendEnabled: boolean; // [fork] SPEC 12.51
  autoExtendMonths: number; // [fork] SPEC 12.51
}

function nextMonday(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  return formatDateToLocal(d);
}

export function useRotationForm(calendar: RotationCalendar, rotation: RotationDetail | undefined, defaults: { closedTitle: string }) {
  const [state, setState] = useState<RotationFormState>(() =>
    rotation
      ? {
          name: rotation.name,
          presetId: rotation.presetId ?? "",
          perShift: rotation.perShift,
          period: rotation.period,
          periodDays: rotation.periodDays ?? 7,
          startDate: rotation.startDate,
          startOffset: rotation.startOffset,
          weekdays: rotation.weekdays,
          skipDates: rotation.skipDates,
          closedTitle: rotation.closedTitle,
          holidayCalendarId: rotation.holidayCalendarId,
          holidayOpenDates: rotation.holidayOpenDates,
          entryTitle: rotation.entryTitle,
          reinforcedDates: rotation.reinforcedDates,
          memberIds: rotation.memberIds,
          dayOffEnabled: rotation.dayOffEnabled, // [fork] Dienstfrei
          dayOffTitle: rotation.dayOffTitle, // [fork] Dienstfrei
          dayOffTiming: rotation.dayOffTiming, // [fork] Dienstfrei
          dayOffExcludedIds: rotation.dayOffExcludedIds, // [fork] Dienstfrei
          yearlyFairness: rotation.yearlyFairness, // [fork] Jahresausgleich
          minPresent: rotation.minPresent, // [fork] Mindestbesetzung
          requireExperienced: rotation.requireExperienced, // [fork] SPEC 12.57
          experiencedIds: rotation.experiencedIds, // [fork] SPEC 12.57
          autoExtendEnabled: rotation.autoExtendEnabled, // [fork] SPEC 12.51
          autoExtendMonths: rotation.autoExtendMonths, // [fork] SPEC 12.51
        }
      : {
          name: "",
          presetId: calendar.presets[0]?.id ?? "",
          perShift: 2,
          period: "week",
          periodDays: 7,
          startDate: nextMonday(),
          startOffset: 0,
          weekdays: [6],
          skipDates: [],
          closedTitle: defaults.closedTitle,
          holidayCalendarId: null,
          holidayOpenDates: [],
          entryTitle: ENTRY_TITLE_DEFAULT,
          reinforcedDates: [],
          memberIds: [],
          dayOffEnabled: false, // [fork] Dienstfrei
          dayOffTitle: DEFAULT_DAY_OFF_TITLE, // [fork] Dienstfrei
          dayOffTiming: "after", // [fork] Dienstfrei
          dayOffExcludedIds: [], // [fork] Dienstfrei
          yearlyFairness: true, // [fork] Jahresausgleich: new rotations on (SPEC 12.41)
          minPresent: null, // [fork] Mindestbesetzung
          requireExperienced: false, // [fork] SPEC 12.57
          experiencedIds: [], // [fork] SPEC 12.57
          autoExtendEnabled: false, // [fork] SPEC 12.51: a new rotation has no plan end yet
          autoExtendMonths: DEFAULT_AUTO_EXTEND_MONTHS, // [fork] SPEC 12.51
        }
  );

  const set = <K extends keyof RotationFormState>(key: K, value: RotationFormState[K]) =>
    setState((s) => ({
      ...s,
      [key]: value,
      // keep startOffset pointing at an existing Teilnehmer
      ...(key === "memberIds" && s.startOffset >= (value as string[]).length ? { startOffset: 0 } : {}),
    }));

  const toggleWeekday = (day: number) =>
    set(
      "weekdays",
      state.weekdays.includes(day)
        ? state.weekdays.filter((d) => d !== day)
        : [...state.weekdays, day].sort((a, b) => a - b)
    );

  // [fork] Dienstfrei per Teilnehmer
  const toggleMemberDayOff = (id: string, on: boolean) =>
    set("dayOffExcludedIds", on ? state.dayOffExcludedIds.filter((x) => x !== id) : [...state.dayOffExcludedIds, id]);

  // [fork] SPEC 12.57: experienced per Teilnehmer
  const toggleMemberExperienced = (id: string, on: boolean) =>
    set("experiencedIds", on ? [...state.experiencedIds.filter((x) => x !== id), id] : state.experiencedIds.filter((x) => x !== id));

  const addSkipDate = () => set("skipDates", [...state.skipDates, { date: state.startDate, reason: "" }]);
  const updateSkipDate = (index: number, patch: Partial<SkipDate>) =>
    set(
      "skipDates",
      state.skipDates.map((d, i) => (i === index ? { ...d, ...patch } : d))
    );
  const removeOpenDate = (date: string) =>
    set(
      "holidayOpenDates",
      state.holidayOpenDates.filter((d) => d !== date)
    );
  const removeSkipDate = (index: number) =>
    set(
      "skipDates",
      state.skipDates.filter((_, i) => i !== index)
    );

  const addReinforcedDate = () => {
    // A new entry never starts in the past: past entries are frozen once saved.
    const today = formatDateToLocal(new Date());
    const date = state.startDate > today ? state.startDate : today;
    set("reinforcedDates", [...state.reinforcedDates, { date, perShift: state.perShift + 1 }]);
  };
  const updateReinforcedDate = (index: number, patch: Partial<ReinforcedDate>) =>
    set(
      "reinforcedDates",
      state.reinforcedDates.map((d, i) => (i === index ? { ...d, ...patch } : d))
    );
  const removeReinforcedDate = (index: number) =>
    set(
      "reinforcedDates",
      state.reinforcedDates.filter((_, i) => i !== index)
    );

  const toInput = (): RotationInput => ({
    name: state.name,
    calendarId: calendar.id,
    presetId: state.presetId,
    memberIds: state.memberIds,
    perShift: state.perShift,
    period: state.period,
    periodDays: state.period === "days" ? state.periodDays : null,
    startDate: state.startDate,
    startOffset: state.startOffset,
    weekdays: state.weekdays,
    skipDates: state.skipDates,
    closedTitle: state.closedTitle,
    holidayCalendarId: state.holidayCalendarId,
    holidayOpenDates: state.holidayOpenDates,
    entryTitle: state.entryTitle,
    reinforcedDates: state.reinforcedDates,
    dayOffEnabled: state.dayOffEnabled, // [fork] Dienstfrei
    dayOffTitle: state.dayOffTitle, // [fork] Dienstfrei
    dayOffTiming: state.dayOffTiming, // [fork] Dienstfrei
    // a removed Teilnehmer leaves no stale entry behind
    dayOffExcludedIds: state.dayOffExcludedIds.filter((id) => state.memberIds.includes(id)), // [fork] Dienstfrei
    yearlyFairness: state.yearlyFairness, // [fork] Jahresausgleich
    minPresent: state.minPresent, // [fork] Mindestbesetzung
    requireExperienced: state.requireExperienced, // [fork] SPEC 12.57
    // a removed Teilnehmer leaves no stale entry behind
    experiencedIds: state.experiencedIds.filter((id) => state.memberIds.includes(id)), // [fork] SPEC 12.57
    // [fork] SPEC 12.51: only admins send switch and lead; the server keeps omitted fields
    ...(calendar.canAdministerMembership
      ? { autoExtendEnabled: state.autoExtendEnabled, autoExtendMonths: state.autoExtendMonths }
      : {}),
  });

  return {
    state,
    set,
    toggleWeekday,
    addSkipDate,
    updateSkipDate,
    removeSkipDate,
    addReinforcedDate,
    updateReinforcedDate,
    removeReinforcedDate,
    removeOpenDate,
    toggleMemberDayOff,
    toggleMemberExperienced,
    toInput,
  };
}
