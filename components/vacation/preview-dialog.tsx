"use client";

// [fork] Shows what an Urlaub action does to the duties before it is confirmed (POST /api/vacations/preview).
// SPEC 12.56: an overlapped own duty gets an Ersatz and a Rücktausch; already sent Outlook events need "Trotzdem genehmigen".
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, Loader2 } from "lucide-react";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { StatusBanner } from "@/components/status-banner";
import { usePreview } from "@/hooks/useVacations";
import { SwapApiError } from "@/hooks/useSwaps";
import type { Assignment, Decision, SentAffected, VacationAction, VacationPreview } from "@/lib/vacation/types";
import type { StaffingGap } from "@/lib/staffing/index";
import { useVacationFormat } from "@/components/vacation/use-vacation-format";
import { OverlapAssignmentRow } from "@/components/vacation/overlap-assignment-row";
import { vacationErrorMessage } from "@/components/vacation/vacation-card";

/** How the caller reports the confirming mutation back; the dialog stays open until onSuccess. */
export interface PreviewSettle {
  onSuccess: () => void;
  onError: (error: unknown) => void;
}

// A stale preview: the confirming call refused it, so the preview is computed again.
const RECOMPUTE = new Set(["sentAffected", "assignmentInvalid", "assignmentMissing"]);

