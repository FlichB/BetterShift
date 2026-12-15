"use client";

// [fork] Details of one entry of the Urlaubskalender, opened by clicking its bar, dot or list entry.
// Shows what the card below the calendar shows and offers the same actions.
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { Pill } from "@/components/form-kit";
import { PanelDialog } from "@/components/panel-dialog";
import { personLabel } from "@/lib/people/names"; // [fork] SPEC 12.49
import type { VacationView } from "@/lib/vacation/types";
import {
  PendingChangeNote,
  VacationActionButtons,
  VacationStatusPill,
  vacationActions,
  vacationKindLabel,
  type VacationCardAction,
  type VacationCardMode,
} from "@/components/vacation/vacation-card";
import { todayLocal, useVacationFormat } from "@/components/vacation/use-vacation-format";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] items-baseline gap-3 py-1.5 text-[13.5px]">
      <dt className="text-fg-secondary">{label}</dt>
      <dd className="min-w-0 text-fg-body">{children}</dd>
    </div>
  );
}

export function VacationDetailsDialog({
  open,
  onOpenChange,
  vacation,
  mode,
  busy,
  onAction,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vacation: VacationView;
  mode: VacationCardMode;
  busy: boolean;
  onAction: (action: VacationCardAction) => void;
}) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const hasActions = vacationActions(vacation, mode, todayLocal()).length > 0;

  return (
    <PanelDialog
      open={open}
      onOpenChange={onOpenChange}
      title={vacationKindLabel(t, vacation)}
      description={personLabel(vacation.user)}
      footer={hasActions ? <VacationActionButtons vacation={vacation} mode={mode} busy={busy} onAction={onAction} /> : undefined}
    >
      <dl className="flex flex-col divide-y divide-line">
        <Row label={t("vacation.person")}>{personLabel(vacation.user)}</Row>
        <Row label={t("vacation.details.period")}>{fmt.formatSpan(vacation)}</Row>
        <Row label={t("vacation.details.kind")}>{vacationKindLabel(t, vacation)}</Row>
        <Row label={t("vacation.details.status")}>
          <span className="inline-flex flex-wrap items-center gap-2">
            <VacationStatusPill status={vacation.status} />
            {vacation.swapRequested && <Pill tone="warning">{t("vacation.swapRequested")}</Pill>}
            {vacation.direct && <span className="text-[13px] text-fg-secondary">{t("vacation.direct")}</span>}
          </span>
        </Row>
        {vacation.note && (
          <Row label={t("vacation.note")}>
            <span className="italic">„{vacation.note}“</span>
          </Row>
        )}
        {vacation.decisionNote && <Row label={t("vacation.reason")}>{vacation.decisionNote}</Row>}
      </dl>
      {/* [fork] SPEC 12.56: the same overlap warning as on the card. */}
      {vacation.overlaps.length > 0 && (
        <p className="mt-3 flex items-start gap-1.5 text-[13px] text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t("vacation.overlapNote", { dates: vacation.overlaps.map((d) => fmt.short(d)).join(", ") })}
        </p>
      )}
      {vacation.pendingChange && (
        <div className="mt-3">
          <PendingChangeNote vacation={vacation} />
        </div>
      )}
    </PanelDialog>
  );
}
