"use client";

// [fork] One Urlaub on the /swaps "Urlaub" tab, with the actions its mode and status allow.
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeftRight, CalendarClock, Check, Eye, Pencil, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/form-kit";
import { SwapApiError } from "@/hooks/useSwaps";
import { personLabel } from "@/lib/people/names"; // [fork] SPEC 12.49
import { handleRateLimitError } from "@/lib/rate-limit-client";
import type { VacationStatus, VacationView } from "@/lib/vacation/types";
import { todayLocal, useVacationFormat } from "@/components/vacation/use-vacation-format";

type T = ReturnType<typeof useTranslations>;

/** Literal keys per code so the i18n check sees every vacation.errors.* text. */
function vacationErrorText(t: T, code: string): string | null {
  switch (code) {
    case "notFound":
      return t("vacation.errors.notFound");
    case "forbidden":
      return t("vacation.errors.forbidden");
    case "invalid":
      return t("vacation.errors.invalid");
    case "invalidTime":
      return t("vacation.errors.invalidTime");
    case "reasonRequired":
      return t("vacation.errors.reasonRequired");
    case "tooLong":
      return t("vacation.errors.tooLong");
    case "notEligible":
      return t("vacation.errors.notEligible");
    case "begun":
      return t("vacation.errors.begun");
    case "overlap":
      return t("vacation.errors.overlap");
    case "wrongStatus":
      return t("vacation.errors.wrongStatus");
    case "changePending":
      return t("vacation.errors.changePending");
    case "rotationUnavailable":
      return t("vacation.errors.rotationUnavailable");
    case "assignmentMissing":
      return t("vacation.errors.assignmentMissing");
    case "assignmentInvalid":
      return t("vacation.errors.assignmentInvalid");
    case "sentAffected":
      return t("vacation.errors.sentAffected");
    case "noOverlap":
      return t("vacation.errors.noOverlap");
    default:
      return null;
  }
}

/** The text for a failed request: vacation.errors.<code> when known, the generic error otherwise. */
export function vacationErrorMessage(error: unknown, t: T): string {
  return (error instanceof SwapApiError ? vacationErrorText(t, error.code) : null) ?? t("swap.errors.internal");
}

export function toastVacationError(error: unknown, t: T): void {
  if (error instanceof SwapApiError && error.status === 429) {
    const body = JSON.stringify({ retryAfter: error.retryAfter ?? undefined });
    void handleRateLimitError(new Response(body, { status: 429 }), t);
  } else {
    toast.error(vacationErrorMessage(error, t));
  }
}

const STATUS_TONE: Record<VacationStatus, "neutral" | "brand" | "success" | "danger" | "violet"> = {
  pending: "brand",
  approved: "violet",
  rejected: "danger",
  withdrawn: "neutral",
  cancelled: "neutral",
};

export type VacationCardMode = "mine" | "request" | "team" | "colleague";
export type VacationCardAction =
  | "withdraw"
  | "requestChange"
  | "requestCancel"
  | "withdrawChange"
  | "approve"
  | "reject"
  | "approveChange"
  | "rejectChange"
  | "edit"
  | "cancel"
  | "requestSwap";

/** The actions a card offers; begun days are immutable, so a running vacation can only change its end. */
export function vacationActions(vacation: VacationView, mode: VacationCardMode, today: string): VacationCardAction[] {
  const { status, pendingChange, startDate, endDate } = vacation;
  const changeable = status === "approved" && endDate >= today;
  const cancellable = status === "approved" && startDate > today;
  switch (mode) {
    case "mine":
      if (status === "pending") return ["withdraw"];
      if (pendingChange) return ["withdrawChange"];
      return [...(changeable ? ["requestChange" as const] : []), ...(cancellable ? ["requestCancel" as const] : [])];
    case "request":
      // [fork] SPEC 12.56: a request over an own duty can first be sent back with "Diensttausch anfordern".
      if (status === "pending")
        return vacation.overlaps.length > 0 && !vacation.swapRequested ? ["approve", "requestSwap", "reject"] : ["approve", "reject"];
      return pendingChange ? ["approveChange", "rejectChange"] : [];
    case "team":
      if (pendingChange) return [];
      return [...(changeable ? ["edit" as const] : []), ...(cancellable ? ["cancel" as const] : [])];
    case "colleague":
      // [fork] SPEC 12.58: a colleague's entry is read-only.
      return [];
  }
}

/** SPEC 12.46: a timed absence is a Zeitausgleich/Dienstfreistellung, a whole-day entry an Urlaub. */
export function vacationKindLabel(t: T, vacation: Pick<VacationView, "startTime">): string {
  return vacation.startTime ? t("vacation.kindName.timed") : t("vacation.kindName.full");
}

export function VacationStatusPill({ status }: { status: VacationStatus }) {
  const fmt = useVacationFormat();
  return <Pill tone={STATUS_TONE[status]}>{fmt.statusLabel(status)}</Pill>;
}

