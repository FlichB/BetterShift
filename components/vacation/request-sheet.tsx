"use client";

// [fork] Sheet to request, enter or change an Urlaub. The parent decides what saving does
// (a direct request, or the replan preview first for actions that change approved vacations).
import { useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { BaseSheet } from "@/components/ui/base-sheet";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ChoiceChips, Field, InfoNote, inputClass, textareaClass } from "@/components/form-kit";
import { useVacationStaffing } from "@/hooks/useVacations";
import { MAX_NOTE_LENGTH, type VacationView } from "@/lib/vacation/types";
import { personLabel } from "@/lib/people/names"; // [fork] SPEC 12.49
import { cn } from "@/lib/utils";
import { todayLocal, tomorrowLocal, useVacationFormat } from "@/components/vacation/use-vacation-format";

/** request: own new vacation · enter: Verwaltung for a person · change: Verwaltung edits · requestChange: person asks to change. */
export type RequestSheetMode = "request" | "enter" | "change" | "requestChange";

export interface RequestSheetValues {
  userId: string | null;
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
}

function useVacationForm(mode: RequestSheetMode, vacation: VacationView | undefined) {
  const today = todayLocal();
  const tomorrow = tomorrowLocal();
  const [userId, setUserId] = useState("");
  const [startDate, setStartDate] = useState(vacation?.startDate ?? "");
  const [endDate, setEndDate] = useState(vacation?.endDate ?? "");
  // SPEC 12.46: "Teil des Tages" is one day with a time from-to.
  const [timed, setTimed] = useState(Boolean(vacation?.startTime));
  const [startTime, setStartTime] = useState(vacation?.startTime ?? "");
  const [endTime, setEndTime] = useState(vacation?.endTime ?? "");
  const [note, setNote] = useState("");
  // Begun days are immutable: a running vacation keeps its start and ends today at the earliest.
  const running = Boolean(vacation && vacation.startDate <= today);
  const startMin = tomorrow;
  const endMin = running ? today : startDate && startDate > tomorrow ? startDate : tomorrow;
  const changed =
    !vacation ||
    startDate !== vacation.startDate ||
    endDate !== vacation.endDate ||
    (timed ? startTime : null) !== vacation.startTime ||
    (timed ? endTime : null) !== vacation.endTime;
  const valid =
    Boolean(startDate && endDate) &&
    endDate >= startDate &&
    endDate >= endMin &&
    (running || startDate >= startMin) &&
    (!timed || (Boolean(startTime && endTime) && startTime < endTime)) &&
    (mode !== "enter" || Boolean(userId)) &&
    changed;
  return {
    userId,
    setUserId,
    startDate,
    setStartDate,
    endDate,
    setEndDate,
    timed,
    setTimed: (value: boolean) => {
      setTimed(value);
      if (value) setEndDate(startDate);
    },
    // A timed absence covers one day, so the date field drives both ends.
    setDay: (value: string) => {
      setStartDate(value);
      setEndDate(value);
    },
    startTime,
    setStartTime,
    endTime,
    setEndTime,
    note,
    setNote,
    running,
    startMin,
    endMin,
    valid,
    dirty: (changed && Boolean(startDate || endDate)) || note.trim() !== "" || userId !== "" || (timed && Boolean(startTime || endTime)),
    values: (): RequestSheetValues => ({
      userId: userId || null,
      startDate,
      endDate,
      startTime: timed ? startTime : null,
      endTime: timed ? endTime : null,
      note: note.trim() || null,
    }),
  };
}

