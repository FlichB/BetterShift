"use client";

// [fork] Content of the "Urlaub" tab on /swaps: own vacations and, for the Verwaltung, open requests,
// the Urlaubskalender and entering vacations. Mutations are deliberately not optimistic: the server
// applies Ersatz and Rücktausch and may refuse, so the UI waits for the response (buttons disabled while pending).
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, CalendarPlus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoNote, SectionLabel } from "@/components/form-kit";
import { useVacationBoard, useVacationMutations } from "@/hooks/useVacations";
import type { Decision, VacationAction, VacationView } from "@/lib/vacation/types";
import {
  VacationCard,
  toastVacationError,
  vacationActions,
  type VacationCardAction,
  type VacationCardMode,
} from "@/components/vacation/vacation-card";
import { RequestSheet, type RequestSheetMode, type RequestSheetValues } from "@/components/vacation/request-sheet";
import { PreviewDialog, type PreviewSettle } from "@/components/vacation/preview-dialog";
import { SwapApiError } from "@/hooks/useSwaps";
import { ReasonDialog } from "@/components/vacation/reason-dialog";
import { CalendarNavigation, VacationCalendar, YearSwitcher } from "@/components/vacation/vacation-calendar";
import { VacationDetailsDialog } from "@/components/vacation/details-dialog";
import { todayLocal } from "@/components/vacation/use-vacation-format";
import { colleagueView } from "@/lib/vacation/colleague"; // [fork] SPEC 12.58
import { personLabel } from "@/lib/people/names"; // [fork] SPEC 12.49
import { calendarWindow, focusWithYear, navYear, windowYears, type VacationCalendarView } from "@/lib/vacation/calendar-window";

const emptyClass = "rounded-[11px] border border-dashed border-control px-3.5 py-6 text-center text-[13px] text-fg-tertiary";

interface SheetState {
  mode: RequestSheetMode;
  vacation?: VacationView;
}
interface PreviewState {
  action: VacationAction;
  confirmText: string;
  /** decision: the dialog's Ersatz/Rücktausch and "Trotzdem genehmigen"; affected: at least one duty goes to an Ersatz. */
  run: (decision: Decision, affected: boolean, settle: PreviewSettle) => void;
}
interface ReasonState {
  kind: "reject" | "rejectChange" | "requestCancel";
  vacation: VacationView;
}

