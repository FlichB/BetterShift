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

export function OverlapAssignmentRow({
  overlap,
  assignment,
  disabled,
  onChange,
}: {
  overlap: OverlapPreview;
  /** The chosen (or suggested) Ersatz and Rücktausch; undefined while nothing is chosen. */
  assignment: Assignment | undefined;
  disabled: boolean;
  onChange: (assignment: Assignment) => void;
}) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const id = useId();
  const chosen = overlap.options.find((o) => o.userId === assignment?.substituteId);

  const pickSubstitute = (userId: string) => {
    const option = overlap.options.find((o) => o.userId === userId);
    // Options without a Rücktausch are disabled, so the first counter always exists.
    const counter = option?.counters[0];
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
            {overlap.options.map((o) => (
              <option key={o.userId} value={o.userId} disabled={o.counters.length === 0}>
                {o.counters.length === 0 ? `${o.name} ${t("vacation.preview.noCounter")}` : o.name}
              </option>
            ))}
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
            {chosen?.counters.map((c) => (
              <option key={c.shiftId} value={c.shiftId}>
                {c.sent ? `${fmt.short(c.date)} · ${t("vacation.preview.sent")}` : fmt.short(c.date)}
              </option>
            ))}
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