export function PreviewDialog({
  action,
  confirmText,
  onCancel,
  onConfirm,
}: {
  action: VacationAction;
  confirmText: string;
  onCancel: () => void;
  /** affected: at least one duty goes to an Ersatz, so the caller can word its success message. */
  onConfirm: (decision: Decision, affected: boolean, settle: PreviewSettle) => void;
}) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const preview = usePreview();
  const { mutate } = preview;
  // The last answer stays visible while a changed choice is recomputed (a new mutate clears preview.data).
  const [data, setData] = useState<VacationPreview | null>(null);
  // null until the Verwaltung changes a choice; until then the preview's suggestions apply.
  const [chosen, setChosen] = useState<Assignment[] | null>(null);
  // The dialog stays open while the confirming mutation runs and shows its refusal inline.
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);
  // Read in onOpenChange, which the confirm button triggers in the same click as onConfirm.
  const submittingRef = useRef(false);

  // The dialog is mounted per action, so this runs once per opening; errors show inline.
  useEffect(() => {
    mutate({ action }, { onSuccess: setData });
  }, [action, mutate]);

  const overlaps = data?.overlaps ?? [];
  const staffing = data?.staffing ?? [];
  const sentAffected = data?.sentAffected ?? [];
  const assignments = chosen ?? data?.assignments ?? [];
  const assignmentOf = (shiftId: string) => assignments.find((a) => a.shiftId === shiftId);
  const complete = overlaps.every((o) => assignmentOf(o.shiftId));
  const needsConsent = sentAffected.length > 0;
  const invalid = data?.invalid === true;

  const choose = (assignment: Assignment) => {
    const next = [...assignments.filter((a) => a.shiftId !== assignment.shiftId), assignment];
    setChosen(next);
    setSubmitError(null);
    // Only the latest call's onSuccess fires, so a slower earlier answer never overwrites a newer one.
    mutate({ action, assignments: next }, { onSuccess: setData });
  };

  const confirm = () => {
    const current = assignments;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    onConfirm({ assignments: current, confirmSent: needsConsent }, current.length > 0, {
      // The caller closes the dialog.
      onSuccess: () => {
        submittingRef.current = false;
        setSubmitting(false);
      },
      onError: (error) => {
        submittingRef.current = false;
        setSubmitting(false);
        setSubmitError(error);
        const code = error instanceof SwapApiError ? error.code : null;
        if (!code || !RECOMPUTE.has(code)) return;
        if (code === "sentAffected") {
          // Someone got an Outlook event meanwhile: same choice, now with the consent list.
          mutate({ action, assignments: current }, { onSuccess: setData });
        } else {
          // The duties or the people changed: start over from fresh suggestions.
          setChosen(null);
          mutate({ action }, { onSuccess: setData });
        }
      },
    });
  };

  // Ersatz and Rücktausch of the other rows, so a row cannot pick the same Rücktausch (date) or Ersatz day twice.
  const othersOf = (shiftId: string) =>
    overlaps.flatMap((o) => {
      const a = o.shiftId === shiftId ? undefined : assignmentOf(o.shiftId);
      const date = a && o.options.find((p) => p.userId === a.substituteId)?.counters.find((c) => c.shiftId === a.counterShiftId)?.date;
      return a ? [{ assignment: a, dutyDate: o.date, counterDate: date ?? null }] : [];
    });

  // Staffing lines grouped by rotation.
  const staffingByRotation = new Map<string, StaffingGap[]>();
  for (const g of staffing) staffingByRotation.set(g.rotationName, [...(staffingByRotation.get(g.rotationName) ?? []), g]);

  const consentLine = (p: SentAffected) =>
    `${p.name}: ${p.items
      .map((i) => (i.kind === "duty" ? t("vacation.preview.consentDuty", { date: fmt.short(i.date) }) : t("vacation.preview.consentDayOff", { date: fmt.short(i.date) })))
      .join(", ")}`;

  return (
    <ConfirmationDialog
      open
      onOpenChange={(open) => {
        if (!open && !submittingRef.current) onCancel();
      }}
      title={t("vacation.preview.title")}
      // hintPlain ("no duties are redistributed") only once the answer shows no overlapped duty.
      description={
        overlaps.length > 0
          ? t("vacation.preview.hintOverlap")
          : data
            ? t("vacation.preview.hintPlain")
            : preview.isError
              ? vacationErrorMessage(preview.error, t)
              : t("vacation.preview.loading")
      }
      confirmText={needsConsent ? t("vacation.preview.confirmAnyway") : confirmText}
      confirmDisabled={!data || preview.isPending || preview.isError || !complete || invalid || submitting}
      onConfirm={confirm}
    >
      <div className="flex max-h-[55vh] flex-col gap-3 overflow-y-auto">
        {/* The first answer: the description carries the loading or error text. */}
        {!data && !preview.isError && <Loader2 className="size-4 animate-spin text-fg-secondary" aria-hidden="true" />}
        {data && preview.isError && <p className="text-[13px] text-danger">{vacationErrorMessage(preview.error, t)}</p>}
        {data && overlaps.length === 0 && staffing.length === 0 && (
          <p className="text-[13px] text-fg-secondary">{t("vacation.preview.none")}</p>
        )}
        {overlaps.map((o) => (
          <OverlapAssignmentRow
            key={o.shiftId}
            overlap={o}
            assignment={assignmentOf(o.shiftId)}
            others={othersOf(o.shiftId)}
            disabled={!data || submitting}
            onChange={choose}
          />
        ))}
        {data && data.noExperienced.length > 0 && (
          <p className="flex items-start gap-1.5 text-[13px] text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {t("vacation.preview.noExperienced", { dates: data.noExperienced.map((d) => fmt.short(d)).join(", ") })}
          </p>
        )}
        {data && invalid && !preview.isPending && (
          <p className="flex items-start gap-1.5 text-[12.5px] text-danger" role="alert">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {t("vacation.preview.invalid")}
          </p>
        )}
        {submitError !== null && (
          <p className="flex items-start gap-1.5 text-[12.5px] text-danger" role="alert">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {vacationErrorMessage(submitError, t)}
          </p>
        )}
        {data && needsConsent && (
          <StatusBanner tone="warning" icon={AlertTriangle} title={t("vacation.preview.consentTitle")}>
            <ul className="my-1 flex flex-col gap-0.5">
              {sentAffected.map((p) => (
                <li key={p.userId}>{consentLine(p)}</li>
              ))}
            </ul>
            <p>{t("vacation.preview.consentHint")}</p>
          </StatusBanner>
        )}
        {[...staffingByRotation].map(([rotationName, gaps]) => (
          <div key={rotationName} className="flex flex-col gap-1">
            <div className="text-[12px] font-medium text-fg-secondary">{rotationName}</div>
            {gaps.map((g) => (
              <p key={`staffing-${g.rotationId}-${g.date}`} className="flex items-start gap-1.5 text-[12.5px] text-warning">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                {t("vacation.preview.staffing", { date: fmt.day(g.date), present: g.present, minimum: g.minimum })}
              </p>
            ))}
          </div>
        ))}
        {(submitting || (data && preview.isPending)) && (
          <p className="flex items-center gap-2 text-[12px] text-fg-tertiary" aria-live="polite">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            {t("vacation.preview.loading")}
          </p>
        )}
      </div>
    </ConfirmationDialog>
  );
}