export function VacationsPanel() {
  const t = useTranslations();
  // Urlaubskalender: the view and the day it is centred on (Jahr starts at the focus month).
  const [view, setView] = useState<VacationCalendarView>("year");
  const [focus, setFocus] = useState(() => `${todayLocal().slice(0, 4)}-01-01`);
  const year = navYear(view, focus);
  const board = useVacationBoard(year);
  // The board loads per calendar year; a window across the turn of the year needs the other year too.
  const otherYear = windowYears(calendarWindow(view, focus)).find((y) => y !== year);
  // [fork] SPEC 12.58: staff with an Urlaubskalender navigate across the year too.
  const hasCalendar = (board.data?.isManager ?? false) || (board.data?.calendarPeople.length ?? 0) > 0;
  const otherBoard = useVacationBoard(otherYear ?? year, otherYear !== undefined && hasCalendar);
  const calendarRef = useRef<HTMLElement>(null);
  const [highlight, setHighlight] = useState<{ id: string } | null>(null);
  const [details, setDetails] = useState<{ id: string; open: boolean } | null>(null);
  const m = useVacationMutations();
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // A fresh key per opening resets the sheet's form without remounting it while it closes.
  const [sheetKey, setSheetKey] = useState(0);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [reason, setReason] = useState<ReasonState | null>(null);
  const busy = Object.values(m).some((mutation) => mutation.isPending);
  // The marked entry of a Vorschau fades after a few seconds.
  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(null), 3000);
    return () => clearTimeout(timer);
  }, [highlight]);
  const onError = (error: unknown) => toastVacationError(error, t);
  const done = (message: string, after?: () => void) => ({
    onSuccess: () => {
      toast.success(message);
      after?.();
    },
    onError,
  });
  // [fork] SPEC 12.56: a confirmed preview closes only on success; a refusal goes back into the still open dialog.
  const confirmed = (settle: PreviewSettle, message: string, after?: () => void) => ({
    onSuccess: () => {
      toast.success(message);
      after?.();
      settle.onSuccess();
      setPreview(null);
    },
    onError: (error: unknown) => {
      // The dialog shows the refusal inline; only a rate limit keeps its own toast with the wait time.
      if (error instanceof SwapApiError && error.status === 429) onError(error);
      settle.onError(error);
    },
  });

  const openSheet = (mode: RequestSheetMode, vacation?: VacationView) => {
    setSheet({ mode, vacation });
    setSheetKey((k) => k + 1);
    setSheetOpen(true);
  };
  const closeSheet = () => setSheetOpen(false);

  const act = (v: VacationView) => (action: VacationCardAction) => {
    const change = v.pendingChange;
    switch (action) {
      case "withdraw":
        m.withdraw.mutate(v.id, done(t("vacation.done.withdrawn")));
        break;
      case "withdrawChange":
        if (change) m.withdrawChange.mutate(change.id, done(t("vacation.done.withdrawn")));
        break;
      case "requestChange":
        openSheet("requestChange", v);
        break;
      case "edit":
        openSheet("change", v);
        break;
      case "requestCancel":
      case "reject":
      case "rejectChange":
        setReason({ kind: action, vacation: v });
        break;
      case "requestSwap":
        m.requestSwap.mutate(v.id, done(t("vacation.done.swapRequested", { name: personLabel(v.user) })));
        break;
      case "approve":
        setPreview({
          action: { kind: "approve", vacationId: v.id },
          confirmText: t("vacation.actions.approve"),
          run: (decision, affected, settle) =>
            m.approve.mutate(
              { id: v.id, decision },
              confirmed(settle, affected ? t("vacation.done.approved") : v.startTime ? t("vacation.doneTimed.approved") : t("vacation.done.approvedPlain"))
            ),
        });
        break;
      case "approveChange":
        if (change)
          setPreview({
            action: { kind: "approveChange", changeId: change.id },
            confirmText: t("vacation.actions.approveChange"),
            run: (decision, affected, settle) =>
              m.approveChange.mutate(
                { id: change.id, decision },
                confirmed(
                  settle,
                  // A cancellation never changes duties (SPEC 12.56).
                  change.kind === "cancel"
                    ? v.startTime
                      ? t("vacation.doneTimed.cancelled")
                      : t("vacation.done.cancelledPlain")
                    : affected
                      ? t("vacation.done.changed")
                      : change.startTime
                        ? t("vacation.doneTimed.changed")
                        : t("vacation.done.changedPlain")
                )
              ),
          });
        break;
      case "cancel":
        setPreview({
          action: { kind: "cancel", vacationId: v.id },
          confirmText: t("vacation.actions.cancel"),
          // A cancellation never changes duties (SPEC 12.56), so there is no decision to send.
          run: (_decision, _affected, settle) => m.cancel.mutate(v.id, confirmed(settle, v.startTime ? t("vacation.doneTimed.cancelled") : t("vacation.done.cancelledPlain"))),
        });
        break;
    }
  };

  // Requests go straight to the server; changes to approved vacations show their effect on the duties first.
  // The sheet stays open under the preview and closes once the change succeeded.
  const submit = ({ userId, startDate, endDate, startTime, endTime, note }: RequestSheetValues) => {
    if (!sheet) return;
    const { mode, vacation } = sheet;
    if (mode === "request") {
      m.request.mutate(
        { startDate, endDate, startTime, endTime, note },
        done(startTime ? t("vacation.doneTimed.requested") : t("vacation.done.requested"), closeSheet)
      );
    } else if (mode === "requestChange" && vacation) {
      m.requestChange.mutate(
        { id: vacation.id, kind: "change", startDate, endDate, startTime, endTime, note },
        done(t("vacation.done.changeRequested"), closeSheet)
      );
    } else if (mode === "enter" && userId) {
      setPreview({
        action: { kind: "enter", userId, startDate, endDate, startTime, endTime },
        confirmText: startTime ? t("vacation.timedEnter") : t("vacation.enter"),
        run: (decision, affected, settle) =>
          m.enter.mutate(
            { userId, startDate, endDate, startTime, endTime, note, decision },
            confirmed(settle, affected ? t("vacation.done.entered") : startTime ? t("vacation.doneTimed.entered") : t("vacation.done.enteredPlain"), closeSheet)
          ),
      });
    } else if (mode === "change" && vacation) {
      setPreview({
        action: { kind: "change", vacationId: vacation.id, startDate, endDate, startTime, endTime },
        confirmText: startTime ? t("vacation.timedEdit") : t("vacation.actions.edit"),
        run: (decision, affected, settle) =>
          m.change.mutate(
            { id: vacation.id, startDate, endDate, startTime, endTime, decision },
            confirmed(settle, affected ? t("vacation.done.changed") : startTime ? t("vacation.doneTimed.changed") : t("vacation.done.changedPlain"), closeSheet)
          ),
      });
    }
  };

  const confirmReason = (text: string | null) => {
    if (!reason) return;
    const { kind, vacation } = reason;
    setReason(null);
    if (kind === "requestCancel") {
      m.requestChange.mutate({ id: vacation.id, kind: "cancel", note: text }, done(t("vacation.done.changeRequested")));
    } else if (kind === "reject" && text) {
      m.reject.mutate({ id: vacation.id, note: text }, done(t("vacation.done.rejected")));
    } else if (kind === "rejectChange" && text && vacation.pendingChange) {
      m.rejectChange.mutate({ id: vacation.pendingChange.id, note: text }, done(t("vacation.done.rejected")));
    }
  };

  const data = board.data;
  const today = todayLocal();
  const cards = (list: VacationView[], mode: VacationCardMode) =>
    list.map((v) => <VacationCard key={v.id} vacation={v} mode={mode} busy={busy} onAction={act(v)} />);
  // Approved vacations the Verwaltung can still change or cancel; the rest is visible in the calendar.
  const editable = (data?.team ?? []).filter((v) => vacationActions(v, "team", today).length > 0);
  const boards = [data, otherYear !== undefined ? otherBoard.data : undefined].filter((b): b is NonNullable<typeof b> => Boolean(b));
  const byId = <T extends { id: string }>(list: T[]) => [...new Map(list.map((v) => [v.id, v])).values()];
  const team = byId(boards.flatMap((b) => b.team));
  const mineShown = byId(boards.flatMap((b) => b.mine)).filter((v) => v.status === "pending" || v.status === "approved");
  // [fork] SPEC 12.58: the calendar shows the managed team, the caller's own entries and read-only colleagues.
  const entries = byId([...team, ...mineShown, ...boards.flatMap((b) => b.colleagues).map(colleagueView)]);
  // Calendar entries act like their card: an open request decides, a team entry is edited, the
  // caller's own entry offers their own actions, a colleague's entry only shows.
  const detailsMode = (v: VacationView): VacationCardMode =>
    data?.requests.some((r) => r.id === v.id)
      ? "request"
      : team.some((x) => x.id === v.id)
        ? "team"
        : mineShown.some((x) => x.id === v.id)
          ? "mine"
          : "colleague";
  const detailsVacation = details && (data?.requests.find((v) => v.id === details.id) ?? entries.find((v) => v.id === details.id));
  const showInCalendar = (v: VacationView) => {
    setView("weeks");
    setFocus(v.startDate);
    setHighlight({ id: v.id }); // a new object restarts the fade timer
    calendarRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Whoever sees the Urlaubskalender gets the year control above it instead. */}
      {data && !hasCalendar && <YearSwitcher year={year} onChange={(y) => setFocus(focusWithYear(view, focus, y))} />}

      {board.isError && !data ? (
        <div className="flex flex-col items-start gap-2.5">
          <InfoNote icon={AlertTriangle}>{t("vacation.loadFailed")}</InfoNote>
          <Button size="sm" variant="outline" onClick={() => board.refetch()}>
            {t("swap.retry")}
          </Button>
        </div>
      ) : !data ? (
        <p className="text-[13px] text-fg-secondary">{t("common.loading")}</p>
      ) : (
        <>
          {(data.canRequest || data.mine.length > 0) && (
            <section className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <SectionLabel className="mb-0">{t("vacation.mine")}</SectionLabel>
                {data.canRequest && (
                  <Button size="sm" onClick={() => openSheet("request")}>
                    <Plus className="size-4" />
                    {t("vacation.request")}
                  </Button>
                )}
              </div>
              {data.mine.length === 0 ? <p className={emptyClass}>{t("vacation.emptyMine")}</p> : cards(data.mine, "mine")}
            </section>
          )}

          {data.isManager && (
            <>
              {data.outlookIssues && (
                <InfoNote icon={AlertTriangle}>
                  {t("vacation.outlookIssues", { count: data.outlookIssues.failed, message: data.outlookIssues.message })}
                </InfoNote>
              )}
              <section className="flex flex-col gap-2.5">
                <SectionLabel className="mb-0">{t("vacation.requests")}</SectionLabel>
                {data.requests.length === 0 ? (
                  <p className={emptyClass}>{t("vacation.emptyRequests")}</p>
                ) : (
                  data.requests.map((v) => (
                    <VacationCard key={v.id} vacation={v} mode="request" busy={busy} onAction={act(v)} onPreview={() => showInCalendar(v)} />
                  ))
                )}
              </section>
            </>
          )}

          {hasCalendar && (
            <section ref={calendarRef} className="flex scroll-mt-4 flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <SectionLabel className="mb-0">{t("vacation.calendar")}</SectionLabel>
                {data.isManager && (
                  <Button size="sm" variant="outline" onClick={() => openSheet("enter")}>
                    <CalendarPlus className="size-4" />
                    {t("vacation.enter")}
                  </Button>
                )}
              </div>
              {!data.isManager && <p className="text-[13px] text-fg-secondary">{t("vacation.calendarReadOnly")}</p>}
              <CalendarNavigation view={view} focus={focus} onViewChange={setView} onFocusChange={setFocus} />
              <VacationCalendar
                view={view}
                focus={focus}
                people={data.calendarPeople}
                team={entries}
                highlightId={highlight?.id ?? null}
                onOpen={(v) => setDetails({ id: v.id, open: true })}
              />
              {data.isManager && cards(editable, "team")}
            </section>
          )}
        </>
      )}

      {details && detailsVacation && (
        <VacationDetailsDialog
          open={details.open}
          onOpenChange={(open) => setDetails(open ? details : { ...details, open: false })}
          vacation={detailsVacation}
          mode={detailsMode(detailsVacation)}
          busy={busy}
          onAction={(action) => {
            // The follow-up sheet or dialog takes over; the details close underneath.
            setDetails({ ...details, open: false });
            act(detailsVacation)(action);
          }}
        />
      )}
      {sheet && (
        <RequestSheet
          key={sheetKey}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          mode={sheet.mode}
          vacation={sheet.vacation}
          people={data?.people ?? []}
          isSaving={busy}
          onSubmit={submit}
        />
      )}
      {preview && (
        <PreviewDialog
          action={preview.action}
          confirmText={preview.confirmText}
          onCancel={() => setPreview(null)}
          onConfirm={(decision, affected, settle) => preview.run(decision, affected, settle)}
        />
      )}
      {reason && (
        <ReasonDialog
          title={
            reason.kind === "reject"
              ? t("vacation.actions.reject")
              : reason.kind === "rejectChange"
                ? t("vacation.actions.rejectChange")
                : t("vacation.actions.requestCancel")
          }
          description={
            reason.kind === "requestCancel"
              ? t("vacation.requestCancelHint")
              : t("vacation.rejectHint", { name: reason.vacation.user.name })
          }
          confirmText={
            reason.kind === "reject"
              ? t("vacation.actions.reject")
              : reason.kind === "rejectChange"
                ? t("vacation.actions.rejectChange")
                : t("vacation.actions.requestCancel")
          }
          required={reason.kind !== "requestCancel"}
          onCancel={() => setReason(null)}
          onConfirm={confirmReason}
        />
      )}
    </div>
  );
}