/** The pending change or cancellation request of an approved vacation. */
export function PendingChangeNote({ vacation }: { vacation: VacationView }) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const change = vacation.pendingChange;
  if (!change) return null;
  return (
    <div className="flex flex-col gap-1 rounded-[9px] bg-surface-panel px-3 py-2 text-[13px]">
      <div className="flex items-center gap-2 font-medium text-fg-strong">
        <CalendarClock className="size-3.5 shrink-0 text-fg-tertiary" aria-hidden="true" />
        {change.kind === "change" && change.startDate && change.endDate
          ? t("vacation.pendingChange.change", { range: fmt.formatSpan({ startDate: change.startDate, endDate: change.endDate, startTime: change.startTime, endTime: change.endTime }) })
          : t("vacation.pendingChange.cancel")}
      </div>
      {change.note && <p className="italic text-fg-secondary">„{change.note}“</p>}
    </div>
  );
}

/** The buttons for the actions a vacation offers in the given mode; shared by the card and the details dialog. */
export function VacationActionButtons({
  vacation,
  mode,
  busy,
  onAction,
  onPreview,
}: {
  vacation: VacationView;
  mode: VacationCardMode;
  busy: boolean;
  onAction: (action: VacationCardAction) => void;
  /** Shows the entry in the Urlaubskalender (list of open requests only). */
  onPreview?: () => void;
}) {
  const t = useTranslations();
  const actions = vacationActions(vacation, mode, todayLocal());
  const has = (a: VacationCardAction) => actions.includes(a);
  const button = (action: VacationCardAction, label: string, icon: React.ReactNode, primary = false) =>
    has(action) && (
      <Button key={action} size="sm" variant={primary ? "default" : "outline"} disabled={busy} onClick={() => onAction(action)}>
        {icon}
        {label}
      </Button>
    );
  if (actions.length === 0 && !onPreview) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {button("approve", t("vacation.actions.approve"), <Check className="size-4" />, true)}
      {button("requestSwap", t("vacation.actions.requestSwap"), <ArrowLeftRight className="size-4" />)}
      {button("reject", t("vacation.actions.reject"), <X className="size-4" />)}
      {button("approveChange", t("vacation.actions.approveChange"), <Check className="size-4" />, true)}
      {button("rejectChange", t("vacation.actions.rejectChange"), <X className="size-4" />)}
      {button("withdraw", t("vacation.actions.withdraw"), <Undo2 className="size-4" />)}
      {button("withdrawChange", t("vacation.actions.withdrawChange"), <Undo2 className="size-4" />)}
      {button("requestChange", t("vacation.actions.requestChange"), <Pencil className="size-4" />)}
      {button("requestCancel", t("vacation.actions.requestCancel"), <X className="size-4" />)}
      {button("edit", vacation.startTime ? t("vacation.timedEdit") : t("vacation.actions.edit"), <Pencil className="size-4" />)}
      {button("cancel", t("vacation.actions.cancel"), <X className="size-4" />)}
      {onPreview && (
        <Button size="sm" variant="ghost" title={t("vacation.previewInCalendarHint")} onClick={onPreview}>
          <Eye className="size-4" />
          {t("vacation.previewInCalendar")}
        </Button>
      )}
    </div>
  );
}

export function VacationCard({
  vacation,
  mode,
  busy,
  onAction,
  onPreview,
}: {
  vacation: VacationView;
  mode: VacationCardMode;
  busy: boolean;
  onAction: (action: VacationCardAction) => void;
  onPreview?: () => void;
}) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const subline = [
    mode !== "mine" ? personLabel(vacation.user) : null,
    vacation.startTime ? vacationKindLabel(t, vacation) : null,
    vacation.direct ? t("vacation.direct") : null,
  ].filter(Boolean);

  return (
    <article className="flex flex-col gap-2.5 rounded-[11px] border border-line bg-surface-card px-3.5 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] font-semibold text-fg-strong">{fmt.formatSpan(vacation)}</div>
          {subline.length > 0 && <div className="truncate text-[13px] text-fg-secondary">{subline.join(" · ")}</div>}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
          {vacation.swapRequested && <Pill tone="warning">{t("vacation.swapRequested")}</Pill>}
          <VacationStatusPill status={vacation.status} />
        </div>
      </div>

      {/* [fork] SPEC 12.56: the vacation overlaps not yet begun own duties. */}
      {vacation.overlaps.length > 0 && (
        <p className="flex items-start gap-1.5 text-[13px] text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t("vacation.overlapNote", { dates: vacation.overlaps.map((d) => fmt.short(d)).join(", ") })}
        </p>
      )}

      {vacation.note && <p className="text-[13px] italic text-fg-secondary">„{vacation.note}“</p>}
      {vacation.decisionNote && (
        <p className="text-[13px] text-fg-body">
          <span className="font-medium">{t("vacation.reason")}:</span> {vacation.decisionNote}
        </p>
      )}

      <PendingChangeNote vacation={vacation} />

      <VacationActionButtons vacation={vacation} mode={mode} busy={busy} onAction={onAction} onPreview={onPreview} />
    </article>
  );
}