export function RequestSheet({
  open,
  onOpenChange,
  mode,
  vacation,
  people,
  isSaving,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: RequestSheetMode;
  vacation?: VacationView;
  people: { id: string; name: string }[];
  isSaving: boolean;
  onSubmit: (values: RequestSheetValues) => void;
}) {
  const t = useTranslations();
  const form = useVacationForm(mode, vacation);
  const fmt = useVacationFormat();
  // Mindestbesetzung (SPEC 12.44): new vacations only; in enter mode once a person is chosen.
  const staffing = useVacationStaffing(
    form.startDate,
    form.endDate,
    mode === "enter" ? form.userId : undefined,
    (mode === "request" || (mode === "enter" && form.userId !== "")) && !form.timed
  );
  const gapDates = [...new Set((staffing.data?.gaps ?? []).map((g) => g.date))].sort();
  const overlapDates = [...new Set(staffing.data?.overlaps ?? [])].sort();
  const chosenPerson = people.find((p) => p.id === form.userId);
  // SPEC 12.46: with "Teil des Tages" selected the entry is a Zeitausgleich/Dienstfreistellung, not an Urlaub.
  const title =
    mode === "request"
      ? form.timed
        ? t("vacation.timedRequest")
        : t("vacation.request")
      : mode === "enter"
        ? form.timed
          ? t("vacation.timedEnter")
          : t("vacation.enter")
        : mode === "change"
          ? form.timed
            ? t("vacation.timedEdit")
            : t("vacation.actions.edit")
          : t("vacation.actions.requestChange");

  return (
    <BaseSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={vacation && mode === "change" ? personLabel(vacation.user) : undefined}
      showSaveButton
      saveLabel={title}
      onSave={() => onSubmit(form.values())}
      isSaving={isSaving}
      saveDisabled={!form.valid}
      hasUnsavedChanges={form.dirty}
    >
      <div className="flex flex-col gap-4">
        {mode === "enter" && (
          <Field label={t("vacation.person")} htmlFor="vacation-person">
            <Select value={form.userId} onValueChange={form.setUserId}>
              <SelectTrigger id="vacation-person" className={cn(inputClass, "w-full")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {people.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {personLabel(p)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}

        <ChoiceChips<"full" | "timed">
          value={form.timed ? "timed" : "full"}
          onChange={(kind) => form.setTimed(kind === "timed")}
          // SPEC 12.46: once begun, a vacation can neither switch between whole day and part of a day nor be retimed.
          disabled={form.running}
          options={[
            { value: "full", label: t("vacation.kind.full") },
            { value: "timed", label: t("vacation.kind.timed") },
          ]}
        />

        {form.timed ? (
          <>
            <Field label={t("vacation.day")} htmlFor="vacation-from">
              <Input
                id="vacation-from"
                type="date"
                value={form.startDate}
                min={form.running ? undefined : form.startMin}
                disabled={form.running}
                onChange={(e) => form.setDay(e.target.value)}
                className={inputClass}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("vacation.timeFrom")} htmlFor="vacation-time-from">
                <Input
                  id="vacation-time-from"
                  type="time"
                  step={300}
                  value={form.startTime}
                  disabled={form.running}
                  onChange={(e) => form.setStartTime(e.target.value)}
                  className={inputClass}
                />
              </Field>
              <Field label={t("vacation.timeTo")} htmlFor="vacation-time-to">
                <Input
                  id="vacation-time-to"
                  type="time"
                  step={300}
                  value={form.endTime}
                  disabled={form.running}
                  onChange={(e) => form.setEndTime(e.target.value)}
                  className={inputClass}
                />
              </Field>
            </div>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("vacation.from")} htmlFor="vacation-from">
              <Input
                id="vacation-from"
                type="date"
                value={form.startDate}
                min={form.running ? undefined : form.startMin}
                disabled={form.running}
                onChange={(e) => form.setStartDate(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field label={t("vacation.to")} htmlFor="vacation-to">
              <Input
                id="vacation-to"
                type="date"
                value={form.endDate}
                min={form.endMin}
                onChange={(e) => form.setEndDate(e.target.value)}
                className={inputClass}
              />
            </Field>
          </div>
        )}

        {/* Mindestbesetzung (SPEC 12.44): informs, never blocks; no names */}
        {(mode === "request" || mode === "enter") && !form.timed && staffing.isSuccess && gapDates.length > 0 && (
          <InfoNote icon={AlertTriangle}>
            {t("vacation.requestStaffing", {
              count: gapDates.length,
              dates: gapDates.map((d) => fmt.short(d)).join(", "),
            })}
          </InfoNote>
        )}

        {/* [fork] SPEC 12.56: the range overlaps the person's own duties; informs, never blocks */}
        {(mode === "request" || mode === "enter") && !form.timed && staffing.isSuccess && overlapDates.length > 0 && (
          <InfoNote icon={AlertTriangle}>
            {mode === "request"
              ? t("vacation.requestOverlap", { dates: overlapDates.map((d) => fmt.short(d)).join(", ") })
              : t("vacation.enterOverlap", {
                  name: chosenPerson ? personLabel(chosenPerson) : "",
                  dates: overlapDates.map((d) => fmt.short(d)).join(", "),
                })}
          </InfoNote>
        )}

        {mode !== "change" && (
          <Field label={t("vacation.note")} htmlFor="vacation-note" optional>
            <Textarea
              id="vacation-note"
              value={form.note}
              maxLength={MAX_NOTE_LENGTH}
              rows={2}
              onChange={(e) => form.setNote(e.target.value)}
              className={textareaClass}
            />
          </Field>
        )}
      </div>
    </BaseSheet>
  );
}
