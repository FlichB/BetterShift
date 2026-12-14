"use client";

// [fork] Shows what an Urlaub action does to the duties before it is confirmed (POST /api/vacations/preview).
import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, Loader2 } from "lucide-react";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { usePreview } from "@/hooks/useVacations";
import type { VacationAction } from "@/lib/vacation/types";
import { useVacationFormat } from "@/components/vacation/use-vacation-format";
import { vacationErrorMessage } from "@/components/vacation/vacation-card";

export function PreviewDialog({
  action,
  confirmText,
  onCancel,
  onConfirm,
}: {
  action: VacationAction;
  confirmText: string;
  onCancel: () => void;
  /** affected: at least one duty is reassigned, so the caller can word its success message. */
  onConfirm: (affected: boolean) => void;
}) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const preview = usePreview();
  const { mutate } = preview;

  // The dialog is mounted per action, so this runs once per opening; errors show inline.
  useEffect(() => {
    mutate(action);
  }, [action, mutate]);

  // [fork] SPEC 12.56: an overlapped own duty needs Ersatz and Rücktausch; Task 9 adds the choice, until then confirming waits.
  const overlaps = preview.data?.overlaps ?? [];
  const staffing = preview.data?.staffing ?? [];
  // Only the Ersatz path reassigns duties; a timed absence or a vacation without duties changes none.
  const affected = overlaps.length > 0;

  return (
    <ConfirmationDialog
      open
      onOpenChange={(open) => !open && onCancel()}
      title={t("vacation.preview.title")}
      description={t("vacation.preview.hintPlain")}
      confirmText={confirmText}
      confirmDisabled={!preview.isSuccess || overlaps.length > 0}
      onConfirm={() => onConfirm(affected)}
    >
      <div className="flex max-h-[50vh] flex-col gap-4 overflow-y-auto">
        {(preview.isIdle || preview.isPending) && (
          <p className="flex items-center gap-2 text-[13px] text-fg-secondary">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            {t("vacation.preview.loading")}
          </p>
        )}
        {preview.isError && <p className="text-[13px] text-danger">{vacationErrorMessage(preview.error, t)}</p>}
        {preview.isSuccess && overlaps.length === 0 && staffing.length === 0 && (
          <p className="text-[13px] text-fg-secondary">{t("vacation.preview.none")}</p>
        )}
        {overlaps.map((o) => (
          <p key={o.shiftId} className="flex items-start gap-1.5 text-[12.5px] text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {t("vacation.preview.overlapPending", { date: fmt.day(o.date) })}
          </p>
        ))}
        {staffing.map((g) => (
          <p key={`staffing-${g.rotationId}-${g.date}`} className="flex items-start gap-1.5 text-[12.5px] text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {t("vacation.preview.staffing", { date: fmt.day(g.date), present: g.present, minimum: g.minimum })}
          </p>
        ))}
      </div>
    </ConfirmationDialog>
  );
}
