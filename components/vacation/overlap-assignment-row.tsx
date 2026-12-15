"use client";

// [fork] SPEC 12.56: one duty the vacation overlaps, with the Ersatz who takes it and the Rücktausch the person gets back.
import { useId } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { inputClass } from "@/components/form-kit";
import type { Assignment, OverlapPreview } from "@/lib/vacation/types";
import { cn } from "@/lib/utils";
import { useVacationFormat } from "@/components/vacation/use-vacation-format";

// Native selects: they behave well on phones and inside the AlertDialog (no portal focus trap issues).
const selectClass = cn(inputClass, "w-full min-w-0 border border-control bg-surface-card text-fg-body disabled:opacity-60");

/** What another row of the same dialog already took. */
export interface OtherChoice {
  assignment: Assignment;
  dutyDate: string;
  counterDate: string | null;
}

export function OverlapAssignmentRow({
  overlap,
  assignment,
  others,
  disabled,
  onChange,
}: {
  overlap: OverlapPreview;
  /** The chosen (or suggested) Ersatz and Rücktausch; undefined while nothing is chosen. */
  assignment: Assignment | undefined;
  /** The other rows' choices: their Rücktausch (and its date) and an Ersatz on the same day are not offered again. */
  others: OtherChoice[];
  disabled: boolean;
  onChange: (assignment: Assignment) => void;
}) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const id = useId();
  const chosen = overlap.options.find((o) => o.userId === assignment?.substituteId);
  const counterTaken = (c: { shiftId: string; date: string }) =>
    others.some((o) => o.assignment.counterShiftId === c.shiftId || o.counterDate === c.date);
  const substituteTaken = (userId: string) => others.some((o) => o.assignment.substituteId === userId && o.dutyDate === overlap.date);
  const freeCounters = (o: { userId: string; counters: { shiftId: string; date: string }[] }) =>
    substituteTaken(o.userId) ? [] : o.counters.filter((c) => !counterTaken(c));

  const pickSubstitute = (userId: string) => {
    const option = overlap.options.find((o) => o.userId === userId);
    // Options without a free Rücktausch are disabled, so a free counter always exists.
    const counter = option && freeCounters(option)[0];
    if (option && counter) onChange({ shiftId: overlap.shiftId, substituteId: option.userId, counterShiftId: counter.shiftId });
  };
  const pickCounter = (counterShiftId: string) => {
    if (assignment) onChange({ ...assignment, counterShiftId });
  };

  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-surface-panel px-3 py-2.5">
      <div className="text-[13px] font-medium text-fg-strong">
        {t("vacation.preview.overlapDuty", { date: fmt.short(overlap.date), rotation: overlap.rotationName })}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label htmlFor={`${id}-substitute`} className="flex min-w-0 flex-col gap-1 text-[12px] text-fg-secondary">
          {t("vacation.preview.substitute")}
          <select
            id={`${id}-substitute`}
            className={selectClass}
            value={assignment?.substituteId ?? ""}
            disabled={disabled}
            onChange={(e) => pickSubstitute(e.target.value)}
          >
            {!assignment && (
              <option value="" disabled>
                {t("vacation.preview.choose")}
              </option>
            )}
            {overlap.options.map((o) => {
              const none = o.counters.length === 0;
              // Picking an option re-chooses its Rücktausch, so one whose counters are all taken stays disabled too.
              const taken = !none && freeCounters(o).length === 0 && o.userId !== assignment?.substituteId;
              return (
                <option key={o.userId} value={o.userId} disabled={none || taken}>
                  {none ? `${o.name} ${t("vacation.preview.noCounter")}` : taken ? `${o.name} ${t("vacation.preview.takenElsewhere")}` : o.name}
                </option>
              );
            })}
          </select>
        </label>
        <label htmlFor={`${id}-counter`} className="flex min-w-0 flex-col gap-1 text-[12px] text-fg-secondary">
          {t("vacation.preview.counter")}
          <select
            id={`${id}-counter`}
            className={selectClass}
            value={assignment?.counterShiftId ?? ""}
            disabled={disabled || !chosen}
            onChange={(e) => pickCounter(e.target.value)}
          >
            {!chosen && <option value="">{t("vacation.preview.choose")}</option>}
            {chosen?.counters.map((c) => {
              const taken = counterTaken(c) && c.shiftId !== assignment?.counterShiftId;
              const label = c.sent ? `${fmt.short(c.date)} · ${t("vacation.preview.sent")}` : fmt.short(c.date);
              return (
                <option key={c.shiftId} value={c.shiftId} disabled={taken}>
                  {taken ? `${label} ${t("vacation.preview.takenElsewhere")}` : label}
                </option>
              );
            })}
          </select>
        </label>
      </div>
      {!assignment && (
        <p className="flex items-start gap-1.5 text-[12.5px] text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t("vacation.preview.noSubstitute")}
        </p>
      )}
    </div>
  );
}
